/*
 * filters.js - grayscale image filters for the MRI denoise / enhance pipeline.
 * Plain browser JavaScript (ES2019), no modules, no dependencies.
 * Exposes window.Filters.
 *
 * Image contract: img = { data: Float32Array, width, height }, grayscale,
 * values 0..1, row-major. Every filter takes (img, options), never mutates
 * its input, and returns a NEW img of the same size. Borders are handled by
 * clamping coordinates.
 */
(function (root) {
  'use strict';

  function opt(o, key, def) {
    return (o && o[key] !== undefined && o[key] !== null) ? o[key] : def;
  }

  function newImg(width, height, data) {
    return { data: data || new Float32Array(width * height), width: width, height: height };
  }

  function copyImg(img) {
    return newImg(img.width, img.height, new Float32Array(img.data));
  }

  function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }

  // ---------------------------------------------------------------------------
  // 1. Noise estimation (Immerkaer 1996)
  // ---------------------------------------------------------------------------
  function estimateNoise(img) {
    var W = img.width, H = img.height, d = img.data;
    if (W < 3 || H < 3) return 0;
    var sum = 0;
    for (var y = 1; y < H - 1; y++) {
      for (var x = 1; x < W - 1; x++) {
        var i = y * W + x;
        // kernel [[1,-2,1],[-2,4,-2],[1,-2,1]]
        var c = 4 * d[i]
          - 2 * (d[i - 1] + d[i + 1] + d[i - W] + d[i + W])
          + d[i - W - 1] + d[i - W + 1] + d[i + W - 1] + d[i + W + 1];
        sum += c < 0 ? -c : c;
      }
    }
    return Math.sqrt(Math.PI / 2) * sum / (6 * (W - 2) * (H - 2));
  }

  // ---------------------------------------------------------------------------
  // 2. Non-Local Means, integral-image variant.
  //    For each search shift, squared-difference images are box-summed over
  //    the patch with an integral image, so cost is O(W*H*searchWindow).
  //    Weight = exp(-max(d2 - 2*sigma^2, 0) / h^2), with sigma = h.
  // ---------------------------------------------------------------------------
  function nlm(img, o) {
    o = o || {};
    var W = img.width, H = img.height, src = img.data, N = W * H;
    var pr = Math.max(0, Math.round(opt(o, 'patchRadius', 1)));
    var sr = Math.max(0, Math.round(opt(o, 'searchRadius', 5)));
    var h = opt(o, 'h', null);
    if (!(h > 0)) h = Math.max(estimateNoise(img), 0.005);

    var s2 = 2 * h * h;
    var invH2 = 1 / (h * h);
    var W1 = W + 1;

    // all scratch buffers allocated once, outside the loops
    var num = new Float64Array(N);
    var den = new Float64Array(N);
    var D = new Float64Array(N);
    var II = new Float64Array(W1 * (H + 1));   // row 0 and column 0 stay zero
    var out = new Float32Array(N);

    for (var dy = -sr; dy <= sr; dy++) {
      for (var dx = -sr; dx <= sr; dx++) {
        // squared difference between each pixel and its shifted neighbour
        var y, x;
        for (y = 0; y < H; y++) {
          var ny = y + dy;
          ny = ny < 0 ? 0 : (ny >= H ? H - 1 : ny);
          for (x = 0; x < W; x++) {
            var nx = x + dx;
            nx = nx < 0 ? 0 : (nx >= W ? W - 1 : nx);
            var df = src[y * W + x] - src[ny * W + nx];
            D[y * W + x] = df * df;
          }
        }

        // integral image of D
        var rowSum;
        for (y = 0; y < H; y++) {
          rowSum = 0;
          for (x = 0; x < W; x++) {
            rowSum += D[y * W + x];
            II[(y + 1) * W1 + x + 1] = II[y * W1 + x + 1] + rowSum;
          }
        }

        // box sums -> mean patch distance -> weights -> accumulate
        for (y = 0; y < H; y++) {
          var y0 = y - pr < 0 ? 0 : y - pr;
          var y1 = y + pr >= H ? H - 1 : y + pr;
          var cy = y + dy;
          cy = cy < 0 ? 0 : (cy >= H ? H - 1 : cy);
          var rowA = (y1 + 1) * W1, rowB = y0 * W1;
          var hgt = y1 - y0 + 1;
          for (x = 0; x < W; x++) {
            var x0 = x - pr < 0 ? 0 : x - pr;
            var x1 = x + pr >= W ? W - 1 : x + pr;
            var s = II[rowA + x1 + 1] - II[rowB + x1 + 1] - II[rowA + x0] + II[rowB + x0];
            var d2 = s / ((x1 - x0 + 1) * hgt);
            var ex = d2 - s2;
            if (ex < 0) ex = 0;
            var w = Math.exp(-ex * invH2);
            var cx = x + dx;
            cx = cx < 0 ? 0 : (cx >= W ? W - 1 : cx);
            var i = y * W + x;
            num[i] += w * src[cy * W + cx];
            den[i] += w;
          }
        }
      }
    }

    for (var k = 0; k < N; k++) {
      out[k] = den[k] > 0 ? num[k] / den[k] : src[k];
    }
    return newImg(W, H, out);
  }

  // ---------------------------------------------------------------------------
  // 3. Bilateral filter. Spatial weights precomputed; range weights come from
  //    a 1024-bin LUT over |diff| in 0..1.
  // ---------------------------------------------------------------------------
  function bilateral(img, o) {
    o = o || {};
    var sS = Math.max(1e-6, opt(o, 'sigmaS', 2));
    var sR = Math.max(1e-6, opt(o, 'sigmaR', 0.08));
    var W = img.width, H = img.height, src = img.data, N = W * H;
    var r = Math.ceil(2 * sS);
    var side = 2 * r + 1;

    var sw = new Float64Array(side * side);
    var j, i;
    for (j = -r; j <= r; j++) {
      for (i = -r; i <= r; i++) {
        sw[(j + r) * side + (i + r)] = Math.exp(-(i * i + j * j) / (2 * sS * sS));
      }
    }

    var LUT_N = 1024;
    var lut = new Float64Array(LUT_N);
    for (var k = 0; k < LUT_N; k++) {
      var dd = k / (LUT_N - 1);
      lut[k] = Math.exp(-(dd * dd) / (2 * sR * sR));
    }

    var out = new Float32Array(N);
    for (var y = 0; y < H; y++) {
      for (var x = 0; x < W; x++) {
        var center = src[y * W + x];
        var num = 0, den = 0;
        for (j = -r; j <= r; j++) {
          var ny = y + j;
          ny = ny < 0 ? 0 : (ny >= H ? H - 1 : ny);
          for (i = -r; i <= r; i++) {
            var nx = x + i;
            nx = nx < 0 ? 0 : (nx >= W ? W - 1 : nx);
            var v = src[ny * W + nx];
            var diff = v - center;
            if (diff < 0) diff = -diff;
            var li = (diff * (LUT_N - 1) + 0.5) | 0;
            if (li > LUT_N - 1) li = LUT_N - 1;
            var wgt = sw[(j + r) * side + (i + r)] * lut[li];
            num += wgt * v;
            den += wgt;
          }
        }
        out[y * W + x] = den > 0 ? num / den : center;
      }
    }
    return newImg(W, H, out);
  }

  // ---------------------------------------------------------------------------
  // 4. Perona-Malik anisotropic diffusion, 4-neighbour, Neumann borders.
  //    Explicit scheme; lambda <= 0.25 keeps it stable.
  // ---------------------------------------------------------------------------
  function anisotropic(img, o) {
    o = o || {};
    var iters = Math.max(0, Math.round(opt(o, 'iterations', 10)));
    var kappa = Math.max(1e-9, opt(o, 'kappa', 0.05));
    var lambda = opt(o, 'lambda', 0.2);
    var W = img.width, H = img.height, N = W * H;
    var invK2 = 1 / (kappa * kappa);

    var a = new Float32Array(img.data);   // copy: input is never touched
    var b = new Float32Array(N);

    for (var it = 0; it < iters; it++) {
      for (var y = 0; y < H; y++) {
        var yN = y > 0 ? y - 1 : y;
        var yS = y < H - 1 ? y + 1 : y;
        for (var x = 0; x < W; x++) {
          var xW = x > 0 ? x - 1 : x;
          var xE = x < W - 1 ? x + 1 : x;
          var i = y * W + x;
          var c = a[i];
          var dN = a[yN * W + x] - c;
          var dS = a[yS * W + x] - c;
          var dW = a[y * W + xW] - c;
          var dE = a[y * W + xE] - c;
          var flux = Math.exp(-dN * dN * invK2) * dN
                   + Math.exp(-dS * dS * invK2) * dS
                   + Math.exp(-dW * dW * invK2) * dW
                   + Math.exp(-dE * dE * invK2) * dE;
          b[i] = c + lambda * flux;
        }
      }
      var tmp = a; a = b; b = tmp;
    }
    return newImg(W, H, a);
  }

  // ---------------------------------------------------------------------------
  // 5. CLAHE: per-tile clipped histograms -> CDF LUTs, bilinear blend between
  //    the four nearest tile LUTs.
  // ---------------------------------------------------------------------------

  // For each pixel coordinate p in [0,n): the two tile indices (i0, i1) whose
  // centres bracket it, and the interpolation weight wt toward i1.
  function tileAxis(n, T, i0, i1, wt) {
    var size = n / T;
    for (var p = 0; p < n; p++) {
      var u = (p + 0.5) / size - 0.5;
      var f = Math.floor(u);
      if (f < 0) {
        i0[p] = 0; i1[p] = 0; wt[p] = 0;
      } else if (f >= T - 1) {
        i0[p] = T - 1; i1[p] = T - 1; wt[p] = 0;
      } else {
        i0[p] = f; i1[p] = f + 1; wt[p] = u - f;
      }
    }
  }

  function clahe(img, o) {
    o = o || {};
    var clipLimit = opt(o, 'clipLimit', 2.0);
    var T = Math.max(1, Math.round(opt(o, 'tiles', 8)));
    var bins = Math.max(2, Math.round(opt(o, 'bins', 256)));
    var W = img.width, H = img.height, src = img.data, N = W * H;
    var nT = T * T;

    var hist = new Float64Array(nT * bins);
    var counts = new Float64Array(nT);
    var lut = new Float32Array(nT * bins);
    var tileX = new Int32Array(W), tileY = new Int32Array(H);
    var x, y, t, b;

    for (x = 0; x < W; x++) tileX[x] = Math.min(T - 1, Math.floor(x * T / W));
    for (y = 0; y < H; y++) tileY[y] = Math.min(T - 1, Math.floor(y * T / H));

    // histograms
    for (y = 0; y < H; y++) {
      for (x = 0; x < W; x++) {
        t = tileY[y] * T + tileX[x];
        b = Math.floor(src[y * W + x] * bins);
        if (b < 0) b = 0; else if (b >= bins) b = bins - 1;
        hist[t * bins + b] += 1;
        counts[t] += 1;
      }
    }

    // clip, redistribute excess uniformly, build CDF LUT per tile
    for (t = 0; t < nT; t++) {
      var base = t * bins;
      var n = counts[t];
      if (n === 0) {
        for (b = 0; b < bins; b++) lut[base + b] = (b + 0.5) / bins;
        continue;
      }
      var clip = clipLimit > 0 ? clipLimit * n / bins : n;
      var excess = 0;
      for (b = 0; b < bins; b++) {
        if (hist[base + b] > clip) {
          excess += hist[base + b] - clip;
          hist[base + b] = clip;
        }
      }
      var add = excess / bins;
      var cum = 0, cdfMin = -1;
      for (b = 0; b < bins; b++) {
        var hv = hist[base + b] + add;
        cum += hv;
        lut[base + b] = cum;
        if (cdfMin < 0 && hv > 0) cdfMin = cum;
      }
      var denom = cum - cdfMin;
      for (b = 0; b < bins; b++) {
        lut[base + b] = denom > 0 ? (lut[base + b] - cdfMin) / denom : (b + 0.5) / bins;
      }
    }

    // bilinear interpolation between tile LUTs
    var tx0 = new Int32Array(W), tx1 = new Int32Array(W), twx = new Float64Array(W);
    var ty0 = new Int32Array(H), ty1 = new Int32Array(H), twy = new Float64Array(H);
    tileAxis(W, T, tx0, tx1, twx);
    tileAxis(H, T, ty0, ty1, twy);

    var out = new Float32Array(N);
    for (y = 0; y < H; y++) {
      var r0 = ty0[y] * T, r1 = ty1[y] * T, ay = twy[y];
      for (x = 0; x < W; x++) {
        var c0 = tx0[x], c1 = tx1[x], ax = twx[x];
        var bb = Math.floor(src[y * W + x] * bins);
        if (bb < 0) bb = 0; else if (bb >= bins) bb = bins - 1;
        var l00 = lut[(r0 + c0) * bins + bb];
        var l01 = lut[(r0 + c1) * bins + bb];
        var l10 = lut[(r1 + c0) * bins + bb];
        var l11 = lut[(r1 + c1) * bins + bb];
        out[y * W + x] = (1 - ay) * ((1 - ax) * l00 + ax * l01)
                       + ay * ((1 - ax) * l10 + ax * l11);
      }
    }
    return newImg(W, H, out);
  }

  // ---------------------------------------------------------------------------
  // 6/7. Separable Gaussian blur (clamped borders) and unsharp masking.
  // ---------------------------------------------------------------------------
  function gaussianKernel(sigma) {
    var r = Math.max(1, Math.ceil(3 * sigma));
    var k = new Float64Array(2 * r + 1);
    var s = 0, t;
    for (t = -r; t <= r; t++) {
      k[t + r] = Math.exp(-(t * t) / (2 * sigma * sigma));
      s += k[t + r];
    }
    for (t = 0; t < k.length; t++) k[t] /= s;
    return { k: k, r: r };
  }

  function blurSeparable(img, sigma) {
    if (!(sigma > 0)) return copyImg(img);
    var W = img.width, H = img.height, src = img.data, N = W * H;
    var ker = gaussianKernel(sigma), k = ker.k, r = ker.r;
    var tmp = new Float32Array(N);
    var out = new Float32Array(N);
    var x, y, t;

    for (y = 0; y < H; y++) {
      for (x = 0; x < W; x++) {
        var acc = 0;
        for (t = -r; t <= r; t++) {
          var nx = x + t;
          nx = nx < 0 ? 0 : (nx >= W ? W - 1 : nx);
          acc += k[t + r] * src[y * W + nx];
        }
        tmp[y * W + x] = acc;
      }
    }
    for (y = 0; y < H; y++) {
      for (x = 0; x < W; x++) {
        var acc2 = 0;
        for (t = -r; t <= r; t++) {
          var ny = y + t;
          ny = ny < 0 ? 0 : (ny >= H ? H - 1 : ny);
          acc2 += k[t + r] * tmp[ny * W + x];
        }
        out[y * W + x] = acc2;
      }
    }
    return newImg(W, H, out);
  }

  function gaussianBlur(img, o) {
    return blurSeparable(img, opt(o, 'sigma', 1));
  }

  function unsharp(img, o) {
    o = o || {};
    var radius = opt(o, 'radius', 1.5);
    var amount = opt(o, 'amount', 0.8);
    var threshold = opt(o, 'threshold', 0);
    var W = img.width, H = img.height, src = img.data, N = W * H;
    var blur = blurSeparable(img, radius).data;
    var out = new Float32Array(N);
    for (var i = 0; i < N; i++) {
      var v = src[i];
      var diff = v - blur[i];
      if ((diff < 0 ? -diff : diff) > threshold) {
        v = v + amount * diff;
      }
      out[i] = clamp01(v);
    }
    return newImg(W, H, out);
  }

  // ---------------------------------------------------------------------------
  // 8. Brightness / contrast / gamma
  // ---------------------------------------------------------------------------
  function adjust(img, o) {
    o = o || {};
    var brightness = opt(o, 'brightness', 0);
    var contrast = opt(o, 'contrast', 1);
    var gamma = opt(o, 'gamma', 1);
    var g = gamma > 0 ? 1 / gamma : 1;
    var W = img.width, H = img.height, src = img.data, N = W * H;
    var out = new Float32Array(N);
    for (var i = 0; i < N; i++) {
      var v = clamp01((src[i] - 0.5) * contrast + 0.5 + brightness);
      out[i] = g === 1 ? v : Math.pow(v, g);
    }
    return newImg(W, H, out);
  }

  // ---------------------------------------------------------------------------
  // 9. Percentile stretch to 0..1 using a 4096-bin histogram over the data range.
  // ---------------------------------------------------------------------------
  function normalize(img, o) {
    o = o || {};
    var lowPct = opt(o, 'lowPct', 0.5);
    var highPct = opt(o, 'highPct', 99.5);
    var W = img.width, H = img.height, src = img.data, N = W * H;

    var mn = Infinity, mx = -Infinity, i;
    for (i = 0; i < N; i++) {
      var v0 = src[i];
      if (v0 < mn) mn = v0;
      if (v0 > mx) mx = v0;
    }
    var range = mx - mn;
    if (!(range > 0) || N === 0) return copyImg(img);

    var B = 4096;
    var hist = new Float64Array(B);
    for (i = 0; i < N; i++) {
      var b = Math.floor((src[i] - mn) / range * B);
      if (b >= B) b = B - 1;
      if (b < 0) b = 0;
      hist[b] += 1;
    }

    var binW = range / B;
    var loTarget = N * lowPct / 100, hiTarget = N * highPct / 100;
    var lo = mn, hi = mx, cum = 0, k;
    for (k = 0; k < B; k++) {
      cum += hist[k];
      if (cum >= loTarget) { lo = mn + k * binW; break; }
    }
    cum = 0;
    for (k = 0; k < B; k++) {
      cum += hist[k];
      if (cum >= hiTarget) { hi = mn + (k + 1) * binW; break; }
    }
    if (!(hi > lo)) return copyImg(img);

    var out = new Float32Array(N);
    var inv = 1 / (hi - lo);
    for (i = 0; i < N; i++) {
      out[i] = clamp01((src[i] - lo) * inv);
    }
    return newImg(W, H, out);
  }

  // ---------------------------------------------------------------------------
  // 10. Pipeline: [{op:'nlm', h:0.05}, {op:'clahe', clipLimit:2}, ...]
  // ---------------------------------------------------------------------------
  var api = {
    estimateNoise: estimateNoise,
    nlm: nlm,
    bilateral: bilateral,
    anisotropic: anisotropic,
    clahe: clahe,
    unsharp: unsharp,
    gaussianBlur: gaussianBlur,
    adjust: adjust,
    normalize: normalize,

    pipeline: function (img, steps) {
      var cur = img;
      var list = steps || [];
      for (var s = 0; s < list.length; s++) {
        var step = list[s] || {};
        var fn = (step.op !== 'pipeline' && step.op !== 'metrics') ? api[step.op] : null;
        if (typeof fn !== 'function' || fn === estimateNoise) {
          throw new Error('Filters.pipeline: unknown op "' + step.op + '"');
        }
        cur = fn(cur, step);
      }
      return cur === img ? copyImg(img) : cur;
    },

    // PSNR (peak 1) and MSE between two images of the same size
    metrics: function (a, b) {
      var da = a.data, db = b.data;
      var n = Math.min(da.length, db.length);
      var s = 0;
      for (var i = 0; i < n; i++) {
        var d = da[i] - db[i];
        s += d * d;
      }
      var mse = n > 0 ? s / n : 0;
      var psnr = mse > 0 ? 10 * Math.log(1 / mse) / Math.LN10 : Infinity;
      return { psnr: psnr, mse: mse };
    }
  };

  // Noise measured where the eye sees it: std of the flattest 8x8 blocks inside tissue.
  function flatBlocks(img, opts) {
    opts = opts || {};
    var B = opts.block || 8, W = img.width, H = img.height, d = img.data;
    var tot = 0, i;
    for (i = 0; i < d.length; i++) tot += d[i];
    var thr = 0.5 * tot / d.length, list = [];
    for (var by = 0; by + B <= H; by += B) {
      for (var bx = 0; bx + B <= W; bx += B) {
        var sm = 0, s2 = 0, mn = Infinity, mx = -Infinity;
        for (var y = by; y < by + B; y++) {
          for (var x = bx; x < bx + B; x++) {
            var v = d[y * W + x]; sm += v; s2 += v * v; if (v < mn) mn = v; if (v > mx) mx = v;
          }
        }
        var m = sm / (B * B), sd = Math.sqrt(Math.max(0, s2 / (B * B) - m * m));
        if (mx > mn && sd > 0 && m > thr) list.push({ bx: bx, by: by, sd: sd });
      }
    }
    if (list.length < 8) { // tiny or dark image: fall back to all non-constant blocks
      list = [];
      for (by = 0; by + B <= H; by += B) for (bx = 0; bx + B <= W; bx += B) list.push({ bx: bx, by: by, sd: blockSd(img, bx, by, B) });
      list = list.filter(function (o) { return o.sd > 0; });
    }
    list.sort(function (a, b) { return a.sd - b.sd; });
    var start = Math.floor(list.length * 0.05), n = Math.max(4, Math.floor(list.length * 0.2));
    return list.slice(start, start + n).map(function (o) { return { bx: o.bx, by: o.by, B: B }; });
  }
  function blockSd(img, bx, by, B) {
    var W = img.width, d = img.data, sm = 0, s2 = 0;
    for (var y = by; y < by + B; y++) for (var x = bx; x < bx + B; x++) { var v = d[y * W + x]; sm += v; s2 += v * v; }
    var m = sm / (B * B);
    return Math.sqrt(Math.max(0, s2 / (B * B) - m * m));
  }
  function noiseLevel(img, blocks) {
    blocks = blocks || flatBlocks(img);
    if (!blocks.length) return 0;
    var v = blocks.map(function (o) { return blockSd(img, o.bx, o.by, o.B); }).sort(function (a, b) { return a - b; });
    return v[v.length >> 1];
  }
  function noiseReduction(before, after) {
    var bl = flatBlocks(before), a = noiseLevel(before, bl), b = noiseLevel(after, bl);
    return { before: a, after: b, pct: a > 0 ? (1 - b / a) * 100 : 0 };
  }

  api.flatBlocks = flatBlocks;
  api.noiseLevel = noiseLevel;
  api.noiseReduction = noiseReduction;
  root.Filters = api;
})(typeof window !== 'undefined' ? window : this);
