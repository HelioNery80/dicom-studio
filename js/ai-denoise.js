/*
 * ai-denoise.js - self-supervised denoising with Noise2Void (blind-spot training)
 * trained on the single input image. No pretrained weights, no clean target.
 *
 * Requires a global `tf` (TensorFlow.js 4.x). Exposes window.AIDenoise.
 * Image contract: img = { data: Float32Array, width, height }, grayscale, 0..1, row-major.
 */
(function (root) {
  'use strict';

  function def(v, d) { return v === undefined || v === null ? d : v; }

  function isAvailable() {
    return !!(root && root.tf);
  }

  function getTf() {
    if (!root.tf) throw new Error('TensorFlow.js (tf) is not loaded');
    return root.tf;
  }

  function validate(img) {
    if (!img || !img.data || !(img.width > 0) || !(img.height > 0)) {
      throw new Error('invalid image: expected { data, width, height }');
    }
    if (img.data.length < img.width * img.height) {
      throw new Error('invalid image: data shorter than width*height');
    }
  }

  function checkAbort(signal) {
    if (signal && signal.aborted) throw new Error('aborted');
  }

  function sleep0() {
    return new Promise(function (resolve) { setTimeout(resolve, 0); });
  }

  // Yield to the event loop so the UI stays responsive. Uses tf.nextFrame when it
  // works (browser), otherwise a setTimeout (Node, or if nextFrame rejects).
  function yieldFrame() {
    var t = root.tf;
    if (t && typeof t.nextFrame === 'function') {
      try {
        return t.nextFrame().catch(function () { return sleep0(); });
      } catch (e) {
        return sleep0();
      }
    }
    return sleep0();
  }

  // Prefer webgl, fall back to cpu silently.
  async function ensureBackend(tf) {
    if (tf.getBackend() !== 'webgl') {
      try { await tf.setBackend('webgl'); } catch (e) { /* not available: ignore */ }
    }
    try { await tf.ready(); } catch (e) { /* handled below */ }
    if (!tf.getBackend()) {
      try { await tf.setBackend('cpu'); } catch (e) { /* ignore */ }
      await tf.ready();
    }
  }

  // Symmetric reflect of index i into [0, n-1].
  function reflect(i, n) {
    if (n <= 1) return 0;
    var period = 2 * (n - 1);
    i = ((i % period) + period) % period;
    return i >= n ? period - i : i;
  }

  function stats(data, n) {
    var s = 0, i;
    for (i = 0; i < n; i++) s += data[i];
    var mean = s / n;
    var v = 0;
    for (i = 0; i < n; i++) { var d = data[i] - mean; v += d * d; }
    var std = Math.sqrt(v / n);
    if (!(std > 1e-8)) std = 1;
    return { mean: mean, std: std };
  }

  function randInt(n) { return Math.floor(Math.random() * n); }

  // Small U-Net with a global residual: output = input + network(input).
  function buildModel(tf, F) {
    function conv(f, x) {
      return tf.layers.conv2d({
        filters: f, kernelSize: 3, padding: 'same', activation: 'relu',
        kernelInitializer: 'heNormal'
      }).apply(x);
    }
    function block(f, x) { return conv(f, conv(f, x)); }
    function pool() { return tf.layers.maxPooling2d({ poolSize: 2, strides: 2 }); }
    function up() { return tf.layers.upSampling2d({ size: [2, 2] }); }

    var inp = tf.input({ shape: [null, null, 1] });
    var e1 = block(F, inp);
    var p1 = pool().apply(e1);
    var e2 = block(2 * F, p1);
    var p2 = pool().apply(e2);
    var b = block(4 * F, p2);
    var u2 = up().apply(b);
    var c2 = tf.layers.concatenate().apply([u2, e2]);
    var d2 = block(2 * F, c2);
    var u1 = up().apply(d2);
    var c1 = tf.layers.concatenate().apply([u1, e1]);
    var d1 = block(F, c1);
    // Zero-initialised output conv: the net starts as identity on its input.
    var res = tf.layers.conv2d({
      filters: 1, kernelSize: 1, padding: 'same', activation: 'linear',
      kernelInitializer: 'zeros', biasInitializer: 'zeros'
    }).apply(d1);
    var out = tf.layers.add().apply([inp, res]);
    return tf.model({ inputs: inp, outputs: out });
  }

  // Blind-spot batch: each chosen pixel is replaced by a random neighbour (5x5, not itself).
  function makeBatch(norm, W, H, P, B, maskRatio) {
    var PP = P * P;
    var inp = new Float32Array(B * PP);
    var tgt = new Float32Array(B * PP);
    var msk = new Float32Array(B * PP);
    var N = Math.min(PP, Math.max(1, Math.round(maskRatio * PP)));

    for (var b = 0; b < B; b++) {
      var x0 = randInt(W - P + 1);
      var y0 = randInt(H - P + 1);
      var base = b * PP;
      for (var j = 0; j < P; j++) {
        for (var i = 0; i < P; i++) {
          var v = norm[(y0 + j) * W + (x0 + i)];
          inp[base + j * P + i] = v;
          tgt[base + j * P + i] = v;
        }
      }
      var chosen = new Set();
      while (chosen.size < N) chosen.add(randInt(PP));
      chosen.forEach(function (idx) {
        var i = idx % P;
        var j = (idx - i) / P;
        var nx, ny, dx, dy;
        do {
          dx = randInt(5) - 2;
          dy = randInt(5) - 2;
          nx = reflect(i + dx, P);
          ny = reflect(j + dy, P);
        } while ((dx === 0 && dy === 0) || (nx === i && ny === j));
        inp[base + idx] = norm[(y0 + ny) * W + (x0 + nx)];
        msk[base + idx] = 1;
      });
    }
    return { inp: inp, tgt: tgt, msk: msk };
  }

  async function train(img, opts) {
    opts = opts || {};
    validate(img);
    var tf = getTf();

    var epochs = def(opts.epochs, 30);
    var stepsPerEpoch = def(opts.stepsPerEpoch, 20);
    var B = def(opts.batchSize, 8);
    var patchSize = def(opts.patchSize, 48);
    var maskRatio = def(opts.maskRatio, 0.02);
    var lr = def(opts.learningRate, 1e-3);
    var features = def(opts.features, 16);
    var onProgress = opts.onProgress;
    var signal = opts.signal;

    var W = img.width, H = img.height;
    // Patch must be divisible by 4 (two 2x poolings) and fit inside the image.
    var P = Math.min(Math.floor(patchSize / 4) * 4, Math.floor(Math.min(W, H) / 4) * 4);
    if (P < 4) throw new Error('image too small for training (min 4x4)');

    checkAbort(signal);
    await ensureBackend(tf);

    var st = stats(img.data, W * H);
    var norm = new Float32Array(W * H);
    for (var k = 0; k < W * H; k++) norm[k] = (img.data[k] - st.mean) / st.std;

    var model = buildModel(tf, features);
    var opt = tf.train.adam(lr);
    var losses = [];
    var total = epochs * stepsPerEpoch;
    var step = 0;

    try {
      for (var ep = 0; ep < epochs; ep++) {
        for (var s = 0; s < stepsPerEpoch; s++) {
          checkAbort(signal);
          var batch = makeBatch(norm, W, H, P, B, maskRatio);
          var xT = tf.tensor4d(batch.inp, [B, P, P, 1]);
          var yT = tf.tensor4d(batch.tgt, [B, P, P, 1]);
          var mT = tf.tensor4d(batch.msk, [B, P, P, 1]);
          var costT = opt.minimize(function () {
            var pred = model.apply(xT);
            var d = tf.sub(pred, yT);
            var num = tf.sum(tf.mul(tf.mul(d, d), mT));
            var den = tf.maximum(tf.sum(mT), 1e-8);
            return tf.div(num, den);
          }, true);
          var loss = (await costT.data())[0];
          costT.dispose();
          xT.dispose(); yT.dispose(); mT.dispose();

          losses.push(loss);
          step++;
          if (onProgress) onProgress(step / total, loss);
          await yieldFrame();
        }
      }
    } catch (e) {
      model.dispose();
      throw e;
    } finally {
      try { opt.dispose(); } catch (e) { /* ignore */ }
    }

    return { model: model, losses: losses, mean: st.mean, std: st.std, features: features };
  }

  // Positions of windows of size w covering [0, len) with overlap ov.
  function positions(len, w, ov) {
    if (len <= w) return [0];
    var step = Math.max(1, w - ov);
    var out = [];
    var p = 0;
    for (;;) {
      if (p + w >= len) { out.push(len - w); break; }
      out.push(p);
      p += step;
    }
    return out;
  }

  // Linear ramps at window edges that are inside the image, for blending.
  function ramp(p, w, len, ov) {
    var r = new Float32Array(w);
    for (var i = 0; i < w; i++) {
      var v = 1;
      if (ov > 0) {
        if (p > 0 && i < ov) v = Math.min(v, (i + 1) / (ov + 1));
        if (p + w < len && i >= w - ov) v = Math.min(v, (w - i) / (ov + 1));
      }
      r[i] = v;
    }
    return r;
  }

  async function denoise(img, trained, opts) {
    opts = opts || {};
    validate(img);
    if (!trained || !trained.model) throw new Error('trained model is missing or disposed');
    var tf = getTf();
    var signal = opts.signal;

    var T = Math.max(4, Math.floor(def(opts.tile, 256) / 4) * 4);
    var overlap = Math.max(0, Math.floor(def(opts.overlap, 32)));

    var W = img.width, H = img.height;
    var W2 = Math.ceil(W / 4) * 4, H2 = Math.ceil(H / 4) * 4;
    var m = trained.mean, s = trained.std;

    // Reflect-pad to a multiple of 4 and normalise.
    var pad = new Float32Array(W2 * H2);
    for (var y = 0; y < H2; y++) {
      var sy = reflect(y, H);
      for (var x = 0; x < W2; x++) {
        pad[y * W2 + x] = (img.data[sy * W + reflect(x, W)] - m) / s;
      }
    }

    var wh = Math.min(T, H2), ww = Math.min(T, W2);
    var ovY = Math.min(overlap, Math.floor(wh / 2));
    var ovX = Math.min(overlap, Math.floor(ww / 2));
    var ys = positions(H2, wh, ovY);
    var xs = positions(W2, ww, ovX);
    var acc = new Float32Array(W2 * H2);
    var wsum = new Float32Array(W2 * H2);

    for (var yi = 0; yi < ys.length; yi++) {
      var y0 = ys[yi];
      var ry = ramp(y0, wh, H2, ovY);
      for (var xi = 0; xi < xs.length; xi++) {
        checkAbort(signal);
        var x0 = xs[xi];
        var rx = ramp(x0, ww, W2, ovX);

        var tileIn = new Float32Array(wh * ww);
        for (var j = 0; j < wh; j++) {
          for (var i = 0; i < ww; i++) tileIn[j * ww + i] = pad[(y0 + j) * W2 + (x0 + i)];
        }

        var outT = tf.tidy(function () {
          return trained.model.predict(tf.tensor4d(tileIn, [1, wh, ww, 1]));
        });
        var o = await outT.data();
        outT.dispose();

        for (var jj = 0; jj < wh; jj++) {
          for (var ii = 0; ii < ww; ii++) {
            var w = ry[jj] * rx[ii];
            var idx = (y0 + jj) * W2 + (x0 + ii);
            acc[idx] += w * o[jj * ww + ii];
            wsum[idx] += w;
          }
        }
        await yieldFrame();
      }
    }

    // De-normalise, clamp, crop back to the original size.
    var out = new Float32Array(W * H);
    for (var oy = 0; oy < H; oy++) {
      for (var ox = 0; ox < W; ox++) {
        var k = oy * W2 + ox;
        var v = (acc[k] / wsum[k]) * s + m;
        out[oy * W + ox] = v < 0 ? 0 : (v > 1 ? 1 : v);
      }
    }
    return { data: out, width: W, height: H };
  }

  function dispose(trained) {
    if (trained && trained.model) {
      trained.model.dispose();
      trained.model = null;
    }
  }

  // Train, denoise, dispose. onProgress: 0..0.95 during training, 1 at the end.
  // Resolves to the denoised img, with the training losses attached as `losses`.
  async function run(img, opts) {
    opts = opts || {};
    var onProgress = opts.onProgress;
    var trained = await train(img, Object.assign({}, opts, {
      onProgress: onProgress ? function (f, l) { onProgress(f * 0.95, l); } : undefined
    }));
    try {
      var out = await denoise(img, trained, opts);
      out.losses = trained.losses;
      if (onProgress) onProgress(1);
      return out;
    } finally {
      dispose(trained);
    }
  }

  root.AIDenoise = {
    isAvailable: isAvailable,
    train: train,
    denoise: denoise,
    dispose: dispose,
    run: run
  };
})(typeof window !== 'undefined' ? window : globalThis);
