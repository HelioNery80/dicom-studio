/* SuperRes — super-resolução de imagens/séries DICOM (window.SuperRes).
 * Métodos: 'lanczos' (Lanczos-3 separável), 'edge' (Lanczos + anti-ringing + realce só em bordas),
 * 'ai' (ZSSR-style zero-shot em tf.js, treinado nas próprias imagens).
 * JS puro (ES2019), sem módulos. Também carrega no Node com global.window = global definido antes. */
(function (G) {
  'use strict';

  var TAPS = 6;            // Lanczos-3: taps j = -2..3
  var LANCZOS_A = 3;
  var PRESETS = {
    fast: { steps: 150, F: 32, batch: 8 },
    std: { steps: 400, F: 48, batch: 12 },
    high: { steps: 900, F: 64, batch: 16 }
  };
  var CROP = 48;           // tamanho do recorte HR de treino (divisível por 2, 3 e 4)
  var TILE = 256;          // tamanho do bloco na inferência
  var OVERLAP = 16;        // contexto extra em cada lado do bloco

  var kernelCache = {};

  function sincf(x) {
    if (x === 0) return 1;
    var p = Math.PI * x;
    return Math.sin(p) / p;
  }

  function lanczosW(x) {
    var ax = Math.abs(x);
    if (ax >= LANCZOS_A) return 0;
    return sincf(ax) * sincf(ax / LANCZOS_A);
  }

  function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }

  function clampi(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  // Pesos por fase: saída o = q*f + p recebe amostra em x = q + (p+0.5)/f - 0.5.
  // Como a fração depende só de p, há f kernels de 6 taps (pré-calculados e normalizados).
  function kernelFor(f) {
    if (kernelCache[f]) return kernelCache[f];
    var w = new Float64Array(f * TAPS);
    for (var p = 0; p < f; p++) {
      var frac = (p + 0.5) / f - 0.5;
      var s = 0;
      for (var j = -2; j <= 3; j++) {
        var v = lanczosW(frac - j);
        w[p * TAPS + j + 2] = v;
        s += v;
      }
      for (var k = 0; k < TAPS; k++) w[p * TAPS + k] /= s;
    }
    kernelCache[f] = w;
    return w;
  }

  // Reamostragem Lanczos-3 separável por fator inteiro. Bordas: índice clampeado.
  function lanczosResample(src, w, h, f) {
    var K = kernelFor(f);
    var ow = w * f, oh = h * f;
    var tmp = new Float32Array(h * ow);
    var y, ox, oy, j, sx, sy, q, p, sum;

    for (y = 0; y < h; y++) {
      var row = y * w;
      for (ox = 0; ox < ow; ox++) {
        q = (ox / f) | 0;
        p = ox - q * f;
        sum = 0;
        for (j = -2; j <= 3; j++) {
          sx = clampi(q + j, 0, w - 1);
          sum += K[p * TAPS + j + 2] * src[row + sx];
        }
        tmp[y * ow + ox] = sum;
      }
    }

    var out = new Float32Array(oh * ow);
    for (oy = 0; oy < oh; oy++) {
      q = (oy / f) | 0;
      p = oy - q * f;
      for (ox = 0; ox < ow; ox++) {
        sum = 0;
        for (j = -2; j <= 3; j++) {
          sy = clampi(q + j, 0, h - 1);
          sum += K[p * TAPS + j + 2] * tmp[sy * ow + ox];
        }
        out[oy * ow + ox] = clamp01(sum);
      }
    }
    return { data: out, width: ow, height: oh };
  }

  function gaussBlur(d, w, h, sigma) {
    var r = Math.max(1, Math.ceil(3 * sigma));
    var k = new Float64Array(2 * r + 1);
    var s = 0, i, x, y;
    for (i = -r; i <= r; i++) {
      k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
      s += k[i + r];
    }
    for (i = 0; i < k.length; i++) k[i] /= s;

    var tmp = new Float32Array(w * h);
    var out = new Float32Array(w * h);
    var acc, xx, yy;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        acc = 0;
        for (i = -r; i <= r; i++) {
          xx = clampi(x + i, 0, w - 1);
          acc += k[i + r] * d[y * w + xx];
        }
        tmp[y * w + x] = acc;
      }
    }
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        acc = 0;
        for (i = -r; i <= r; i++) {
          yy = clampi(y + i, 0, h - 1);
          acc += k[i + r] * tmp[yy * w + x];
        }
        out[y * w + x] = acc;
      }
    }
    return out;
  }

  function gradMag(d, w, h) {
    var g = new Float32Array(w * h);
    for (var y = 0; y < h; y++) {
      var ym = Math.max(0, y - 1), yp = Math.min(h - 1, y + 1);
      for (var x = 0; x < w; x++) {
        var xm = Math.max(0, x - 1), xp = Math.min(w - 1, x + 1);
        var gx = (d[y * w + xp] - d[y * w + xm]) * 0.5;
        var gy = (d[yp * w + x] - d[ym * w + x]) * 0.5;
        g[y * w + x] = Math.sqrt(gx * gx + gy * gy);
      }
    }
    return g;
  }

  function percentile90(a) {
    if (!a.length) return 0;
    var s = Float32Array.from(a).sort();
    return s[Math.floor(0.9 * (s.length - 1))];
  }

  function smoothstep(e0, e1, x) {
    var t = clamp01((x - e0) / (e1 - e0));
    return t * t * (3 - 2 * t);
  }

  function checkSignal(sig) {
    if (sig && sig.aborted) throw new Error('Cancelado');
  }

  function checkFactor(f) {
    if (f !== 2 && f !== 3 && f !== 4) throw new Error('Fator inválido (use 2, 3 ou 4)');
  }

  function yieldNow() {
    return new Promise(function (r) { setTimeout(r, 0); });
  }

  function nextFrame() {
    var tf = G.tf;
    if (tf && typeof tf.nextFrame === 'function') return tf.nextFrame();
    return yieldNow();
  }

  function scaled(fn, a, b) {
    return function (f, m) { if (fn) fn(a + (b - a) * f, m); };
  }

  // Upscale clássico: 'lanczos' ou 'edge'.
  function classicalUpscale(img, factor, method, sharpen, signal) {
    checkSignal(signal);
    var lz = lanczosResample(img.data, img.width, img.height, factor);
    if (method === 'lanczos') return lz;

    var ow = lz.width, oh = lz.height, w = img.width, h = img.height;
    var src = img.data;
    var v = lz.data;
    var out = new Float32Array(ow * oh);
    var oy, ox, sxf, syf, x0, y0, x1, y1, mn, mx, a, c, idx;
    var n00, n01, n10, n11;

    // Anti-ringing: cada pixel de saída é limitado ao min/max da vizinhança 2x2 da fonte,
    // com mistura suave (0.5) em direção ao valor limitado.
    for (oy = 0; oy < oh; oy++) {
      syf = (oy + 0.5) / factor - 0.5;
      y0 = clampi(Math.floor(syf), 0, h - 1);
      y1 = clampi(y0 + 1, 0, h - 1);
      for (ox = 0; ox < ow; ox++) {
        sxf = (ox + 0.5) / factor - 0.5;
        x0 = clampi(Math.floor(sxf), 0, w - 1);
        x1 = clampi(x0 + 1, 0, w - 1);
        n00 = src[y0 * w + x0];
        n01 = src[y0 * w + x1];
        n10 = src[y1 * w + x0];
        n11 = src[y1 * w + x1];
        mn = Math.min(n00, n01, n10, n11);
        mx = Math.max(n00, n01, n10, n11);
        idx = oy * ow + ox;
        a = v[idx];
        c = a < mn ? mn : (a > mx ? mx : a);
        out[idx] = a + 0.5 * (c - a);
      }
    }

    // Máscara de bordas: gradiente do resultado, suavizado acima de 0.5*p90 até p90.
    checkSignal(signal);
    var g = gradMag(out, ow, oh);
    var p90 = percentile90(g);
    var mask = new Float32Array(ow * oh);
    if (p90 > 1e-8) {
      var e0 = 0.5 * p90, e1 = p90;
      for (var i = 0; i < mask.length; i++) mask[i] = smoothstep(e0, e1, g[i]);
    }

    // Unsharp mask só nas bordas (áreas planas/ruidosas não são realçadas).
    var amount = sharpen;
    if (amount > 0 && p90 > 1e-8) {
      var blur = gaussBlur(out, ow, oh, 0.6 * factor);
      for (var k = 0; k < out.length; k++) {
        out[k] = clamp01(out[k] + amount * mask[k] * (out[k] - blur[k]));
      }
    }
    return { data: out, width: ow, height: oh };
  }

  // ---------- IA (tf.js) ----------

  function isAIAvailable() {
    var tf = G.tf;
    return !!(tf && tf.layers && typeof tf.layers.conv2d === 'function' &&
      typeof tf.input === 'function' && typeof tf.model === 'function' &&
      tf.train && typeof tf.train.adam === 'function');
  }

  function buildNet(tf, F) {
    var inp = tf.input({ shape: [null, null, 1] });
    var x = inp;
    for (var i = 0; i < 6; i++) {
      x = tf.layers.conv2d({
        filters: F, kernelSize: 3, padding: 'same', activation: 'relu'
      }).apply(x);
    }
    var res = tf.layers.conv2d({
      filters: 1, kernelSize: 3, padding: 'same', activation: 'linear',
      kernelInitializer: 'zeros', biasInitializer: 'zeros'
    }).apply(x);
    var out = tf.layers.add().apply([inp, res]);
    return tf.model({ inputs: inp, outputs: out });
  }

  // Recorte aleatório 48x48 da imagem (com clamp de borda) + simetria dihedral aleatória.
  function sampleCrop(img, S, dst) {
    var W = img.width, H = img.height, d = img.data;
    var x0 = Math.floor(Math.random() * Math.max(1, W - S + 1));
    var y0 = Math.floor(Math.random() * Math.max(1, H - S + 1));
    var r = Math.floor(Math.random() * 8);
    var fh = r & 1, fv = (r >> 1) & 1, tr = (r >> 2) & 1;
    for (var y = 0; y < S; y++) {
      for (var x = 0; x < S; x++) {
        var yy = y, xx = x, t;
        if (tr) { t = yy; yy = xx; xx = t; }
        if (fh) xx = S - 1 - xx;
        if (fv) yy = S - 1 - yy;
        var sy = clampi(y0 + yy, 0, H - 1);
        var sx = clampi(x0 + xx, 0, W - 1);
        dst[y * S + x] = d[sy * W + sx];
      }
    }
  }

  // Pares de treino: x = Lanczos(área-downscale(HR)), y = HR.
  function makeBatch(img, factor, B, S) {
    var xs = new Float32Array(B * S * S);
    var ys = new Float32Array(B * S * S);
    var hr = new Float32Array(S * S);
    var sm = S / factor;
    var small = new Float32Array(sm * sm);
    for (var b = 0; b < B; b++) {
      sampleCrop(img, S, hr);
      for (var sy = 0; sy < sm; sy++) {
        for (var sx = 0; sx < sm; sx++) {
          var acc = 0;
          for (var dy = 0; dy < factor; dy++) {
            for (var dx = 0; dx < factor; dx++) {
              acc += hr[(sy * factor + dy) * S + (sx * factor + dx)];
            }
          }
          small[sy * sm + sx] = acc / (factor * factor);
        }
      }
      var up = lanczosResample(small, sm, sm, factor).data;
      xs.set(up, b * S * S);
      ys.set(hr, b * S * S);
    }
    return { x: xs, y: ys };
  }

  // Treino zero-shot nas próprias imagens. Retorna o modelo (chamador faz dispose).
  async function trainModel(img, factor, quality, o) {
    o = o || {};
    if (!isAIAvailable()) throw new Error('IA indisponível');
    checkFactor(factor);
    checkSignal(o.signal);
    var tf = G.tf;
    var preset = PRESETS[quality] || PRESETS.fast;
    var cfg = { steps: preset.steps, F: preset.F, batch: preset.batch };
    if (o.aiOverride) {
      if (o.aiOverride.steps != null) cfg.steps = o.aiOverride.steps;
      if (o.aiOverride.F != null) cfg.F = o.aiOverride.F;
      if (o.aiOverride.batch != null) cfg.batch = o.aiOverride.batch;
    }

    var model = buildNet(tf, cfg.F);
    var opt = tf.train.adam(1e-3);
    var halveAt = Math.floor(0.7 * cfg.steps);
    try {
      for (var step = 0; step < cfg.steps; step++) {
        checkSignal(o.signal);
        if (step === halveAt && step > 0) opt.learningRate = 5e-4;
        var batch = makeBatch(img, factor, cfg.batch, CROP);
        var xT = tf.tensor4d(batch.x, [cfg.batch, CROP, CROP, 1]);
        var yT = tf.tensor4d(batch.y, [cfg.batch, CROP, CROP, 1]);
        var cost = opt.minimize(function () {
          var pred = model.apply(xT);
          return tf.mean(tf.abs(tf.sub(pred, yT)));
        }, true);
        cost.dispose();
        xT.dispose();
        yT.dispose();
        if (o.onProgress) {
          o.onProgress((step + 1) / cfg.steps,
            'Treinando IA de super-resolução… ' + (step + 1) + '/' + cfg.steps);
        }
        await nextFrame();
      }
    } catch (err) {
      model.dispose();
      throw err;
    } finally {
      if (opt.dispose) opt.dispose();
    }
    return model;
  }

  async function predictTile(tf, model, data, w, h) {
    var t = tf.tensor4d(data, [1, h, w, 1]);
    var p = model.predict(t);
    var arr = await p.data();
    t.dispose();
    p.dispose();
    return arr;
  }

  // Aplica o modelo: Lanczos para a grade final, depois blocos 256 com 16 px de contexto.
  async function applyModel(model, img, factor, o) {
    o = o || {};
    checkSignal(o.signal);
    var tf = G.tf;
    var up = lanczosResample(img.data, img.width, img.height, factor);
    var W = up.width, H = up.height;
    var out = new Float32Array(W * H);
    var tilesX = Math.ceil(W / TILE), tilesY = Math.ceil(H / TILE);
    var total = tilesX * tilesY, done = 0;

    for (var ty = 0; ty < tilesY; ty++) {
      for (var tx = 0; tx < tilesX; tx++) {
        checkSignal(o.signal);
        var cx0 = tx * TILE, cy0 = ty * TILE;
        var cw = Math.min(TILE, W - cx0), ch = Math.min(TILE, H - cy0);
        var ix0 = Math.max(0, cx0 - OVERLAP), iy0 = Math.max(0, cy0 - OVERLAP);
        var ix1 = Math.min(W, cx0 + cw + OVERLAP), iy1 = Math.min(H, cy0 + ch + OVERLAP);
        var iw = ix1 - ix0, ih = iy1 - iy0;
        var sub = new Float32Array(iw * ih);
        for (var y = 0; y < ih; y++) {
          for (var x = 0; x < iw; x++) {
            sub[y * iw + x] = up.data[(iy0 + y) * W + ix0 + x];
          }
        }
        var pred = await predictTile(tf, model, sub, iw, ih);
        for (y = 0; y < ch; y++) {
          for (x = 0; x < cw; x++) {
            out[(cy0 + y) * W + cx0 + x] = clamp01(pred[(cy0 - iy0 + y) * iw + (cx0 - ix0 + x)]);
          }
        }
        done++;
        if (o.onProgress) o.onProgress(done / total, 'Aplicando IA ' + done + '/' + total);
        await yieldNow();
      }
    }
    return { data: out, width: W, height: H };
  }

  // ---------- API pública ----------

  async function upscale(img, opts) {
    opts = opts || {};
    var factor = opts.factor == null ? 2 : opts.factor;
    var method = opts.method || 'edge';
    var sharpen = opts.sharpen == null ? 0.3 : opts.sharpen;
    var onProgress = opts.onProgress;
    var signal = opts.signal;
    checkFactor(factor);
    checkSignal(signal);

    if (method === 'ai') {
      if (!isAIAvailable()) throw new Error('IA indisponível');
      var model = await trainModel(img, factor, opts.aiQuality || 'fast', {
        signal: signal, onProgress: scaled(onProgress, 0, 0.6), aiOverride: opts.aiOverride
      });
      try {
        return await applyModel(model, img, factor, {
          signal: signal, onProgress: scaled(onProgress, 0.6, 1)
        });
      } finally {
        model.dispose();
      }
    }
    if (method !== 'lanczos' && method !== 'edge') throw new Error('Método desconhecido: ' + method);
    var r = classicalUpscale(img, factor, method, sharpen, signal);
    if (onProgress) onProgress(1, 'Pronto');
    return r;
  }

  async function upscaleSeries(slices, raws, opts) {
    opts = opts || {};
    var factor = opts.factor == null ? 2 : opts.factor;
    var method = opts.method || 'edge';
    var sharpen = opts.sharpen == null ? 0.3 : opts.sharpen;
    var aiQuality = opts.aiQuality || 'fast';
    var onProgress = opts.onProgress;
    var signal = opts.signal;
    checkFactor(factor);
    if (method !== 'ai' && method !== 'lanczos' && method !== 'edge') {
      throw new Error('Método desconhecido: ' + method);
    }
    if (!slices || !slices.length) throw new Error('Sem cortes');
    var Dicom = G.Dicom;
    if (!Dicom || typeof Dicom.rawToUnit !== 'function') throw new Error('Dicom indisponível');
    if (method === 'ai' && !isAIAvailable()) throw new Error('IA indisponível');
    checkSignal(signal);

    var n = slices.length;
    var outRaws = [];
    var model = null;
    try {
      if (method === 'ai') {
        // Treina uma vez no corte central e aplica em todos.
        var mi = Math.floor(n / 2);
        var midU = Dicom.rawToUnit(slices[mi], raws ? raws[mi] : slices[mi].raw);
        model = await trainModel(midU, factor, aiQuality, {
          signal: signal,
          onProgress: scaled(onProgress, 0, 0.6),
          aiOverride: opts.aiOverride
        });
      }

      for (var i = 0; i < n; i++) {
        checkSignal(signal);
        var s = slices[i];
        var u = Dicom.rawToUnit(s, raws ? raws[i] : s.raw);
        var up;
        if (method === 'ai') {
          up = await applyModel(model, u, factor, { signal: signal });
        } else {
          up = classicalUpscale(u, factor, method, sharpen, signal);
        }

        var lo = s.min;
        var range = (s.max === s.min) ? 1 : (s.max - s.min);
        var raw = new Float32Array(up.data.length);
        for (var k = 0; k < raw.length; k++) raw[k] = up.data[k] * range + lo;
        outRaws.push(raw);

        if (onProgress) {
          var frac = (i + 1) / n;
          if (method === 'ai') {
            onProgress(0.6 + 0.4 * frac, 'Aplicando no corte ' + (i + 1) + '/' + n);
          } else {
            onProgress(frac, 'Corte ' + (i + 1) + '/' + n);
          }
        }
        await yieldNow();
      }
    } finally {
      if (model) model.dispose();
    }

    var ps = slices[0].pixelSpacing;
    return {
      rows: slices[0].rows * factor,
      cols: slices[0].cols * factor,
      pixelSpacing: ps ? [ps[0] / factor, ps[1] / factor] : null,
      raws: outRaws
    };
  }

  var SuperRes = {
    upscale: upscale,
    upscaleSeries: upscaleSeries,
    isAIAvailable: isAIAvailable,
    _train: trainModel,
    _apply: applyModel
  };

  G.SuperRes = SuperRes;
  if (typeof module !== 'undefined' && module.exports) module.exports = SuperRes;
})(typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this));
