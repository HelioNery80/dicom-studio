/* window.Batch — denoise da série inteira (NLM, bilateral, anisotrópica, IA).
 * Contrato: ver PROJECT_MAP.md. Sem ES modules; carrega no navegador e no Node
 * (com global.window = global antes do require). */
(function () {
  'use strict';

  var root = typeof window !== 'undefined' ? window : globalThis;

  var QUALITY = {
    fast: { epochs: 15, stepsPerEpoch: 10, features: 8 },
    std: { epochs: 30, stepsPerEpoch: 20, features: 16 },
    high: { epochs: 60, stepsPerEpoch: 25, features: 24 }
  };

  var METHODS = { nlm: true, bilateral: true, aniso: true, ai: true };

  function yieldTurn() {
    return new Promise(function (resolve) { setTimeout(resolve, 0); });
  }

  function checkAbort(signal) {
    if (signal && signal.aborted) throw new Error('Cancelado');
  }

  function median(values) {
    var a = values.slice().sort(function (x, y) { return x - y; });
    var n = a.length;
    if (!n) return 0;
    var m = n >> 1;
    return n % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  // Até 9 índices igualmente espaçados (inclui primeiro e último corte).
  function sampleIndices(n) {
    var k = Math.min(9, n);
    var idx = [];
    if (k === 1) return [0];
    for (var i = 0; i < k; i++) idx.push(Math.round(i * (n - 1) / (k - 1)));
    return idx;
  }

  function estimateSeriesNoise(slices) {
    var idx = sampleIndices(slices.length);
    var sig = idx.map(function (i) {
      return root.Filters.noiseLevel(root.Dicom.rawToUnit(slices[i]));
    });
    return median(sig);
  }

  function denoiseClassical(u, method, sigma, strength, searchRadius) {
    if (method === 'nlm') {
      return root.Filters.nlm(u, {
        h: Math.max(1.7 * sigma * strength, 0.003),
        patchRadius: 2,
        searchRadius: searchRadius || 7
      });
    }
    if (method === 'bilateral') {
      return root.Filters.bilateral(u, {
        sigmaS: 2 + strength,
        sigmaR: Math.max(3 * sigma * strength, 0.005)
      });
    }
    return root.Filters.anisotropic(u, {
      iterations: Math.round(15 + 20 * strength),
      kappa: Math.max(2 * sigma * strength, 0.003),
      lambda: 0.2
    });
  }

  // Cortes vizinhos lado a lado (mesma altura, mesma largura).
  function buildTrainingImage(units) {
    if (units.length === 1) return units[0];
    var w = units[0].width;
    var h = units[0].height;
    var k = units.length;
    var out = new Float32Array(w * k * h);
    for (var s = 0; s < k; s++) {
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          out[y * w * k + s * w + x] = units[s].data[y * w + x];
        }
      }
    }
    return { data: out, width: w * k, height: h };
  }

  // Perfil por potência do magneto: campo baixo tem SNR menor e pede filtro mais forte;
  // 3T tem SNR alto e pede filtro mais leve para não apagar textura.
  var FIELD_PROFILES = {
    '0.2T': { label: '0.2T (baixo campo)', strengthMul: 1.35, searchRadius: 8, srSharpen: 0.2, minAiQuality: 'std' },
    '1.5T': { label: '1.5T', strengthMul: 1.0, searchRadius: 7, srSharpen: 0.3, minAiQuality: null },
    '3T': { label: '3T (alto campo)', strengthMul: 0.8, searchRadius: 6, srSharpen: 0.35, minAiQuality: null }
  };
  var DEFAULT_PROFILE = { label: 'desconhecida', strengthMul: 1.0, searchRadius: 7, srSharpen: 0.3, minAiQuality: null };
  function fieldClassOf(slices) {
    var s = slices && slices[0];
    return (s && s.fieldClass) || null;
  }
  function profileFor(fieldClass) {
    return FIELD_PROFILES[fieldClass] || DEFAULT_PROFILE;
  }
  // Intensidade efetiva = escolhida pelo usuário × multiplicador da potência (se o ajuste automático estiver ligado).
  function effectiveStrength(slices, strength, fieldAuto) {
    if (fieldAuto === false) return strength;
    return Math.round(strength * profileFor(fieldClassOf(slices)).strengthMul * 100) / 100;
  }
  var AIQ_ORDER = ['fast', 'std', 'high'];

  async function denoiseSeries(slices, opts) {
    opts = opts || {};
    var method = opts.method || 'nlm';
    var prof = opts.fieldAuto === false ? DEFAULT_PROFILE : profileFor(fieldClassOf(slices));
    var strength = effectiveStrength(slices, opts.strength == null ? 0.6 : opts.strength, opts.fieldAuto);
    var aiQuality = opts.aiQuality || 'std';
    if (prof.minAiQuality && AIQ_ORDER.indexOf(aiQuality) < AIQ_ORDER.indexOf(prof.minAiQuality)) aiQuality = prof.minAiQuality;
    var onProgress = opts.onProgress || function () {};
    var signal = opts.signal;
    var n = slices.length;
    var out = [];

    if (!METHODS[method]) throw new Error('Método desconhecido: ' + method);
    if (!n) {
      onProgress(1, 'Concluído');
      return out;
    }

    if (method !== 'ai') {
      checkAbort(signal);
      var sigma = estimateSeriesNoise(slices);
      for (var i = 0; i < n; i++) {
        checkAbort(signal);
        onProgress(i / n, 'Corte ' + (i + 1) + '/' + n);
        var u = root.Dicom.rawToUnit(slices[i]);
        var d = denoiseClassical(u, method, sigma, strength, prof.searchRadius);
        out.push(root.Dicom.unitToRaw(slices[i], d));
        await yieldTurn();
      }
    } else {
      if (!root.AIDenoise || !root.AIDenoise.isAvailable()) {
        throw new Error('IA indisponível neste navegador');
      }
      var preset = QUALITY[aiQuality];
      if (!preset) throw new Error('Qualidade de IA desconhecida: ' + aiQuality);

      var cfg = { epochs: preset.epochs, stepsPerEpoch: preset.stepsPerEpoch, features: preset.features };
      // Somente para testes: sobrescreve epochs/stepsPerEpoch do preset.
      if (opts.aiOverride) {
        Object.keys(opts.aiOverride).forEach(function (k) { cfg[k] = opts.aiOverride[k]; });
      }

      // Treino único: corte do meio + vizinhos (3 cortes lado a lado quando possível).
      var mid = Math.floor(n / 2);
      var ctx = n >= 3 ? [mid - 1, mid, mid + 1] : [mid];
      var trainImg = buildTrainingImage(ctx.map(function (j) {
        return root.Dicom.rawToUnit(slices[j]);
      }));

      var trained = null;
      try {
        trained = await root.AIDenoise.train(trainImg, Object.assign({}, cfg, {
          batchSize: 8,
          patchSize: 48,
          onProgress: function (f, loss) {
            var txt = typeof loss === 'number' ? loss.toFixed(4) : '…';
            onProgress(f * 0.6, 'Treinando IA… perda ' + txt);
          },
          signal: signal
        }));

        for (var k = 0; k < n; k++) {
          checkAbort(signal);
          var uk = root.Dicom.rawToUnit(slices[k]);
          var den = await root.AIDenoise.denoise(uk, trained);
          onProgress(0.6 + 0.4 * k / n, 'Aplicando IA no corte ' + (k + 1) + '/' + n);

          var fin;
          if (strength < 1) {
            fin = new Float32Array(uk.data.length);
            for (var j = 0; j < fin.length; j++) {
              fin[j] = uk.data[j] * (1 - strength) + den.data[j] * strength;
            }
          } else {
            fin = den.data;
          }
          out.push(root.Dicom.unitToRaw(slices[k], { data: fin, width: uk.width, height: uk.height }));
        }
      } finally {
        if (trained) root.AIDenoise.dispose(trained);
      }
    }

    onProgress(1, 'Concluído');
    return out;
  }

  root.Batch = {
    denoiseSeries: denoiseSeries,
    estimateSeriesNoise: estimateSeriesNoise,
    FIELD_PROFILES: FIELD_PROFILES,
    profileFor: profileFor,
    fieldClassOf: fieldClassOf,
    effectiveStrength: effectiveStrength
  };
})();
