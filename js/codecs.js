/*
 * window.DicomCodecs — decoders for compressed DICOM pixel data (first frame).
 *   JPEG 2000 (.4.90/.4.91)  → OpenJPEG (codec-openjpeg, loaded on demand from jsdelivr)
 *   JPEG-LS (.4.80/.4.81)    → CharLS   (codec-charls,   loaded on demand from jsdelivr)
 *   JPEG Lossless (.4.57/.4.70) → JpegLosslessDecoder (vendor-jpeg-lossless.js, inline)
 *   JPEG Baseline 8 bits (.4.50) → decoder nativo do navegador
 *   RLE Lossless (.5)        → implementação própria
 * decode(ts, bytes, info) → Promise<{ data: TypedArray (interleaved), components, signed }>
 */
(function (root) {
  'use strict';

  var TS = {
    J2K: ['1.2.840.10008.1.2.4.90', '1.2.840.10008.1.2.4.91'],
    JLS: ['1.2.840.10008.1.2.4.80', '1.2.840.10008.1.2.4.81'],
    JLL: ['1.2.840.10008.1.2.4.57', '1.2.840.10008.1.2.4.70'],
    JPG8: ['1.2.840.10008.1.2.4.50'],
    RLE: ['1.2.840.10008.1.2.5']
  };
  var NAMES = {
    '1.2.840.10008.1.2.4.90': 'JPEG 2000 sem perdas', '1.2.840.10008.1.2.4.91': 'JPEG 2000',
    '1.2.840.10008.1.2.4.80': 'JPEG-LS sem perdas', '1.2.840.10008.1.2.4.81': 'JPEG-LS quase sem perdas',
    '1.2.840.10008.1.2.4.57': 'JPEG sem perdas', '1.2.840.10008.1.2.4.70': 'JPEG sem perdas (SV1)',
    '1.2.840.10008.1.2.4.50': 'JPEG baseline', '1.2.840.10008.1.2.4.51': 'JPEG estendido 12 bits',
    '1.2.840.10008.1.2.5': 'RLE'
  };
  var CDN = {
    OpenJPEGJS: 'https://cdn.jsdelivr.net/npm/@cornerstonejs/codec-openjpeg@1.3.6/dist/openjpegjs_decode.js',
    CharLS: 'https://cdn.jsdelivr.net/npm/@cornerstonejs/codec-charls@1.2.7/dist/charlsjs_decode.js'
  };
  // Node tests may set DicomCodecs.nodePaths = { OpenJPEGJS: '/path/openjpegjs_decode.js', CharLS: ... }
  var api = { nodePaths: {} };
  var modules = {};

  function inList(list, ts) { return list.indexOf(ts) >= 0; }
  function supports(ts) {
    return inList(TS.J2K, ts) || inList(TS.JLS, ts) || inList(TS.JLL, ts) || inList(TS.JPG8, ts) || inList(TS.RLE, ts);
  }
  function name(ts) { return NAMES[ts] || ts; }

  function loadScript(globalName) {
    if (root[globalName]) return Promise.resolve(root[globalName]);
    if (typeof document === 'undefined') {
      var p = api.nodePaths[globalName];
      if (!p) return Promise.reject(new Error('Decodificador ' + globalName + ' indisponível'));
      // eslint-disable-next-line no-undef
      root[globalName] = require(p);
      return Promise.resolve(root[globalName]);
    }
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = CDN[globalName];
      s.async = true;
      s.onload = function () {
        if (root[globalName]) resolve(root[globalName]);
        else reject(new Error('Decodificador ' + globalName + ' não carregou'));
      };
      s.onerror = function () {
        reject(new Error('Sem internet para baixar o decodificador ' + globalName + ' (cdn.jsdelivr.net)'));
      };
      document.head.appendChild(s);
    });
  }

  function emModule(globalName) {
    if (!modules[globalName]) {
      modules[globalName] = loadScript(globalName).then(function (factory) { return factory({ print: function () {}, printErr: function () {} }); })
        .catch(function (e) { modules[globalName] = null; throw e; });
    }
    return modules[globalName];
  }

  // Copies an emscripten decoded byte buffer into a typed array of the right kind.
  function typed(bytes, bits, signed, count) {
    var out;
    if (bits <= 8) {
      out = signed ? new Int8Array(count) : new Uint8Array(count);
      out.set(signed ? new Int8Array(bytes.buffer, bytes.byteOffset, count) : bytes.subarray(0, count));
      return out;
    }
    var copy = bytes.slice(0, count * 2); // aligned copy
    return signed ? new Int16Array(copy.buffer) : new Uint16Array(copy.buffer);
  }

  function decodeEm(globalName, cls, bytes) {
    return emModule(globalName).then(function (m) {
      var dec = new m[cls]();
      try {
        var enc = dec.getEncodedBuffer(bytes.length);
        enc.set(bytes);
        dec.decode();
        var fi = dec.getFrameInfo();
        var comps = fi.componentCount || 1;
        var n = fi.width * fi.height * comps;
        var bits = fi.bitsPerSample;
        var data = typed(dec.getDecodedBuffer(), bits, !!fi.isSigned, n);
        // CharLS: interleaveMode 0 = planar for colour images
        if (comps === 3 && cls === 'JpegLSDecoder' && dec.getInterleaveMode && dec.getInterleaveMode() === 0) {
          data = planarToInterleaved(data, fi.width * fi.height);
        }
        return { data: data, components: comps, signed: !!fi.isSigned, width: fi.width, height: fi.height };
      } finally {
        if (dec.delete) dec.delete();
      }
    });
  }

  function planarToInterleaved(src, n) {
    var out = new src.constructor(src.length);
    for (var i = 0; i < n; i++) {
      out[3 * i] = src[i];
      out[3 * i + 1] = src[n + i];
      out[3 * i + 2] = src[2 * n + i];
    }
    return out;
  }

  function decodeLossless(bytes, info) {
    var D = root.JpegLosslessDecoder;
    if (!D) return Promise.reject(new Error('Decodificador JPEG sem perdas ausente'));
    var ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
    var dec = new D();
    var nb = info.bitsAllocated > 8 ? 2 : 1;
    var out = dec.decode(ab, 0, ab.byteLength, nb);
    var comps = dec.numComp || info.samplesPerPixel || 1;
    var data;
    if (nb === 1) data = new Uint8Array(out.buffer || out);
    else data = info.pixelRepresentation === 1 ? new Int16Array(out.buffer || out) : new Uint16Array(out.buffer || out);
    return Promise.resolve({ data: data, components: comps, signed: info.pixelRepresentation === 1 });
  }

  function decodeBaseline(bytes, info) {
    if (typeof createImageBitmap === 'undefined' || typeof document === 'undefined') {
      return Promise.reject(new Error('JPEG baseline precisa do navegador'));
    }
    return createImageBitmap(new Blob([bytes], { type: 'image/jpeg' })).then(function (bmp) {
      var c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      var ctx = c.getContext('2d');
      ctx.drawImage(bmp, 0, 0);
      var px = ctx.getImageData(0, 0, c.width, c.height).data;
      var n = c.width * c.height;
      var mono = (info.samplesPerPixel || 1) === 1;
      var data = new Uint8Array(mono ? n : n * 3);
      for (var i = 0; i < n; i++) {
        if (mono) data[i] = px[4 * i];
        else { data[3 * i] = px[4 * i]; data[3 * i + 1] = px[4 * i + 1]; data[3 * i + 2] = px[4 * i + 2]; }
      }
      return { data: data, components: mono ? 1 : 3, signed: false };
    });
  }

  // DICOM PS3.5 Annex G: 64-byte header, one PackBits segment per byte plane.
  function decodeRLE(bytes, info) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    var nseg = dv.getUint32(0, true);
    var offs = [];
    for (var s = 0; s < nseg; s++) offs.push(dv.getUint32(4 + 4 * s, true));
    var n = info.rows * info.cols;
    var comps = info.samplesPerPixel || 1;
    var bpp = info.bitsAllocated / 8;
    if (nseg !== comps * bpp) throw new Error('RLE: ' + nseg + ' segmentos inesperados');
    var planes = [];
    for (s = 0; s < nseg; s++) {
      var start = offs[s], end = s + 1 < nseg ? offs[s + 1] : bytes.length;
      var plane = new Uint8Array(n), o = 0, p = start;
      while (o < n && p < end) {
        var h = bytes[p++];
        if (h > 127) h -= 256;
        if (h >= 0) { for (var k = 0; k <= h && o < n; k++) plane[o++] = bytes[p++]; }
        else if (h > -128) { var v = bytes[p++]; for (k = 0; k < 1 - h && o < n; k++) plane[o++] = v; }
      }
      planes.push(plane);
    }
    var signed = info.pixelRepresentation === 1;
    var data, i, c;
    if (bpp === 1) {
      data = new Uint8Array(n * comps);
      for (i = 0; i < n; i++) for (c = 0; c < comps; c++) data[i * comps + c] = planes[c][i];
      if (signed) data = new Int8Array(data.buffer);
    } else if (bpp === 2) {
      data = signed ? new Int16Array(n * comps) : new Uint16Array(n * comps);
      for (i = 0; i < n; i++) {
        for (c = 0; c < comps; c++) {
          var u = (planes[2 * c][i] << 8) | planes[2 * c + 1][i];
          data[i * comps + c] = signed && u > 32767 ? u - 65536 : u;
        }
      }
    } else {
      throw new Error('RLE com ' + info.bitsAllocated + ' bits não suportado');
    }
    return { data: data, components: comps, signed: signed };
  }

  function decode(ts, bytes, info) {
    try {
      if (inList(TS.J2K, ts)) return decodeEm('OpenJPEGJS', 'J2KDecoder', bytes);
      if (inList(TS.JLS, ts)) return decodeEm('CharLS', 'JpegLSDecoder', bytes);
      if (inList(TS.JLL, ts)) return decodeLossless(bytes, info);
      if (inList(TS.JPG8, ts)) return decodeBaseline(bytes, info);
      if (inList(TS.RLE, ts)) return Promise.resolve(decodeRLE(bytes, info));
    } catch (e) {
      return Promise.reject(e);
    }
    return Promise.reject(new Error('Compressão não suportada: ' + name(ts) + ' (' + ts + ')'));
  }

  api.supports = supports;
  api.name = name;
  api.decode = decode;
  root.DicomCodecs = api;
})(typeof window !== 'undefined' ? window : globalThis);
