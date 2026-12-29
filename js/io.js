/* window.IO - leitura de arquivos/pasta/zip, exportacao zip, mosaico, video.
 * Contrato: ver PROJECT_MAP.md. Depende de window.Dicom e window.JSZip. */
(function () {
  'use strict';

  var IMG_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', bmp: 'image/bmp', gif: 'image/gif' };
  var DICOM_EXT = { dcm: true, ima: true };

  function yieldToUI() { return new Promise(function (r) { setTimeout(r, 0); }); }

  function baseName(p) {
    var s = String(p).replace(/\\/g, '/');
    var i = s.lastIndexOf('/');
    return i >= 0 ? s.slice(i + 1) : s;
  }

  function extOf(name) {
    var b = baseName(name);
    var i = b.lastIndexOf('.');
    return i > 0 ? b.slice(i + 1).toLowerCase() : '';
  }

  function errMsg(e) {
    return (e && e.message) ? e.message : String(e);
  }

  function isSkippedPath(p) {
    var s = String(p).replace(/\\/g, '/');
    if (/(^|\/)__MACOSX\//.test(s)) return true;
    var b = baseName(s);
    return b === '.DS_Store' || b.toUpperCase() === 'DICOMDIR' || b.indexOf('._') === 0;
  }

  // Uma funcao por arquivo: evita que o closure capture a variavel do laco.
  function fileEntry(f, name) {
    return { name: name, getArrayBuffer: function () { return f.arrayBuffer(); } };
  }

  // Achata File[]/FileList (e zips) em entradas {name, getArrayBuffer()}.
  async function flatten(files, onProgress, errors) {
    var list = Array.prototype.slice.call(files || []);
    var entries = [];
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      var name = f.webkitRelativePath || f.name;
      if (isSkippedPath(name)) continue;
      if (extOf(name) === 'zip') {
        try {
          onProgress(0, 'Abrindo ' + name + ' ...');
          var zip = await window.JSZip.loadAsync(await f.arrayBuffer());
          zip.forEach(function (path, zf) {
            if (zf.dir || isSkippedPath(path)) return;
            entries.push({
              name: path,
              getArrayBuffer: function () { return zf.async('arraybuffer'); }
            });
          });
        } catch (e) {
          errors.push({ name: name, message: errMsg(e) });
        }
      } else {
        entries.push(fileEntry(f, name));
      }
    }
    return entries;
  }

  // Decodifica imagem (PNG/JPG/...) e devolve img da Dicom.fromImageElement.
  async function decodeImage(ab, mime) {
    var blob = new Blob([ab], { type: mime });
    var canvas = document.createElement('canvas');
    var source = null;
    if (window.createImageBitmap) {
      try { source = await window.createImageBitmap(blob); } catch (e) { source = null; }
    }
    if (source) {
      canvas.width = source.width;
      canvas.height = source.height;
      canvas.getContext('2d').drawImage(source, 0, 0);
      if (source.close) source.close();
    } else {
      var url = URL.createObjectURL(blob);
      try {
        var el = await new Promise(function (res, rej) {
          var im = new Image();
          im.onload = function () { res(im); };
          im.onerror = function () { rej(new Error('imagem invalida')); };
          im.src = url;
        });
        canvas.width = el.naturalWidth;
        canvas.height = el.naturalHeight;
        canvas.getContext('2d').drawImage(el, 0, 0);
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    return window.Dicom.fromImageElement(canvas);
  }

  async function readInputs(files, opts) {
    var onProgress = (opts && opts.onProgress) || function () {};
    var dicoms = [], images = [], errors = [];
    var entries = await flatten(files, onProgress, errors);
    var total = entries.length;

    for (var i = 0; i < total; i++) {
      var e = entries[i];
      var base = baseName(e.name);
      var ext = extOf(base);
      try {
        var ab = await e.getArrayBuffer();
        if (window.Dicom.isDicom(ab)) {
          try {
            var pd = window.Dicom.parse(ab, base);
            if (pd.compressed) {
              onProgress(i / total, 'Descomprimindo ' + base);
              await window.Dicom.decodePixels(pd);
            }
            dicoms.push(pd);
          } catch (err) {
            errors.push({ name: e.name, message: errMsg(err) });
          }
        } else if (IMG_EXT[ext]) {
          try {
            images.push({ name: base, img: await decodeImage(ab, IMG_EXT[ext]) });
          } catch (err) {
            errors.push({ name: e.name, message: errMsg(err) });
          }
        } else if (!ext || DICOM_EXT[ext]) {
          // Arquivos sem preambulo DICM: tenta mesmo assim; erro so conta para .dcm/.ima.
          try {
            var pd2 = window.Dicom.parse(ab, base);
            if (pd2.compressed) await window.Dicom.decodePixels(pd2);
            dicoms.push(pd2);
          } catch (err) {
            if (DICOM_EXT[ext]) errors.push({ name: e.name, message: errMsg(err) });
          }
        }
      } catch (err) {
        if (DICOM_EXT[ext] || IMG_EXT[ext]) errors.push({ name: e.name, message: errMsg(err) });
      }
      onProgress((i + 1) / total, base);
      if ((i + 1) % 5 === 0) await yieldToUI();
    }
    if (total === 0) onProgress(1, 'Nenhum arquivo');
    return { dicoms: dicoms, images: images, errors: errors };
  }

  // items: [{name, data: ArrayBuffer|Blob|Uint8Array}]
  async function zipFiles(items) {
    var zip = new window.JSZip();
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var store = /\.(dcm|ima)$/i.test(it.name); // binarios DICOM quase nao comprimem
      zip.file(it.name, it.data, store
        ? { compression: 'STORE' }
        : { compression: 'DEFLATE', compressionOptions: { level: 1 } });
    }
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 1 } });
  }

  function imgToCanvas(img) {
    var w = img.width, h = img.height;
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d');
    var id = ctx.createImageData(w, h);
    var d = id.data, src = img.data;
    for (var i = 0, p = 0, n = w * h; i < n; i++, p += 4) {
      var x = src[i];
      x = x > 1 ? 1 : (x > 0 ? x : 0); // NaN vira 0
      var v = Math.round(x * 255);
      d[p] = v; d[p + 1] = v; d[p + 2] = v; d[p + 3] = 255;
    }
    ctx.putImageData(id, 0, 0);
    return canvas;
  }

  function canvasToBlob(canvas, type, quality) {
    type = type || 'image/png';
    if (quality === undefined) quality = 0.92;
    return new Promise(function (res, rej) {
      canvas.toBlob(function (b) {
        if (b) res(b); else rej(new Error('canvas.toBlob falhou'));
      }, type, quality);
    });
  }

  async function imagesToZip(imgs, opts) {
    opts = opts || {};
    var fmt = String(opts.format || 'png').toLowerCase();
    var prefix = opts.prefix || 'img';
    var isJpeg = fmt === 'jpeg' || fmt === 'jpg';
    var mime = isJpeg ? 'image/jpeg' : 'image/png';
    var ext = isJpeg ? 'jpg' : 'png';
    var pad = Math.max(3, String(imgs.length).length);
    var items = [];
    for (var i = 0; i < imgs.length; i++) {
      var blob = await canvasToBlob(imgToCanvas(imgs[i]), mime, 0.92);
      var num = String(i + 1);
      while (num.length < pad) num = '0' + num;
      items.push({ name: prefix + '_' + num + '.' + ext, data: blob });
      if ((i + 1) % 5 === 0) await yieldToUI();
    }
    return zipFiles(items);
  }

  function mosaic(imgs, opts) {
    opts = opts || {};
    var n = imgs.length;
    if (!n) throw new Error('mosaic: sem imagens');
    var cols = opts.cols > 0 ? Math.floor(opts.cols) : Math.ceil(Math.sqrt(n));
    var rows = Math.ceil(n / cols);
    var gap = opts.gap == null ? 2 : opts.gap;
    var labels = opts.labels || null;
    var tw = imgs[0].width, th = imgs[0].height;
    var W = cols * tw + (cols - 1) * gap;
    var H = rows * th + (rows - 1) * gap;

    var canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);

    for (var i = 0; i < n; i++) {
      var c = i % cols, r = Math.floor(i / cols);
      var x = c * (tw + gap), y = r * (th + gap);
      ctx.drawImage(imgToCanvas(imgs[i]), x, y, tw, th);
      if (labels && labels[i] != null && labels[i] !== '') {
        ctx.save();
        ctx.font = '12px sans-serif';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#fff';
        ctx.shadowColor = 'rgba(0,0,0,0.9)';
        ctx.shadowBlur = 3;
        ctx.shadowOffsetX = 1;
        ctx.shadowOffsetY = 1;
        ctx.fillText(String(labels[i]), x + 4, y + th - 6);
        ctx.restore();
      }
    }
    return canvas;
  }

  function pickMime() {
    if (!window.MediaRecorder || !window.MediaRecorder.isTypeSupported) return '';
    var list = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    for (var i = 0; i < list.length; i++) {
      if (window.MediaRecorder.isTypeSupported(list[i])) return list[i];
    }
    return '';
  }

  async function recordVideo(imgs, opts) {
    opts = opts || {};
    var fps = opts.fps > 0 ? opts.fps : 10;
    var loops = opts.loops > 0 ? Math.floor(opts.loops) : 1;
    if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) return null;
    if (!imgs || !imgs.length) return null;

    var w = Math.max(2, 2 * Math.floor(imgs[0].width / 2));
    var h = Math.max(2, 2 * Math.floor(imgs[0].height / 2));
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d');
    var stream = canvas.captureStream(fps);
    var track = stream.getVideoTracks ? stream.getVideoTracks()[0] : null;

    var mime = pickMime();
    var rec;
    try {
      rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    } catch (e) {
      rec = new MediaRecorder(stream);
    }
    var chunks = [];
    rec.ondataavailable = function (ev) { if (ev.data && ev.data.size) chunks.push(ev.data); };
    var stopped = new Promise(function (res, rej) {
      rec.onstop = res;
      rec.onerror = function (ev) { rej((ev && ev.error) || new Error('MediaRecorder falhou')); };
    });

    function draw(i) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(imgToCanvas(imgs[i]), 0, 0, w, h);
      if (track && track.requestFrame) track.requestFrame();
    }

    var n = imgs.length, total = n * loops, period = 1000 / fps, k = 0;
    draw(0);
    rec.start();
    var timer = setInterval(function () {
      k++;
      if (k >= total) {
        clearInterval(timer);
        rec.stop();
        return;
      }
      draw(k % n);
    }, period);

    try {
      await stopped;
    } finally {
      clearInterval(timer);
      stream.getTracks().forEach(function (t) { t.stop(); });
    }
    var type = rec.mimeType || mime || 'video/webm';
    return { blob: new Blob(chunks, { type: type }), ext: /mp4/.test(type) ? 'mp4' : 'webm' };
  }

  var downloadsApi; // undefined = ainda nao tentado; null = indisponivel
  async function getDownloadsApi() {
    if (downloadsApi !== undefined) return downloadsApi;
    var api = null;
    try {
      if (window.claude && window.claude.use) {
        api = await Promise.race([
          window.claude.use('downloads'),
          new Promise(function (r) { setTimeout(function () { r(null); }, 1500); })
        ]);
      }
    } catch (e) {
      api = null;
    }
    downloadsApi = api || null;
    return downloadsApi;
  }

  async function saveBlob(blob, filename) {
    var api = await getDownloadsApi();
    if (api) {
      await api.save({ filename: filename, data: blob }); // erros propagam para a UI
      return;
    }
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  window.IO = {
    readInputs: readInputs,
    zipFiles: zipFiles,
    imgToCanvas: imgToCanvas,
    canvasToBlob: canvasToBlob,
    imagesToZip: imagesToZip,
    mosaic: mosaic,
    recordVideo: recordVideo,
    saveBlob: saveBlob
  };
})();
