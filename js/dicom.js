/*
 * Dicom: DICOM reader, writer and series helpers.
 * Plain browser JavaScript (no modules, no dependencies).
 * Also loadable in Node: set global.window = {} before require().
 *
 * Image contract: img = { data: Float32Array, width, height }, grayscale 0..1, row-major.
 */
(function () {
  'use strict';
  var root = typeof window !== 'undefined' ? window : globalThis;

  var TS_IMPLICIT_LE = '1.2.840.10008.1.2';
  var TS_EXPLICIT_LE = '1.2.840.10008.1.2.1';
  var MR_SOP_CLASS = '1.2.840.10008.5.1.4.1.1.4';
  var UNDEF = 0xFFFFFFFF;
  var TAG_TS = 0x00020010;
  var TAG_PIXEL = 0x7FE00010;

  // Tag keys are 8 hex digits: group then element, e.g. '00280010' = (0028,0010).
  var K = {
    MEDIA_SOP: '00020003',
    SOP_CLASS: '00080016', SOP: '00080018', STUDY_DATE: '00080020', MODALITY: '00080060',
    MANUF: '00080070', INSTITUTION: '00080080', STUDY_DESC: '00081030', SERIES_DESC: '0008103E',
    PATIENT_NAME: '00100010', PATIENT_ID: '00100020', SLICE_THK: '00180050', PROTOCOL: '00181030',
    STUDY_UID: '0020000D', SERIES_UID: '0020000E', SERIES_NUM: '00200011', INST_NUM: '00200013',
    IPP: '00200032', IOP: '00200037', SLICE_LOC: '00201041',
    SAMPLES: '00280002', PHOTO: '00280004', FRAMES: '00280008', ROWS: '00280010', COLS: '00280011',
    PIXSP: '00280030', BITS_ALLOC: '00280100', BITS_STORED: '00280101', PIX_REPR: '00280103',
    WC: '00281050', WW: '00281051', RI: '00281052', RS: '00281053', TS: '00020010',
    FIELD: '00180087'
  };

  // VRs that use 2 reserved bytes + 4-byte length in explicit VR headers.
  var LONG_VR = {
    OB: 1, OW: 1, OF: 1, SQ: 1, UT: 1, UN: 1, UC: 1, UR: 1,
    OD: 1, OL: 1, OV: 1, SV: 1, UV: 1
  };

  var STRING_VR = {
    AE: 1, AS: 1, CS: 1, DA: 1, DS: 1, DT: 1, IS: 1, LO: 1, LT: 1, PN: 1, SH: 1,
    ST: 1, TM: 1, UC: 1, UI: 1, UR: 1, UT: 1
  };
  var NUM_SIZE = { US: 2, SS: 2, UL: 4, SL: 4, FL: 4, FD: 8 };

  // Built-in dictionary: key|name (Portuguese)|VR. Used for names and for implicit VR.
  var DICT_ROWS = [
    '00020000|Comprimento do grupo de meta-informação|UL',
    '00020001|Versão da meta-informação|OB',
    '00020002|Classe SOP de mídia|UI',
    '00020003|UID da instância SOP de mídia|UI',
    '00020010|Sintaxe de transferência|UI',
    '00020012|UID de implementação|UI',
    '00020013|Versão de implementação|SH',
    '00080005|Conjunto de caracteres|CS',
    '00080008|Tipo de imagem|CS',
    '00080012|Data da instância|DA',
    '00080013|Hora da instância|TM',
    '00080016|Classe SOP|UI',
    '00080018|UID da instância SOP|UI',
    '00080020|Data do estudo|DA',
    '00080021|Data da série|DA',
    '00080022|Data de aquisição|DA',
    '00080023|Data do conteúdo|DA',
    '00080030|Hora do estudo|TM',
    '00080031|Hora da série|TM',
    '00080033|Hora do conteúdo|TM',
    '00080050|Número de acesso|SH',
    '00080060|Modalidade|CS',
    '00080070|Fabricante|LO',
    '00080080|Instituição|LO',
    '00080090|Médico referente|PN',
    '00081010|Nome da estação|SH',
    '00081030|Descrição do estudo|LO',
    '00081040|Departamento|LO',
    '00081050|Médico executante|PN',
    '00081070|Operador|PN',
    '00081090|Modelo do equipamento|LO',
    '00081140|Sequência de imagens referenciadas|SQ',
    '0008103E|Descrição da série|LO',
    '00100010|Nome do paciente|PN',
    '00100020|ID do paciente|LO',
    '00100030|Data de nascimento|DA',
    '00100040|Sexo do paciente|CS',
    '00101010|Idade do paciente|AS',
    '00101020|Altura do paciente|DS',
    '00101030|Peso do paciente|DS',
    '00180010|Agente de contraste|LO',
    '00180015|Região do corpo examinada|CS',
    '00180020|Sequência de varredura|CS',
    '00180021|Variantes da sequência|CS',
    '00180022|Opções de varredura|CS',
    '00180023|Tipo de aquisição MR|CS',
    '00180024|Nome da sequência|SH',
    '00180050|Espessura do corte|DS',
    '00180060|Tensão de pico (kVp)|DS',
    '00180080|Tempo de repetição (TR)|DS',
    '00180081|Tempo de eco (TE)|DS',
    '00180082|Tempo de inversão|DS',
    '00180083|Número de médias (NEX)|DS',
    '00180084|Frequência de imagem|DS',
    '00180085|Núcleo de imagem|SH',
    '00180086|Número do eco|IS',
    '00180087|Intensidade do campo magnético|DS',
    '00180088|Espaçamento entre cortes|DS',
    '00180090|Diâmetro de coleta de dados|DS',
    '00180091|Comprimento do trem de eco|IS',
    '00180093|Largura de banda por pixel|DS',
    '00181020|Versão do software|LO',
    '00181030|Nome do protocolo|LO',
    '00181100|Diâmetro de reconstrução|DS',
    '00181110|Distância fonte-detector|DS',
    '00181111|Distância fonte-paciente|DS',
    '00181120|Inclinação do gantry|DS',
    '00181130|Altura da mesa|DS',
    '00181140|Direção de rotação|CS',
    '00181150|Tempo de exposição|IS',
    '00181151|Corrente do tubo (mA)|IS',
    '00181160|Tipo de filtro|SH',
    '00181210|Kernel de reconstrução|SH',
    '00181310|Matriz de aquisição|US',
    '00181312|Direção de codificação de fase|CS',
    '00181314|Ângulo de flip|DS',
    '00185100|Posição do paciente|CS',
    '0020000D|UID do estudo|UI',
    '0020000E|UID da série|UI',
    '00200010|ID do estudo|SH',
    '00200011|Número da série|IS',
    '00200012|Número da aquisição|IS',
    '00200013|Número da instância|IS',
    '00200020|Orientação do paciente|CS',
    '00200032|Posição da imagem (paciente)|DS',
    '00200037|Orientação da imagem (paciente)|DS',
    '00200052|UID do referencial espacial|UI',
    '00200060|Lateralidade|CS',
    '00201002|Imagens na aquisição|IS',
    '00201041|Localização do corte|DS',
    '00280002|Amostras por pixel|US',
    '00280004|Interpretação fotométrica|CS',
    '00280008|Número de frames|IS',
    '00280010|Linhas|US',
    '00280011|Colunas|US',
    '00280030|Espaçamento entre pixels|DS',
    '00280100|Bits alocados|US',
    '00280101|Bits armazenados|US',
    '00280102|Bit mais significativo|US',
    '00280103|Representação do pixel|US',
    '00281050|Centro da janela|DS',
    '00281051|Largura da janela|DS',
    '00281052|Intercepto de reescala|DS',
    '00281053|Inclinação de reescala|DS',
    '00281054|Unidade da reescala|LO',
    '7FE00010|Dados de pixel|OW'
  ];
  var DICT = {};
  DICT_ROWS.forEach(function (row) {
    var p = row.split('|');
    DICT[p[0]] = { name: p[1], vr: p[2] };
  });

  var UTF8 = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;

  function hex8(t) {
    return '0x' + ('00000000' + (t >>> 0).toString(16)).slice(-8);
  }

  function tagKey(tag) {
    return ('00000000' + (tag >>> 0).toString(16).toUpperCase()).slice(-8);
  }

  function hexTag(key) {
    return '(' + key.slice(0, 4) + ',' + key.slice(4) + ')';
  }

  function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }

  function clip(s) {
    return s.length > 200 ? s.slice(0, 200) : s;
  }

  function toDataView(input) {
    if (ArrayBuffer.isView(input)) {
      return new DataView(input.buffer, input.byteOffset, input.byteLength);
    }
    if (input && typeof input.byteLength === 'number') {
      return new DataView(input);
    }
    throw new TypeError('Expected an ArrayBuffer or typed array');
  }

  // Parsing works on a private ArrayBuffer so that offsets are relative to it.
  function ownBuffer(input) {
    if (ArrayBuffer.isView(input)) {
      return input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
    }
    return input;
  }

  function isDicomDV(dv) {
    if (dv.byteLength < 132) return false;
    return dv.getUint8(128) === 0x44 && dv.getUint8(129) === 0x49 &&
      dv.getUint8(130) === 0x43 && dv.getUint8(131) === 0x4D;
  }

  // Reads a tag header. Explicit VR: 8 or 12 bytes; implicit VR: always 8 bytes.
  // Items and delimiters (group FFFE) never carry a VR.
  function readHeader(dv, pos, explicit) {
    var group = dv.getUint16(pos, true);
    var elem = dv.getUint16(pos + 2, true);
    var h = { group: group, elem: elem, tag: group * 65536 + elem, vr: null, len: 0, vo: 0 };
    if (group === 0xFFFE || !explicit) {
      h.len = dv.getUint32(pos + 4, true);
      h.vo = pos + 8;
      return h;
    }
    var vr = String.fromCharCode(dv.getUint8(pos + 4), dv.getUint8(pos + 5));
    if (!/^[A-Z]{2}$/.test(vr)) {
      throw new Error('Invalid VR "' + vr + '" at offset ' + pos + ' (tag ' + hex8(h.tag) + ')');
    }
    h.vr = vr;
    if (LONG_VR[vr]) {
      h.len = dv.getUint32(pos + 8, true);
      h.vo = pos + 12;
    } else {
      h.len = dv.getUint16(pos + 6, true);
      h.vo = pos + 8;
    }
    return h;
  }

  function latin1(u8) {
    var s = '';
    for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return s;
  }

  function readText(dv, vo, len) {
    if (!len) return '';
    var u8 = new Uint8Array(dv.buffer, dv.byteOffset + vo, len);
    var s = UTF8 ? UTF8.decode(u8) : latin1(u8);
    return s.replace(/\0/g, '').trim();
  }

  function readNums(dv, vo, len, vr) {
    var size = NUM_SIZE[vr];
    var n = Math.floor(len / size);
    var out = new Array(n);
    for (var i = 0; i < n; i++) {
      var p = vo + i * size;
      switch (vr) {
        case 'US': out[i] = dv.getUint16(p, true); break;
        case 'SS': out[i] = dv.getInt16(p, true); break;
        case 'UL': out[i] = dv.getUint32(p, true); break;
        case 'SL': out[i] = dv.getInt32(p, true); break;
        case 'FL': out[i] = dv.getFloat32(p, true); break;
        default: out[i] = dv.getFloat64(p, true);
      }
    }
    return out;
  }

  function looksText(dv, vo, len) {
    if (len > 256) return false;
    for (var i = 0; i < len; i++) {
      var c = dv.getUint8(vo + i);
      if (c === 0 || c === 9 || c === 10 || c === 13) continue;
      if (c < 0x20 || (c > 0x7E && c < 0xA0)) return false;
    }
    return true;
  }

  // Returns { preview (<=200 chars), text (strings), nums (numeric VRs) }.
  function decodeValue(dv, h, vr) {
    var vo = h.vo;
    var len = h.len;
    var bin = { preview: '‹binário ' + len + ' bytes›' };
    if (vr === 'SQ') return { preview: '‹sequência›' };
    if (vr === 'AT') {
      var tags = [];
      for (var a = 0; a + 4 <= len && tags.length < 20; a += 4) {
        tags.push(hexTag(tagKey(dv.getUint16(vo + a, true) * 65536 + dv.getUint16(vo + a + 2, true))));
      }
      return { preview: clip(tags.join('\\')) };
    }
    if (NUM_SIZE[vr]) {
      var nums = readNums(dv, vo, len, vr);
      return { nums: nums, preview: clip(nums.slice(0, 32).join('\\')) };
    }
    if (STRING_VR[vr] || (!vr && looksText(dv, vo, len))) {
      var text = readText(dv, vo, len);
      return { text: text, preview: clip(text) };
    }
    return bin;
  }

  // Name and VR of a tag. Explicit files carry the VR; implicit files need the dictionary.
  function describeTag(h, explicit) {
    var key = tagKey(h.tag);
    var info = DICT[key];
    var vr = explicit ? (h.vr || '') : (info ? info.vr : '');
    var name;
    if (info) name = info.name;
    else if (h.group & 1) name = 'Privado';
    else if (h.elem === 0) name = 'Comprimento do grupo';
    else name = 'Desconhecido';
    return { key: key, vr: vr, name: name };
  }

  function newState(ts) {
    return { ts: ts, elements: [], vals: {}, offsets: {}, pixOff: -1, pixLen: 0, done: false, top: [] };
  }

  function addElement(st, h, d, depth, dec) {
    var len = h.len === UNDEF ? -1 : h.len;
    st.elements.push({
      tag: hexTag(d.key), name: d.name, vr: d.vr, length: len,
      value: dec.preview, offset: h.vo, depth: depth
    });
    if (depth === 0) {
      if (!st.offsets[d.key]) st.offsets[d.key] = { offset: h.vo, length: len };
      st.vals[d.key] = { vr: d.vr, text: dec.text, nums: dec.nums };
    }
  }

  // Walks data elements from pos. end >= 0: stop at that byte. end < 0 (undefined length
  // item): stop after the item delimiter (FFFE,E00D) and return the offset after it.
  function walkElements(dv, pos, end, explicit, depth, st) {
    for (;;) {
      if (st.done) return pos;
      if (end < 0) {
        if (pos + 8 > dv.byteLength) throw new Error('Unexpected end of data inside undefined-length item');
      } else if (pos >= end || pos + 8 > dv.byteLength) {
        return pos;
      }
      var h = readHeader(dv, pos, explicit);
      if (h.group === 0xFFFE) {
        if (h.elem === 0xE00D && end < 0) return h.vo;
        pos = h.vo; // stray item or delimiter: step over its header only
        continue;
      }
      if (h.len !== UNDEF && h.vo + h.len > dv.byteLength) {
        throw new Error('Element ' + hexTag(tagKey(h.tag)) + ' runs past the end of the file');
      }
      var d = describeTag(h, explicit);
      // Byte span of top-level elements, used by writeDerived to copy them back unchanged.
      var rec = depth === 0 ? { group: h.group, element: h.elem, start: pos, end: pos, valueOffset: h.vo, vr: d.vr } : null;
      if (rec) st.top.push(rec);

      if (h.tag === TAG_PIXEL) {
        if (h.len === UNDEF) {
          // Encapsulated (compressed) pixel data: items until the sequence delimiter.
          var frags = [], ip = h.vo;
          while (ip + 8 <= dv.byteLength) {
            var ig = dv.getUint16(ip, true), ie = dv.getUint16(ip + 2, true), il = dv.getUint32(ip + 4, true);
            if (ig !== 0xFFFE) throw new Error('Dados de pixel encapsulados inválidos');
            if (ie === 0xE0DD) { ip += 8; break; }
            if (il === UNDEF || ip + 8 + il > dv.byteLength) throw new Error('Fragmento de pixel inválido');
            frags.push({ off: ip + 8, len: il });
            ip += 8 + il;
          }
          addElement(st, h, d, depth, { preview: '‹pixels comprimidos, ' + Math.max(0, frags.length - 1) + ' fragmento(s)›' });
          if (rec) rec.end = ip;
          if (depth === 0) {
            st.pixOff = h.vo;
            st.pixLen = ip - h.vo;
            st.frags = frags;
            st.done = true;
          }
          pos = ip;
          continue;
        }
        addElement(st, h, d, depth, { preview: '‹binário ' + h.len + ' bytes›' });
        pos = h.vo + h.len;
        if (rec) rec.end = pos;
        if (depth === 0) {
          st.pixOff = h.vo;
          st.pixLen = h.len;
          st.done = true;
        }
        continue;
      }

      var isSeq = d.vr === 'SQ' || (h.len === UNDEF && (!explicit || d.vr === 'UN' || d.vr === ''));
      if (h.len === UNDEF && !isSeq) throw new Error('DICOM comprimido não suportado: ' + st.ts);

      if (isSeq) {
        addElement(st, h, d, depth, { preview: '‹sequência›' });
        var undef = h.len === UNDEF;
        var seqEnd = undef ? -1 : h.vo + h.len;
        var childExplicit = explicit && d.vr !== 'UN';
        var after = walkItems(dv, h.vo, seqEnd, childExplicit, depth + 1, st);
        pos = undef ? after : seqEnd;
        if (rec) rec.end = pos;
        continue;
      }

      addElement(st, h, d, depth, decodeValue(dv, h, d.vr));
      pos = h.vo + h.len;
      if (rec) rec.end = pos;
    }
  }

  // Walks the items of a sequence. end < 0 means it ends at the sequence delimiter.
  function walkItems(dv, pos, end, explicit, depth, st) {
    for (;;) {
      if (end < 0) {
        if (pos + 8 > dv.byteLength) throw new Error('Unexpected end of data inside undefined-length sequence');
      } else if (pos >= end) {
        return pos;
      }
      var h = readHeader(dv, pos, explicit);
      if (h.group === 0xFFFE && h.elem === 0xE0DD) return h.vo;
      if (h.group === 0xFFFE && h.elem === 0xE000) {
        if (h.len === UNDEF) {
          pos = walkElements(dv, h.vo, -1, explicit, depth, st);
        } else {
          walkElements(dv, h.vo, h.vo + h.len, explicit, depth, st);
          pos = h.vo + h.len;
        }
      } else {
        pos = h.len === UNDEF ? h.vo : h.vo + h.len; // malformed: skip the header
      }
    }
  }

  function textVal(st, k) {
    var v = st.vals[k];
    return v && v.text ? v.text : null;
  }

  function listVal(st, k) {
    var t = textVal(st, k);
    if (t == null) return null;
    return t.split('\\').map(function (x) { return parseFloat(x); });
  }

  function firstNum(st, k) {
    var l = listVal(st, k);
    return l && isFinite(l[0]) ? l[0] : null;
  }

  function usVal(st, k) {
    var v = st.vals[k];
    return v && v.nums && v.nums.length ? v.nums[0] : null;
  }

  function intVal(st, k) {
    var t = textVal(st, k);
    if (t == null) return null;
    var n = parseInt(t, 10);
    return isNaN(n) ? null : n;
  }

  function parse(input, fileName) {
    toDataView(input); // type check
    var buf = ownBuffer(input);
    var dv = new DataView(buf);
    if (!isDicomDV(dv)) {
      throw new Error('Not a DICOM file (missing DICM preamble)');
    }

    var st = newState(TS_EXPLICIT_LE);
    var pos = 132;

    // Group 0002 (file meta) is always Explicit VR Little Endian.
    while (pos + 8 <= dv.byteLength && dv.getUint16(pos, true) === 0x0002) {
      var mh = readHeader(dv, pos, true);
      if (mh.len === UNDEF) throw new Error('Undefined length in file meta information');
      if (mh.vo + mh.len > dv.byteLength) throw new Error('File meta element runs past the end of the file');
      var md = describeTag(mh, true);
      addElement(st, mh, md, 0, decodeValue(dv, mh, md.vr));
      st.top.push({ group: mh.group, element: mh.elem, start: pos, end: mh.vo + mh.len, valueOffset: mh.vo, vr: md.vr });
      pos = mh.vo + mh.len;
    }

    var ts = textVal(st, K.TS) || TS_EXPLICIT_LE;
    var compressed = ts !== TS_EXPLICIT_LE && ts !== TS_IMPLICIT_LE;
    if (compressed) {
      var C = root.DicomCodecs;
      if (!C || !C.supports(ts)) {
        throw new Error('Compressão não suportada: ' + (C ? C.name(ts) : ts) + ' (' + ts + ')');
      }
    }
    st.ts = ts;
    var dsStart = pos;
    walkElements(dv, pos, dv.byteLength, ts !== TS_IMPLICIT_LE, 0, st);

    if (st.pixOff < 0) throw new Error('DICOM has no PixelData (7FE0,0010)');

    var rows = usVal(st, K.ROWS) || 0;
    var cols = usVal(st, K.COLS) || 0;
    if (!(rows > 0 && cols > 0)) throw new Error('DICOM has invalid Rows/Columns');
    var samples = usVal(st, K.SAMPLES) || 1;
    if (samples !== 1 && samples !== 3) {
      throw new Error('SamplesPerPixel não suportado: ' + samples);
    }
    var bits = usVal(st, K.BITS_ALLOC) || 16;
    if (bits !== 8 && bits !== 16) throw new Error('Unsupported BitsAllocated: ' + bits);
    var bitsStored = usVal(st, K.BITS_STORED) || bits;
    var bpp = bits / 8;
    var n = rows * cols;
    if (!compressed && st.pixLen < n * bpp * samples) throw new Error('PixelData too short for ' + rows + 'x' + cols);

    var slope = firstNum(st, K.RS) || 1;
    var intercept = firstNum(st, K.RI);
    if (intercept == null) intercept = 0;
    var pixRepr = usVal(st, K.PIX_REPR) || 0;
    var signed = pixRepr === 1;

    var wc = firstNum(st, K.WC);
    var ww = firstNum(st, K.WW);
    var raw = null, min = 0, max = 0, compInfo = null;
    if (compressed) {
      compInfo = { ts: ts, frame: firstFrame(buf, st.frags || [], intVal(st, K.FRAMES) || 1, ts) };
    } else {
      var stored;
      var cnt = n * samples;
      if (bits === 16) {
        var al = new Uint8Array(buf, st.pixOff, cnt * 2).slice();
        stored = signed ? new Int16Array(al.buffer) : new Uint16Array(al.buffer);
      } else {
        var b8 = new Uint8Array(buf, st.pixOff, cnt).slice();
        stored = signed ? new Int8Array(b8.buffer) : b8;
      }
      var planar = samples === 3 && (usVal(st, '00280006') || 0) === 1;
      var px = toPixels(stored, n, samples, planar, slope, intercept);
      raw = px.raw; min = px.min; max = px.max;
      if (wc == null || ww == null || !(ww > 0)) { var w0 = autoWindow(raw); wc = w0.c; ww = w0.w; }
    }

    var pixSpacingList = listVal(st, K.PIXSP);
    var iopList = listVal(st, K.IOP);
    var ippList = listVal(st, K.IPP);
    var frames = intVal(st, K.FRAMES);

    // MagneticFieldStrength is in tesla; some GE files store gauss (e.g. 15000 = 1.5 T).
    var mfs = firstNum(st, K.FIELD);
    if (mfs != null && mfs > 100) mfs = mfs / 10000;
    if (mfs != null && !(mfs > 0)) mfs = null;

    return {
      magneticFieldStrength: mfs,
      fieldClass: fieldClass(mfs),
      fileName: fileName || '',
      buffer: buf,
      rows: rows,
      cols: cols,
      bitsAllocated: bits,
      bitsStored: bitsStored,
      pixelRepresentation: pixRepr,
      rescaleSlope: slope,
      rescaleIntercept: intercept,
      windowCenter: wc,
      windowWidth: ww,
      photometric: textVal(st, K.PHOTO) || 'MONOCHROME2',
      transferSyntax: ts,
      numberOfFrames: frames && frames > 0 ? frames : 1,
      raw: raw,
      min: min,
      max: max,
      samplesPerPixel: samples,
      compressed: compInfo,
      wasCompressed: compressed,
      _windowFromTags: wc != null && ww != null && ww > 0,
      pixelSpacing: pixSpacingList && pixSpacingList.length >= 2 && isFinite(pixSpacingList[0]) && isFinite(pixSpacingList[1])
        ? [pixSpacingList[0], pixSpacingList[1]] : null,
      sliceThickness: firstNum(st, K.SLICE_THK),
      instanceNumber: intVal(st, K.INST_NUM),
      sliceLocation: firstNum(st, K.SLICE_LOC),
      imagePosition: ippList && ippList.length >= 3 && ippList.slice(0, 3).every(isFinite)
        ? ippList.slice(0, 3) : null,
      imageOrientation: iopList && iopList.length >= 6 && iopList.slice(0, 6).every(isFinite)
        ? iopList.slice(0, 6) : null,
      studyInstanceUID: textVal(st, K.STUDY_UID),
      seriesInstanceUID: textVal(st, K.SERIES_UID),
      sopInstanceUID: textVal(st, K.SOP),
      meta: {
        patientName: textVal(st, K.PATIENT_NAME),
        patientId: textVal(st, K.PATIENT_ID),
        modality: textVal(st, K.MODALITY),
        seriesDescription: textVal(st, K.SERIES_DESC),
        studyDescription: textVal(st, K.STUDY_DESC),
        studyDate: textVal(st, K.STUDY_DATE),
        manufacturer: textVal(st, K.MANUF),
        institutionName: textVal(st, K.INSTITUTION),
        seriesNumber: intVal(st, K.SERIES_NUM),
        protocolName: textVal(st, K.PROTOCOL)
      },
      elements: st.elements,
      pixelOffset: st.pixOff,
      pixelLength: st.pixLen,
      _offsets: st.offsets,
      _top: st.top,
      _dsStart: dsStart
    };
  }

  // Stored values -> modality values (luminance for colour), plus min/max.
  function toPixels(stored, n, samples, planar, slope, intercept) {
    var raw = new Float32Array(n), i, v;
    if (samples === 3) {
      for (i = 0; i < n; i++) {
        var r = planar ? stored[i] : stored[3 * i];
        var g = planar ? stored[n + i] : stored[3 * i + 1];
        var b = planar ? stored[2 * n + i] : stored[3 * i + 2];
        raw[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      }
    } else {
      for (i = 0; i < n; i++) raw[i] = stored[i] * slope + intercept;
    }
    var min = Infinity, max = -Infinity;
    for (i = 0; i < n; i++) { v = raw[i]; if (v < min) min = v; if (v > max) max = v; }
    return { raw: raw, min: min, max: max };
  }

  function autoWindow(raw) {
    var n = raw.length;
    var sorted = Float32Array.from(raw).sort();
    var lo = sorted[Math.floor(0.005 * (n - 1))];
    var hi = sorted[Math.floor(0.995 * (n - 1))];
    var w = hi - lo;
    return { c: (lo + hi) / 2, w: w > 0 ? w : 1 };
  }

  // Bytes of frame 1 from the encapsulated fragments (item 0 is the Basic Offset Table).
  function firstFrame(buf, frags, frames, ts) {
    if (frags.length < 2) throw new Error('Pixels comprimidos sem fragmentos');
    var u8 = new Uint8Array(buf);
    var bot = frags[0], list = frags.slice(1);
    if (frames > 1) {
      if (bot.len >= 8) {
        var dv = new DataView(buf, bot.off, bot.len);
        var second = dv.getUint32(4, true), acc = 0, take = [];
        for (var i = 0; i < list.length && acc < second; i++) { take.push(list[i]); acc += list[i].len + 8; }
        list = take;
      } else {
        list = [list[0]]; // one fragment per frame (usual for JPEG 2000 / RLE)
      }
    }
    if (ts === '1.2.840.10008.1.2.5') list = [list[0]];
    var total = list.reduce(function (t, f) { return t + f.len; }, 0);
    var out = new Uint8Array(total), o = 0;
    list.forEach(function (f) { out.set(u8.subarray(f.off, f.off + f.len), o); o += f.len; });
    return out;
  }

  // Decodes compressed pixel data in place (raw/min/max/window). Resolves to parsed.
  function decodePixels(parsed) {
    if (!parsed || !parsed.compressed) return Promise.resolve(parsed);
    var C = root.DicomCodecs;
    var info = { rows: parsed.rows, cols: parsed.cols, bitsAllocated: parsed.bitsAllocated,
      pixelRepresentation: parsed.pixelRepresentation, samplesPerPixel: parsed.samplesPerPixel };
    return C.decode(parsed.compressed.ts, parsed.compressed.frame, info).then(function (d) {
      var n = parsed.rows * parsed.cols;
      if (d.data.length < n * d.components) throw new Error('Imagem descomprimida menor que ' + parsed.cols + 'x' + parsed.rows);
      var px = toPixels(d.data, n, d.components, false, parsed.rescaleSlope || 1, parsed.rescaleIntercept || 0);
      parsed.raw = px.raw; parsed.min = px.min; parsed.max = px.max;
      if (d.components === 3) parsed.samplesPerPixel = 3;
      if (!parsed._windowFromTags) { var w = autoWindow(px.raw); parsed.windowCenter = w.c; parsed.windowWidth = w.w; }
      parsed.compressed = null;
      return parsed;
    });
  }

  // Field class for the PACS routing: '0.2T' | '1.5T' | '3T', or null when unknown.
  function fieldClass(t) {
    if (typeof t !== 'number' || !isFinite(t) || t <= 0) return null;
    if (t < 0.75) return '0.2T';
    if (t < 2.25) return '1.5T';
    return '3T';
  }

  function isDicom(buf) {
    try {
      return isDicomDV(toDataView(buf));
    } catch (e) {
      return false;
    }
  }

  // Linear window: v = clamp((raw - (c - w/2)) / w, 0, 1).
  // MONOCHROME1 images are inverted for display.
  function toImage(parsed, opts) {
    opts = opts || {};
    var c = opts.center != null ? opts.center : parsed.windowCenter;
    var w = opts.width != null ? opts.width : parsed.windowWidth;
    if (!(w > 0)) w = 1;
    var lo = c - w / 2;
    var n = parsed.rows * parsed.cols;
    var out = new Float32Array(n);
    var raw = parsed.raw;
    var invert = parsed.photometric === 'MONOCHROME1';
    for (var i = 0; i < n; i++) {
      var v = clamp01((raw[i] - lo) / w);
      out[i] = invert ? 1 - v : v;
    }
    return { data: out, width: parsed.cols, height: parsed.rows };
  }

  function rangeOf(parsed) {
    var r = parsed.max - parsed.min;
    return r > 0 ? r : 1;
  }

  // raw (modality units) -> 0..1 using the image's min/max. raw defaults to parsed.raw.
  function rawToUnit(parsed, raw) {
    var src = raw || parsed.raw;
    var n = parsed.rows * parsed.cols;
    var out = new Float32Array(n);
    var lo = parsed.min;
    var range = rangeOf(parsed);
    for (var i = 0; i < n; i++) out[i] = (src[i] - lo) / range;
    return { data: out, width: parsed.cols, height: parsed.rows };
  }

  // Inverse of rawToUnit: 0..1 image -> modality units.
  function unitToRaw(parsed, img) {
    var n = img.data.length;
    var out = new Float32Array(n);
    var lo = parsed.min;
    var range = rangeOf(parsed);
    for (var i = 0; i < n; i++) out[i] = img.data[i] * range + lo;
    return out;
  }

  // Random UID of exactly len characters, starting with '2.25.'.
  function newUID(len) {
    len = len > 0 ? Math.max(6, Math.floor(len)) : 64;
    var s = '2.25.';
    var digits = len - s.length;
    for (var i = 0; i < digits; i++) {
      var d = i === 0 ? 1 + Math.floor(Math.random() * 9) : Math.floor(Math.random() * 10);
      s += String(d);
    }
    return s;
  }

  function asciiBytes(s) {
    var b = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xFF;
    return b;
  }

  function encodeText(s) {
    return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s) : asciiBytes(s);
  }

  // Overwrites the value at entry (from parsed._offsets) in place: pads with padByte, truncates.
  function writeField(out, entry, bytes, padByte) {
    if (!entry || entry.length <= 0) return;
    var dst = new Uint8Array(out, entry.offset, entry.length);
    dst.fill(padByte);
    dst.set(bytes.subarray(0, Math.min(bytes.length, entry.length)));
  }

  // Writes a copy of the file: pixels from raw (modality units) and the new UIDs/description.
  function write(parsed, raw, opts) {
    opts = opts || {};
    if (parsed.wasCompressed || parsed.samplesPerPixel === 3) {
      return writeDerived(parsed, raw, opts);
    }
    var out = parsed.buffer.slice(0);
    var dv = new DataView(out);
    var n = parsed.rows * parsed.cols;
    var bitsAlloc = parsed.bitsAllocated;
    var bitsStored = parsed.bitsStored || bitsAlloc;
    var signed = parsed.pixelRepresentation === 1;
    var slope = parsed.rescaleSlope || 1;
    var intercept = parsed.rescaleIntercept || 0;
    var lo = signed ? -Math.pow(2, bitsStored - 1) : 0;
    var hi = signed ? Math.pow(2, bitsStored - 1) - 1 : Math.pow(2, bitsStored) - 1;

    var src = raw || parsed.raw;
    var count = Math.min(n, src.length);
    var base = parsed.pixelOffset;
    for (var i = 0; i < count; i++) {
      var s = Math.round((src[i] - intercept) / slope);
      if (!isFinite(s)) s = 0;
      if (s < lo) s = lo;
      else if (s > hi) s = hi;
      if (bitsAlloc === 16) {
        if (signed) dv.setInt16(base + 2 * i, s, true);
        else dv.setUint16(base + 2 * i, s, true);
      } else {
        if (signed) dv.setInt8(base + i, s);
        else dv.setUint8(base + i, s);
      }
    }

    var offs = parsed._offsets || {};
    var serEntry = offs[K.SERIES_UID];
    var sopEntry = offs[K.SOP];
    var mediaEntry = offs[K.MEDIA_SOP];

    var seriesUID = opts.seriesInstanceUID || newUID(serEntry ? serEntry.length : 64);
    writeField(out, serEntry, asciiBytes(seriesUID), 0);

    var sopUID = opts.sopInstanceUID;
    if (!sopUID) {
      var len = sopEntry ? sopEntry.length : 64;
      if (mediaEntry) len = sopEntry ? Math.min(sopEntry.length, mediaEntry.length) : mediaEntry.length;
      sopUID = newUID(len);
    }
    writeField(out, sopEntry, asciiBytes(sopUID), 0);
    writeField(out, mediaEntry, asciiBytes(sopUID), 0);

    if (opts.seriesDescription != null) {
      var de = offs[K.SERIES_DESC];
      var db = encodeText(String(opts.seriesDescription).slice(0, 64));
      var need = db.length + (db.length & 1);
      if (de && need > de.length) {
        // Grow the element: splice a longer value and fix its length field.
        var implicit = parsed.transferSyntax === '1.2.840.10008.1.2';
        var val = new Uint8Array(need); val.fill(0x20); val.set(db);
        var src8 = new Uint8Array(out);
        var res = new Uint8Array(out.byteLength + need - de.length);
        res.set(src8.subarray(0, de.offset), 0);
        res.set(val, de.offset);
        res.set(src8.subarray(de.offset + de.length), de.offset + need);
        var rdv = new DataView(res.buffer);
        if (implicit) rdv.setUint32(de.offset - 4, need, true);
        else rdv.setUint16(de.offset - 2, need, true);
        return res.buffer;
      }
      writeField(out, de, db, 0x20);
    }
    return out;
  }

  // Stored pixel bytes (little endian, even length) for the first n values of src.
  function storedPixels(parsed, src, n) {
    var bitsAlloc = parsed.bitsAllocated;
    var bitsStored = parsed.bitsStored || bitsAlloc;
    var signed = parsed.pixelRepresentation === 1;
    var slope = parsed.rescaleSlope || 1;
    var intercept = parsed.rescaleIntercept || 0;
    var lo = signed ? -Math.pow(2, bitsStored - 1) : 0;
    var hi = signed ? Math.pow(2, bitsStored - 1) - 1 : Math.pow(2, bitsStored) - 1;
    var bpp = bitsAlloc / 8;
    var len = n * bpp;
    var out = new Uint8Array(len + (len & 1));
    var dv = new DataView(out.buffer);
    for (var i = 0; i < n; i++) {
      var s = Math.round((src[i] - intercept) / slope);
      if (!isFinite(s)) s = 0;
      if (s < lo) s = lo;
      else if (s > hi) s = hi;
      if (bpp === 2) {
        if (signed) dv.setInt16(2 * i, s, true);
        else dv.setUint16(2 * i, s, true);
      } else {
        if (signed) dv.setInt8(i, s);
        else dv.setUint8(i, s);
      }
    }
    return out;
  }

  // One element in the file's transfer syntax (explicit: short or long header; implicit: 8 bytes).
  function makeElem(tag, vr, value, explicit) {
    if (explicit) return el(tag, vr, value);
    var out = new Uint8Array(8 + value.length);
    var dv = new DataView(out.buffer);
    dv.setUint16(0, tag >>> 16, true);
    dv.setUint16(2, tag & 0xFFFF, true);
    dv.setUint32(4, value.length, true);
    out.set(value, 8);
    return out;
  }

  function padBytes(bytes, padByte) {
    if (bytes.length % 2 === 0) return bytes;
    var r = new Uint8Array(bytes.length + 1);
    r.set(bytes);
    r[bytes.length] = padByte;
    return r;
  }

  // DS text: up to 6 significant digits.
  function fmtDS(x) {
    return String(parseFloat(Number(x).toPrecision(6)));
  }

  // Writes a new Part 10 file with raw (modality units) as the first frame at rows x cols.
  // Top-level elements are copied byte for byte, except the ones listed below:
  // Rows/Columns/PixelSpacing/SeriesInstanceUID/SOPInstanceUID/SeriesDescription/PixelData
  // (and NumberOfFrames when >1), replaced only where they already exist; group-length
  // elements of groups >= 0008 are dropped; meta (0002,0000) and (0002,0003) are recomputed.
  function writeDerived(parsed, raw, opts) {
    opts = opts || {};
    if (!parsed._top) throw new Error('writeDerived: parsed object has no element map (parse the file again)');
    var rows = opts.rows > 0 ? Math.floor(opts.rows) : parsed.rows;
    var cols = opts.cols > 0 ? Math.floor(opts.cols) : parsed.cols;
    var n = rows * cols;
    if (!raw || raw.length < n) {
      throw new Error('writeDerived: raw has ' + (raw ? raw.length : 0) + ' values, expected ' + n);
    }

    var conv = parsed.wasCompressed || parsed.samplesPerPixel === 3;
    var explicit = parsed.transferSyntax === TS_EXPLICIT_LE || !!parsed.wasCompressed;
    var bpp = parsed.bitsAllocated / 8;
    var seriesUID = opts.seriesInstanceUID || newUID(64);
    var sopUID = opts.sopInstanceUID || newUID(64);
    var pixVal = padBytes(storedPixels(parsed, raw, n), 0);
    var src8 = new Uint8Array(parsed.buffer);

    // Meta group (always Explicit VR LE), then dataset.
    var metaParts = [];
    parsed._top.forEach(function (rec) {
      if (rec.group !== 2) return;
      if (rec.element === 0x0000) return; // recomputed below
      if (rec.element === 0x0003) metaParts.push(el(0x00020003, 'UI', uiBytes(sopUID)));
      else if (rec.element === 0x0010 && parsed.wasCompressed) metaParts.push(el(0x00020010, 'UI', uiBytes(TS_EXPLICIT_LE)));
      else metaParts.push(src8.subarray(rec.start, rec.end));
    });
    var metaBody = concatBytes(metaParts);
    var parts = [src8.slice(0, 132), el(0x00020000, 'UL', ul(metaBody.length)), metaBody];

    var cursor = parsed._dsStart;
    parsed._top.forEach(function (rec) {
      if (rec.group === 2) return;
      if (rec.start > cursor) parts.push(src8.subarray(cursor, rec.start));
      cursor = rec.end;
      if (rec.element === 0x0000 && rec.group >= 8) return; // group length: dropped
      if (conv && rec.group === 0x0028 && rec.element === 0x0006) return; // PlanarConfiguration: mono now

      var t = rec.group * 65536 + rec.element;
      var k = tagKey(t);
      var val = null, vr = null;
      if (k === K.ROWS) { val = us(rows); vr = 'US'; }
      else if (k === K.COLS) { val = us(cols); vr = 'US'; }
      else if (k === K.PIXSP && opts.pixelSpacing) {
        val = padBytes(asciiBytes(fmtDS(opts.pixelSpacing[0]) + '\\' + fmtDS(opts.pixelSpacing[1])), 0x20);
        vr = 'DS';
      } else if (k === K.SERIES_UID) { val = uiBytes(seriesUID); vr = 'UI'; }
      else if (k === K.SOP) { val = uiBytes(sopUID); vr = 'UI'; }
      else if (k === K.SERIES_DESC && opts.seriesDescription != null) {
        val = padBytes(encodeText(String(opts.seriesDescription).slice(0, 64)), 0x20);
        vr = 'LO';
      } else if (k === K.FRAMES && parsed.numberOfFrames > 1) { val = padBytes(asciiBytes('1'), 0x20); vr = 'IS'; }
      else if (t === TAG_PIXEL) { val = pixVal; vr = bpp === 2 ? 'OW' : 'OB'; }
      else if (conv && k === K.SAMPLES) { val = us(1); vr = 'US'; }
      else if (conv && k === K.PHOTO && parsed.samplesPerPixel === 3) { val = padBytes(asciiBytes('MONOCHROME2'), 0x20); vr = 'CS'; }

      if (val) parts.push(makeElem(t, vr, val, explicit));
      else parts.push(src8.subarray(rec.start, rec.end));
    });
    if (cursor < src8.length) parts.push(src8.subarray(cursor)); // anything after PixelData

    return concatBytes(parts).buffer;
  }

  // Direction cosine normal = row x col.
  function sortSlices(list) {
    var geo = list.every(function (p) { return p.imageOrientation && p.imagePosition; });
    if (geo) {
      var keyed = list.map(function (p) {
        var o = p.imageOrientation;
        var r = o.slice(0, 3), c = o.slice(3, 6);
        var nrm = [r[1] * c[2] - r[2] * c[1], r[2] * c[0] - r[0] * c[2], r[0] * c[1] - r[1] * c[0]];
        var pos = p.imagePosition;
        return { p: p, k: pos[0] * nrm[0] + pos[1] * nrm[1] + pos[2] * nrm[2] };
      });
      keyed.sort(function (a, b) { return a.k - b.k; });
      return keyed.map(function (x) { return x.p; });
    }
    if (list.every(function (p) { return p.instanceNumber != null; })) {
      return list.slice().sort(function (a, b) { return a.instanceNumber - b.instanceNumber; });
    }
    return list.slice().sort(function (a, b) {
      return (a.fileName || '').localeCompare(b.fileName || '', 'en', { numeric: true });
    });
  }

  function groupSeries(parsedList) {
    var map = Object.create(null);
    var order = [];
    parsedList.forEach(function (p) {
      var uid = p.seriesInstanceUID || 'sem-uid';
      if (!map[uid]) {
        map[uid] = [];
        order.push(uid);
      }
      map[uid].push(p);
    });
    return order.map(function (uid) {
      var slices = sortSlices(map[uid]);
      var first = slices[0];
      var number = first.meta.seriesNumber;
      return {
        uid: uid,
        description: first.meta.seriesDescription || 'Série ' + (number != null ? number : ''),
        modality: first.meta.modality || '',
        number: number,
        slices: slices
      };
    });
  }

  // ---- Sample series (synthetic sagittal spine phantom) ----

  function mulberry32(a) {
    return function () {
      a |= 0;
      a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function gauss(rnd) {
    var u = 0;
    while (u === 0) u = rnd();
    var v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  function superellipseInside(dx, dy) {
    var a = dx * dx, b = dy * dy;
    return a * a + b * b <= 1;
  }

  // t in -0.5..0.5 across the series. Returns Uint16Array size x size.
  function phantomSlice(size, t, rnd) {
    var N = 7;
    var shift = 0.03 * t;
    var scale = 1 - 0.3 * (2 * t) * (2 * t); // edge slices show smaller vertebrae
    var uc = 0.38 + shift;
    var canalC = 0.53 + shift;
    var bodyHW = 0.105 * scale;
    var bodyHH = 0.045 * scale;
    var discHH = 0.014 * scale;
    var sigma = 45;
    var centers = [];
    var k;
    for (k = 0; k < N; k++) centers.push(0.13 + k * 0.74 / (N - 1));
    var out = new Uint16Array(size * size);

    for (var r = 0; r < size; r++) {
      var v = (r + 0.5) / size;
      for (var c = 0; c < size; c++) {
        var u = (c + 0.5) / size;
        var val = 40; // background

        var eu = (u - 0.5) / 0.44, ev = (v - 0.5) / 0.47;
        if (eu * eu + ev * ev <= 1) val = 400; // soft tissue

        if (Math.abs(u - canalC) <= 0.045 && v >= 0.10 && v <= 0.90) val = 1500; // CSF
        if (Math.abs(u - canalC) <= 0.016 && v >= 0.14 && v <= 0.86) val = 600; // medulla / cauda

        for (k = 0; k < N; k++) {
          if (Math.abs(u - (0.66 + shift)) <= 0.05 && Math.abs(v - centers[k]) <= 0.018) val = 650; // posterior elements
        }
        for (k = 0; k < N - 1; k++) {
          var vm = (centers[k] + centers[k + 1]) / 2;
          if (superellipseInside((u - uc) / (bodyHW * 0.96), (v - vm) / discHH)) val = 350; // discs
        }
        for (k = 0; k < N; k++) {
          if (superellipseInside((u - uc) / bodyHW, (v - centers[k]) / bodyHH)) val = 700; // vertebral bodies
        }

        // Rician noise: magnitude of the signal plus two Gaussian components.
        var n1 = gauss(rnd) * sigma;
        var n2 = gauss(rnd) * sigma;
        var mag = Math.sqrt((val + n1) * (val + n1) + n2 * n2);
        out[r * size + c] = Math.max(0, Math.min(4095, Math.round(mag)));
      }
    }
    return out;
  }

  function asciiPad(s, pad) {
    var b = asciiBytes(s);
    if (b.length % 2 === 0) return b;
    var r = new Uint8Array(b.length + 1);
    r.set(b);
    r[b.length] = pad;
    return r;
  }

  function cs(s) { return asciiPad(s, 0x20); }
  function uiBytes(s) { return asciiPad(s, 0); }

  function us(v) {
    var b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, v, true);
    return b;
  }

  function ul(v) {
    var b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    return b;
  }

  // One Explicit VR Little Endian element (value length must be even).
  function el(tag, vr, value) {
    var longForm = LONG_VR[vr] === 1;
    var hdr = longForm ? 12 : 8;
    var out = new Uint8Array(hdr + value.length);
    var dv = new DataView(out.buffer);
    dv.setUint16(0, tag >>> 16, true);
    dv.setUint16(2, tag & 0xFFFF, true);
    out[4] = vr.charCodeAt(0);
    out[5] = vr.charCodeAt(1);
    if (longForm) dv.setUint32(8, value.length, true);
    else dv.setUint16(6, value.length, true);
    out.set(value, hdr);
    return out;
  }

  function concatBytes(parts) {
    var total = 0;
    parts.forEach(function (p) { total += p.length; });
    var out = new Uint8Array(total);
    var pos = 0;
    parts.forEach(function (p) { out.set(p, pos); pos += p.length; });
    return out;
  }

  // n slices of a size x size MR sagittal phantom, as Part 10 files.
  function makeSampleSeries(n, size) {
    n = n > 0 ? Math.floor(n) : 24;
    size = size > 0 ? Math.floor(size) : 192;
    var rnd = mulberry32(20240611);
    var studyUID = newUID(64);
    var seriesUID = newUID(64);
    var out = [];

    for (var s = 0; s < n; s++) {
      var t = n > 1 ? s / (n - 1) - 0.5 : 0;
      var px = phantomSlice(size, t, rnd);
      var pixBytes = new Uint8Array(px.length * 2);
      var pdv = new DataView(pixBytes.buffer);
      for (var i = 0; i < px.length; i++) pdv.setUint16(2 * i, px[i], true);

      var x = -3 * s; // slices 3 mm apart along x (normal of 0\1\0\0\0\-1)
      var sopUID = newUID(62);

      var ds = [
        el(0x00080016, 'UI', uiBytes(MR_SOP_CLASS)),
        el(0x00080018, 'UI', uiBytes(sopUID)),
        el(0x00080060, 'CS', cs('MR')),
        el(0x00081030, 'LO', cs('EXEMPLO DE COLUNA')),
        el(0x0008103E, 'LO', cs('SAG T2 EXEMPLO')),
        el(0x00100010, 'PN', cs('EXEMPLO^FANTOMA')),
        el(0x00100020, 'LO', cs('DEMO')),
        el(0x00180050, 'DS', cs('3')),
        el(0x00180087, 'DS', cs('1.5')),
        el(0x0020000D, 'UI', uiBytes(studyUID)),
        el(0x0020000E, 'UI', uiBytes(seriesUID)),
        el(0x00200011, 'IS', cs('5')),
        el(0x00200013, 'IS', cs(String(s + 1))),
        el(0x00200032, 'DS', cs(x + '\\0\\0')),
        el(0x00200037, 'DS', cs('0\\1\\0\\0\\0\\-1')),
        el(0x00201041, 'DS', cs(String(x))),
        el(0x00280002, 'US', us(1)),
        el(0x00280004, 'CS', cs('MONOCHROME2')),
        el(0x00280010, 'US', us(size)),
        el(0x00280011, 'US', us(size)),
        el(0x00280030, 'DS', cs('1.2\\1.2')),
        el(0x00280100, 'US', us(16)),
        el(0x00280101, 'US', us(12)),
        el(0x00280102, 'US', us(11)),
        el(0x00280103, 'US', us(0)),
        el(0x00281050, 'DS', cs('800')),
        el(0x00281051, 'DS', cs('2000')),
        el(0x00281052, 'DS', cs('0')),
        el(0x00281053, 'DS', cs('1')),
        el(0x7FE00010, 'OW', pixBytes)
      ];

      var meta = [
        el(0x00020001, 'OB', new Uint8Array([0, 1])),
        el(0x00020002, 'UI', uiBytes(MR_SOP_CLASS)),
        el(0x00020003, 'UI', uiBytes(sopUID)),
        el(0x00020010, 'UI', uiBytes(TS_EXPLICIT_LE))
      ];
      var metaLen = 0;
      meta.forEach(function (b) { metaLen += b.length; });

      var preamble = new Uint8Array(132);
      preamble.set(asciiBytes('DICM'), 128);
      var file = concatBytes([preamble, el(0x00020000, 'UL', ul(metaLen))].concat(meta, ds));
      out.push(file.buffer);
    }
    return out;
  }

  function fromImageElement(imageOrCanvas) {
    needDOM();
    var w = imageOrCanvas.naturalWidth || imageOrCanvas.width;
    var h = imageOrCanvas.naturalHeight || imageOrCanvas.height;
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d');
    ctx.drawImage(imageOrCanvas, 0, 0, w, h);
    var px = ctx.getImageData(0, 0, w, h).data;
    var out = new Float32Array(w * h);
    for (var i = 0; i < w * h; i++) {
      var k = i * 4;
      out[i] = (0.299 * px[k] + 0.587 * px[k + 1] + 0.114 * px[k + 2]) / 255;
    }
    return { data: out, width: w, height: h };
  }

  function needDOM() {
    if (typeof document === 'undefined') {
      throw new Error('This function requires a browser environment');
    }
  }

  function loadFile(file) {
    return new Promise(function (resolve, reject) {
      try {
        needDOM();
      } catch (e) {
        reject(e);
        return;
      }
      var reader = new FileReader();
      reader.onerror = function () {
        reject(reader.error || new Error('Could not read file'));
      };
      reader.onload = function () {
        var buf = reader.result;
        if (isDicom(buf)) {
          try {
            var parsed = parse(buf, file.name);
            decodePixels(parsed).then(function () {
              resolve({ img: toImage(parsed), dicom: parsed, name: file.name });
            }, reject);
          } catch (e) {
            reject(e);
          }
          return;
        }
        var url = URL.createObjectURL(file);
        var im = new Image();
        im.onload = function () {
          try {
            resolve({ img: fromImageElement(im), dicom: null, name: file.name });
          } catch (e) {
            reject(e);
          } finally {
            URL.revokeObjectURL(url);
          }
        };
        im.onerror = function () {
          URL.revokeObjectURL(url);
          reject(new Error('Could not decode image: ' + file.name));
        };
        im.src = url;
      };
      reader.readAsArrayBuffer(file);
    });
  }

  function toCanvas(img, canvas) {
    needDOM();
    var w = img.width;
    var h = img.height;
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d');
    var id = ctx.createImageData(w, h);
    var px = id.data;
    for (var i = 0; i < w * h; i++) {
      var g = Math.round(clamp01(img.data[i]) * 255);
      var k = i * 4;
      px[k] = g;
      px[k + 1] = g;
      px[k + 2] = g;
      px[k + 3] = 255;
    }
    ctx.putImageData(id, 0, 0);
    return canvas;
  }

  function toPNGBlob(img) {
    return new Promise(function (resolve, reject) {
      try {
        needDOM();
        var canvas = document.createElement('canvas');
        toCanvas(img, canvas);
        canvas.toBlob(function (blob) {
          if (blob) resolve(blob);
          else reject(new Error('canvas.toBlob returned null'));
        }, 'image/png');
      } catch (e) {
        reject(e);
      }
    });
  }

  var Dicom = {
    isDicom: isDicom,
    decodePixels: decodePixels,
    parse: parse,
    toImage: toImage,
    rawToUnit: rawToUnit,
    unitToRaw: unitToRaw,
    write: write,
    writeDerived: writeDerived,
    fieldClass: fieldClass,
    newUID: newUID,
    groupSeries: groupSeries,
    makeSampleSeries: makeSampleSeries,
    fromImageElement: fromImageElement,
    loadFile: loadFile,
    toCanvas: toCanvas,
    toPNGBlob: toPNGBlob
  };

  if (typeof window !== 'undefined') {
    window.Dicom = Dicom;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Dicom;
  }
})();
