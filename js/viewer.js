/* viewer.js - window.Viewer: visualizador de cortes DICOM (JS puro, ES2019, sem modulos).
 * Contrato: PROJECT_MAP.md. Janelamento proprio a partir de parsed.raw / processed. */
(function () {
  'use strict';

  var TOOLS = { scroll: 1, wl: 1, pan: 1, zoom: 1, distance: 1, angle: 1, roi: 1 };
  var MODES = { original: 1, processed: 1, compare: 1 };
  var MIN_ZOOM = 0.01;
  var MAX_ZOOM = 64;
  var HANDLE_R = 24;
  var SCROLL_PX = 8;
  var WHEEL_STEP = 40;
  var YELLOW = '#ffd400';
  var SEP = ' · ';

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function finite(v) { return typeof v === 'number' && isFinite(v); }
  function numOr(v, d) {
    if (Array.isArray(v)) v = v[0];
    return finite(v) ? v : d;
  }
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  // coordenadas: imagem (pixels, fracionario) <-> css px do wrapper
  function toS(g, x, y) { return { x: g.ox + x * g.kx, y: g.oy + y * g.ky }; }
  function toI(g, sx, sy) { return { x: (sx - g.ox) / g.kx, y: (sy - g.oy) / g.ky }; }

  // janelamento: escreve 8 bits (RGBA) em out.data a partir de raw
  function windowInto(raw, out, n, c, w, invert) {
    var lo = c - w / 2;
    var inv = 1 / w;
    var d = out.data;
    for (var i = 0, k = 0; i < n; i++, k += 4) {
      var t = (raw[i] - lo) * inv;
      var v = t <= 0 ? 0 : (t >= 1 ? 255 : t * 255);
      if (invert) v = 255 - v;
      d[k] = v; d[k + 1] = v; d[k + 2] = v; d[k + 3] = 255;
    }
  }

  function label(ctx, s, x, y, align) {
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = YELLOW;
    ctx.fillText(s, x, y);
  }

  function drawShape(ctx, g, type, pts, text) {
    var s = [], k;
    for (k = 0; k < pts.length; k++) s.push(toS(g, pts[k].x, pts[k].y));
    if (type === 'roi' && s.length >= 2) {
      var cx = (s[0].x + s[1].x) / 2, cy = (s[0].y + s[1].y) / 2;
      var rx = Math.abs(s[1].x - s[0].x) / 2, ry = Math.abs(s[1].y - s[0].y) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(rx, 0.5), Math.max(ry, 0.5), 0, 0, Math.PI * 2);
      ctx.stroke();
      if (text) label(ctx, text, cx, cy - ry - 6, 'center');
      return;
    }
    if (s.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(s[0].x, s[0].y);
    for (k = 1; k < s.length; k++) ctx.lineTo(s[k].x, s[k].y);
    ctx.stroke();
    for (k = 0; k < s.length; k++) {
      ctx.beginPath();
      ctx.arc(s[k].x, s[k].y, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    if (text) {
      var last = s[s.length - 1];
      var at = type === 'angle' ? s[1] : { x: (s[0].x + last.x) / 2, y: (s[0].y + last.y) / 2 };
      label(ctx, text, at.x + 8, at.y - 8, 'left');
    }
  }

  function Viewer(containerEl, opts) {
    if (!containerEl) throw new Error('Viewer: containerEl obrigatorio');
    this.opts = opts || {};
    this.container = containerEl;
    this.series = null;
    this.index = 0;
    this.mode = 'original';
    this.processed = null;
    this.procGeom = null;
    this.center = 0;
    this.width = 1;
    this.sens = 1;
    this.zoom = 1;
    this.zoomFit = true;
    this.panX = 0;
    this.panY = 0;
    this.splitX = 0.5;
    this.tool = 'scroll';
    this.measures = {};
    this.pending = null;
    this.anglePts = [];
    this.hover = null;
    this.drag = null;
    this.pointers = new Map();
    this.cache = { original: null, processed: null };
    this.gen = 0;
    this.pgen = 0;
    this.w = 0;
    this.h = 0;
    this.dpr = 1;
    this.raf = 0;
    this.wheelAcc = 0;
    this.lastTap = null;
    this.destroyed = false;
    this.listeners = [];
    this.ro = null;
    this.onWinResize = null;
    this.build();
  }

  Viewer.prototype.emit = function (name, a, b) {
    var f = this.opts[name];
    if (typeof f === 'function') f(a, b);
  };

  Viewer.prototype.build = function () {
    var self = this;
    var wrap = document.createElement('div');
    wrap.style.cssText = 'position:relative;width:100%;height:100%;background:#000;' +
      'touch-action:none;user-select:none;-webkit-user-select:none;overflow:hidden;outline:none;';
    wrap.tabIndex = 0;
    var canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;display:block;';
    wrap.appendChild(canvas);
    this.container.appendChild(wrap);
    this.wrap = wrap;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');

    var add = function (type, fn, opts) {
      wrap.addEventListener(type, fn, opts);
      self.listeners.push([type, fn, opts]);
    };
    add('pointerdown', function (e) { self.onDown(e); });
    add('pointermove', function (e) { self.onMove(e); });
    add('pointerup', function (e) { self.onUp(e, false); });
    add('pointercancel', function (e) { self.onUp(e, true); });
    add('wheel', function (e) { self.onWheel(e); }, { passive: false });
    add('contextmenu', function (e) { e.preventDefault(); });
    add('dblclick', function () { self.resetView(); });
    add('keydown', function (e) { self.onKey(e); });

    if (typeof ResizeObserver === 'function') {
      this.ro = new ResizeObserver(function () { self.resize(); });
      this.ro.observe(wrap);
    } else {
      this.onWinResize = function () { self.resize(); };
      window.addEventListener('resize', this.onWinResize);
    }
    this.resize();
  };

  Viewer.prototype.resize = function () {
    if (this.destroyed) return;
    var w = this.wrap.clientWidth, h = this.wrap.clientHeight;
    var dpr = window.devicePixelRatio || 1;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    var cw = Math.max(1, Math.round(w * dpr));
    var ch = Math.max(1, Math.round(h * dpr));
    if (this.canvas.width !== cw) this.canvas.width = cw;
    if (this.canvas.height !== ch) this.canvas.height = ch;
    this.render();
  };

  Viewer.prototype.curSlice = function () {
    if (!this.series) return null;
    return this.series.slices[this.index] || null;
  };

  Viewer.prototype.spacing = function (sl) {
    var sp = sl && sl.pixelSpacing;
    if (sp && sp[0] > 0 && sp[1] > 0) return { r: sp[0], c: sp[1], unit: 'mm' };
    return { r: 1, c: 1, unit: 'px' };
  };

  Viewer.prototype.geom = function () {
    var sl = this.curSlice();
    if (!sl) return null;
    var cols = sl.cols, rows = sl.rows;
    var sp = sl.pixelSpacing;
    var asp = (sp && sp[0] > 0 && sp[1] > 0) ? sp[1] / sp[0] : 1;
    var W = this.w, H = this.h;
    var fit = Math.min(W / (cols * asp), H / rows);
    if (!finite(fit) || fit <= 0) fit = 1;
    var z = this.zoomFit ? fit : this.zoom;
    var kx = asp * z, ky = z;
    var dw = cols * kx, dh = rows * ky;
    return {
      cols: cols, rows: rows, asp: asp, zoom: z, kx: kx, ky: ky, dw: dw, dh: dh,
      ox: W / 2 + this.panX - dw / 2, oy: H / 2 + this.panY - dh / 2, W: W, H: H
    };
  };

  // matriz do processado: a do proprio processado se difere do corte original, senao a do corte
  Viewer.prototype.procDims = function (i) {
    var sl = this.series.slices[i], g = this.procGeom;
    if (g && (g.cols !== sl.cols || g.rows !== sl.rows)) {
      return { cols: g.cols, rows: g.rows, scaled: true };
    }
    return { cols: sl.cols, rows: sl.rows, scaled: false };
  };

  // dimensoes da imagem exibida para 'original' ou 'processed'
  Viewer.prototype.dimsFor = function (which, i) {
    if (which === 'processed' && this.hasProc(i)) return this.procDims(i);
    var sl = this.series.slices[i];
    return { cols: sl.cols, rows: sl.rows, scaled: false };
  };

  Viewer.prototype.hasProc = function (i) {
    if (!this.series || !this.processed) return false;
    var sl = this.series.slices[i];
    var p = this.processed[i];
    if (!sl || !p) return false;
    var d = this.procDims(i);
    return p.length >= d.cols * d.rows;
  };

  Viewer.prototype.rawFor = function (which, i) {
    var sl = this.series.slices[i];
    if (which === 'processed' && this.hasProc(i)) return this.processed[i];
    return sl.raw;
  };

  Viewer.prototype.effMode = function () {
    if (this.mode === 'original' || !this.hasProc(this.index)) return 'original';
    return this.mode;
  };

  Viewer.prototype.ensureCache = function (which) {
    var i = this.index, sl = this.series.slices[i];
    var c = this.center, w = this.width;
    var key = (which === 'processed' ? 'p' + this.pgen + '.' : '') + 'g' + this.gen + '|' + i + '|' + c + '|' + w;
    var e = this.cache[which];
    if (e && e.key === key) return e;
    var d = this.dimsFor(which, i);
    var cols = d.cols, rows = d.rows;
    if (!e || e.cols !== cols || e.rows !== rows) {
      var cv = document.createElement('canvas');
      cv.width = cols;
      cv.height = rows;
      var cx = cv.getContext('2d');
      e = { canvas: cv, ctx: cx, img: cx.createImageData(cols, rows), cols: cols, rows: rows, key: '' };
      this.cache[which] = e;
    }
    windowInto(this.rawFor(which, i), e.img, cols * rows, c, w, sl.photometric === 'MONOCHROME1');
    e.ctx.putImageData(e.img, 0, 0);
    e.key = key;
    return e;
  };

  Viewer.prototype.render = function () {
    if (this.destroyed || this.raf) return;
    var self = this;
    this.raf = requestAnimationFrame(function () {
      self.raf = 0;
      self.draw();
    });
  };

  Viewer.prototype.blit = function (which, g) {
    var e = this.ensureCache(which);
    // processado com outra matriz ocupa exatamente a area em tela do original (fator origCols/geom.cols)
    var fx = g.cols / e.cols, fy = g.rows / e.rows;
    this.ctx.drawImage(e.canvas, g.ox, g.oy, e.cols * g.kx * fx, e.rows * g.ky * fy);
  };

  Viewer.prototype.draw = function () {
    if (this.destroyed) return;
    var ctx = this.ctx, dpr = this.dpr || 1, W = this.w, H = this.h;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    var g = this.geom();
    if (!g) return;
    var eff = this.effMode();
    ctx.imageSmoothingEnabled = g.zoom < 2;
    var divX = Math.round(this.splitX * W);
    if (eff === 'compare') {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, divX, H);
      ctx.clip();
      this.blit('original', g);
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.rect(divX, 0, W - divX, H);
      ctx.clip();
      this.blit('processed', g);
      ctx.restore();
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillRect(divX - 1, 0, 2, H);
      ctx.beginPath();
      ctx.arc(divX, H / 2, 12, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 1;
      ctx.stroke();
    } else {
      this.blit(eff === 'processed' ? 'processed' : 'original', g);
    }
    this.drawMeasures(g);
    this.drawOverlays(g, eff, divX);
  };

  Viewer.prototype.drawOverlays = function (g, eff, divX) {
    var ctx = this.ctx, dpr = this.dpr || 1, W = this.w, H = this.h;
    var s = this.series, sl = s.slices[this.index], n = s.slices.length;
    var meta = sl.meta || {};
    var top1 = [meta.modality || s.modality || '', s.description || ''].filter(Boolean).join(SEP);
    var top2 = this.hideInfo ? '' : [meta.patientName, meta.studyDate].filter(Boolean).join(SEP);
    var loc = numOr(sl.sliceLocation, null);
    var thk = numOr(sl.sliceThickness, null);
    var bl = [
      'Corte ' + (this.index + 1) + '/' + n,
      'Loc: ' + (loc === null ? '—' : loc.toFixed(2) + ' mm'),
      'Esp: ' + (thk === null ? '—' : thk.toFixed(2) + ' mm')
    ];
    var od = this.dimsFor('original', this.index);
    var pd = this.dimsFor('processed', this.index);
    var shown = eff === 'processed' ? pd : od;
    var matS = (eff === 'compare' && pd.scaled)
      ? od.cols + '→' + pd.cols
      : shown.cols + 'x' + shown.rows;
    var br = [
      'Matriz: ' + matS,
      'W: ' + Math.round(this.width) + '  L: ' + Math.round(this.center),
      'Zoom: ' + Math.round(g.zoom * 100) + '%'
    ];
    ctx.save();
    ctx.font = '12px system-ui, sans-serif';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fff';
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 3 * dpr;
    ctx.shadowOffsetX = dpr;
    ctx.shadowOffsetY = dpr;
    if (top1) ctx.fillText(top1, 8, 18);
    if (top2) ctx.fillText(top2, 8, 34);
    var k;
    for (k = 0; k < bl.length; k++) ctx.fillText(bl[k], 8, H - 10 - (bl.length - 1 - k) * 15);
    ctx.textAlign = 'right';
    for (k = 0; k < br.length; k++) ctx.fillText(br[k], W - 8, H - 10 - (br.length - 1 - k) * 15);
    if (eff !== 'original') {
      ctx.fillText(eff === 'compare' ? 'Comparação' : 'Processado', W - 8, 18);
    }
    if (eff === 'compare') {
      ctx.textAlign = 'right';
      ctx.fillText('Original', divX - 8, 18);
      ctx.textAlign = 'left';
      ctx.fillText('Processado', divX + 8, 18);
    }
    ctx.restore();
  };

  Viewer.prototype.drawMeasures = function (g) {
    var ctx = this.ctx, dpr = this.dpr || 1;
    var list = this.measures[this.index] || [];
    ctx.save();
    ctx.strokeStyle = YELLOW;
    ctx.fillStyle = YELLOW;
    ctx.lineWidth = 2;
    ctx.font = '12px system-ui, sans-serif';
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 3 * dpr;
    ctx.shadowOffsetX = dpr;
    ctx.shadowOffsetY = dpr;
    var i;
    for (i = 0; i < list.length; i++) drawShape(ctx, g, list[i].type, list[i].points, list[i].text);
    if (this.pending) {
      var pr = this.computeMeasure(this.pending.type, this.pending.pts, this.index);
      drawShape(ctx, g, this.pending.type, this.pending.pts, pr.text);
    }
    if (this.anglePts.length) {
      var pts = this.anglePts.slice();
      if (this.hover && pts.length < 3) pts.push(toI(g, this.hover.x, this.hover.y));
      drawShape(ctx, g, 'angle', pts, '');
    }
    ctx.restore();
  };

  // calcula texto e resultados de uma medida (pts em coordenadas de imagem)
  Viewer.prototype.computeMeasure = function (type, pts, idx) {
    var sl = this.series.slices[idx];
    var sp = this.spacing(sl);
    if (type === 'distance') {
      var dx = (pts[1].x - pts[0].x) * sp.c, dy = (pts[1].y - pts[0].y) * sp.r;
      var len = Math.hypot(dx, dy);
      return { text: len.toFixed(1) + ' ' + sp.unit, result: { length: len, unit: sp.unit } };
    }
    if (type === 'angle') {
      var v1x = (pts[0].x - pts[1].x) * sp.c, v1y = (pts[0].y - pts[1].y) * sp.r;
      var v2x = (pts[2].x - pts[1].x) * sp.c, v2y = (pts[2].y - pts[1].y) * sp.r;
      var l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
      var deg = 0;
      if (l1 > 0 && l2 > 0) deg = Math.acos(clamp((v1x * v2x + v1y * v2y) / (l1 * l2), -1, 1)) * 180 / Math.PI;
      return { text: deg.toFixed(1) + '°', result: { degrees: deg } };
    }
    // roi: elipse inscrita na caixa definida pelos dois pontos
    var x0 = Math.min(pts[0].x, pts[1].x), x1 = Math.max(pts[0].x, pts[1].x);
    var y0 = Math.min(pts[0].y, pts[1].y), y1 = Math.max(pts[0].y, pts[1].y);
    var cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
    var cols = sl.cols, rows = sl.rows;
    var which = (this.mode === 'processed' && this.hasProc(idx)) ? 'processed' : 'original';
    var raw = this.rawFor(which, idx);
    // medida em coordenadas do original; amostra o processado (matriz propria) nas coordenadas escaladas
    var pd = this.dimsFor(which, idx);
    var pc = pd.cols, pr = pd.rows;
    var kx = pc / cols, ky = pr / rows;
    var xa = Math.max(0, Math.floor((cx - rx) * kx)), xb = Math.min(pc - 1, Math.ceil((cx + rx) * kx));
    var ya = Math.max(0, Math.floor((cy - ry) * ky)), yb = Math.min(pr - 1, Math.ceil((cy + ry) * ky));
    var sum = 0, n = 0, x, y, v, ddx, ddy;
    if (rx > 0 && ry > 0) {
      for (y = ya; y <= yb; y++) {
        ddy = ((y + 0.5) / ky - cy) / ry;
        for (x = xa; x <= xb; x++) {
          ddx = ((x + 0.5) / kx - cx) / rx;
          if (ddx * ddx + ddy * ddy <= 1) { sum += raw[y * pc + x]; n++; }
        }
      }
    }
    var mean = n ? sum / n : 0, ss = 0;
    if (n) {
      for (y = ya; y <= yb; y++) {
        ddy = ((y + 0.5) / ky - cy) / ry;
        for (x = xa; x <= xb; x++) {
          ddx = ((x + 0.5) / kx - cx) / rx;
          if (ddx * ddx + ddy * ddy <= 1) { v = raw[y * pc + x] - mean; ss += v * v; }
        }
      }
    }
    var sd = n ? Math.sqrt(ss / n) : 0;
    var nu = Math.PI * rx * ry;
    var area = sp.unit === 'mm' ? nu * sp.c * sp.r : nu;
    var areaUnit = sp.unit === 'mm' ? 'mm²' : 'px²';
    var u = (sl.meta && sl.meta.modality === 'CT') ? ' HU' : '';
    var text = n
      ? 'Média ' + mean.toFixed(1) + u + SEP + 'DP ' + sd.toFixed(1) + u + SEP + 'Área ' + area.toFixed(1) + ' ' + areaUnit
      : 'vazio';
    return { text: text, result: { mean: mean, sd: sd, area: area, areaUnit: areaUnit, n: n } };
  };

  Viewer.prototype.addMeasure = function (type, pts) {
    var i = this.index;
    var r = this.computeMeasure(type, pts, i);
    var m = {
      type: type, slice: i, text: r.text, result: r.result,
      points: pts.map(function (p) { return { x: p.x, y: p.y }; })
    };
    (this.measures[i] = this.measures[i] || []).push(m);
    this.emit('onStatus', type + ': ' + r.text);
    this.emitMeasure();
    this.render();
  };

  Viewer.prototype.hasMeasures = function () {
    var self = this;
    return Object.keys(this.measures).some(function (k) { return self.measures[k].length > 0; });
  };

  Viewer.prototype.emitMeasure = function () {
    var list = [], self = this;
    Object.keys(this.measures).map(Number).sort(function (a, b) { return a - b; }).forEach(function (k) {
      self.measures[k].forEach(function (m) {
        list.push({
          type: m.type, slice: m.slice, text: m.text, result: m.result,
          points: m.points.map(function (p) { return { x: p.x, y: p.y }; })
        });
      });
    });
    this.emit('onMeasure', list);
  };

  Viewer.prototype.localPt = function (e) {
    var r = this.wrap.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  Viewer.prototype.startPinch = function () {
    this.pending = null;
    this.anglePts = [];
    var pts = Array.from(this.pointers.values());
    this.drag = { kind: 'pinch', d: dist(pts[0], pts[1]), c: { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 } };
    this.render();
  };

  Viewer.prototype.pinchMove = function () {
    var pts = Array.from(this.pointers.values());
    var d = dist(pts[0], pts[1]);
    var c = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
    var dr = this.drag;
    if (dr.d > 0 && d > 0) this.zoomAt(c.x, c.y, d / dr.d);
    this.panX += c.x - dr.c.x;
    this.panY += c.y - dr.c.y;
    dr.d = d;
    dr.c = c;
    this.render();
  };

  Viewer.prototype.onDown = function (e) {
    if (this.destroyed || !this.series) return;
    var p = this.localPt(e);
    try { this.wrap.focus({ preventScroll: true }); } catch (err) { /* ignora */ }
    try { this.wrap.setPointerCapture(e.pointerId); } catch (err2) { /* ignora */ }
    this.pointers.set(e.pointerId, p);
    if (this.pointers.size >= 2) {
      if (this.pointers.size === 2) this.startPinch();
      return;
    }
    if (e.pointerType !== 'mouse') {
      var last = this.lastTap, t = e.timeStamp;
      if (last && t - last.t < 300 && dist(last, p) < 30) {
        this.lastTap = null;
        this.resetView();
        return;
      }
      this.lastTap = { t: t, x: p.x, y: p.y };
    }
    if (e.button === 1) { this.drag = { kind: 'pan', x: p.x, y: p.y }; return; }
    if (e.button === 2) { this.drag = { kind: 'wl', x: p.x, y: p.y }; return; }
    if (e.button !== 0) return;
    var g = this.geom();
    if (!g) return;
    if (this.effMode() === 'compare' && dist(p, { x: Math.round(this.splitX * this.w), y: this.h / 2 }) <= HANDLE_R) {
      this.drag = { kind: 'divider' };
      return;
    }
    var ip = toI(g, p.x, p.y);
    switch (this.tool) {
      case 'scroll': this.drag = { kind: 'scroll', y: p.y, acc: 0 }; break;
      case 'wl': this.drag = { kind: 'wl', x: p.x, y: p.y }; break;
      case 'pan': this.drag = { kind: 'pan', x: p.x, y: p.y }; break;
      case 'zoom': this.drag = { kind: 'zoom', x: p.x, y: p.y }; break;
      case 'distance':
      case 'roi':
        this.pending = { type: this.tool, pts: [ip, ip] };
        this.drag = { kind: 'shape', start: p };
        this.render();
        break;
      case 'angle':
        this.anglePts.push(ip);
        if (this.anglePts.length === 3) {
          var pts = this.anglePts.slice();
          this.anglePts = [];
          this.addMeasure('angle', pts);
        }
        this.render();
        break;
      default: break;
    }
  };

  Viewer.prototype.onMove = function (e) {
    if (this.destroyed) return;
    var p = this.localPt(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);
    this.hover = p;
    if (this.pointers.size >= 2) {
      if (this.drag && this.drag.kind === 'pinch') this.pinchMove();
      return;
    }
    var d = this.drag;
    if (!d) {
      if (this.anglePts.length) this.render();
      return;
    }
    if (!this.series) return;
    var g, ip;
    switch (d.kind) {
      case 'scroll':
        d.acc += p.y - d.y;
        d.y = p.y;
        while (d.acc >= SCROLL_PX) { d.acc -= SCROLL_PX; this.setIndex(this.index + 1); }
        while (d.acc <= -SCROLL_PX) { d.acc += SCROLL_PX; this.setIndex(this.index - 1); }
        break;
      case 'wl':
        this.setWindow(this.center + (p.y - d.y) * this.sens, this.width + (p.x - d.x) * this.sens);
        d.x = p.x;
        d.y = p.y;
        break;
      case 'pan':
        this.panX += p.x - d.x;
        this.panY += p.y - d.y;
        d.x = p.x;
        d.y = p.y;
        this.render();
        break;
      case 'zoom':
        this.zoomAt(p.x, p.y, Math.exp(-(p.y - d.y) * 0.01));
        d.x = p.x;
        d.y = p.y;
        break;
      case 'divider':
        this.splitX = clamp(p.x / this.w, 0.02, 0.98);
        this.render();
        break;
      case 'shape':
        g = this.geom();
        if (g && this.pending) {
          ip = toI(g, p.x, p.y);
          this.pending.pts[1] = ip;
          this.render();
        }
        break;
      default: break;
    }
  };

  Viewer.prototype.onUp = function (e, cancel) {
    if (this.destroyed) return;
    var p = this.localPt(e);
    this.pointers.delete(e.pointerId);
    try { this.wrap.releasePointerCapture(e.pointerId); } catch (err) { /* ignora */ }
    var d = this.drag;
    if (this.pointers.size === 0) {
      if (d && d.kind === 'shape' && this.pending) {
        var g = this.geom();
        if (!cancel && g && dist(d.start, p) > 2) {
          this.pending.pts[1] = toI(g, p.x, p.y);
          this.addMeasure(this.pending.type, this.pending.pts);
        }
        this.pending = null;
      }
      this.drag = null;
    } else if (d && d.kind === 'pinch') {
      this.drag = { kind: 'ignore' };
    }
    this.render();
  };

  Viewer.prototype.zoomAt = function (px, py, f) {
    var g = this.geom();
    if (!g || !(f > 0)) return;
    var z = clamp(g.zoom * f, MIN_ZOOM, MAX_ZOOM);
    var ix = (px - g.ox) / g.kx, iy = (py - g.oy) / g.ky;
    var kx = g.asp * z, ky = z;
    this.zoom = z;
    this.zoomFit = false;
    this.panX = px - ix * kx - this.w / 2 + g.cols * kx / 2;
    this.panY = py - iy * ky - this.h / 2 + g.rows * ky / 2;
    this.render();
  };

  Viewer.prototype.onWheel = function (e) {
    if (this.destroyed || !this.series) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      var p = this.localPt(e);
      this.zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.0015));
      return;
    }
    var dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 16;
    else if (e.deltaMode === 2) dy *= (this.h || 300);
    var step = 0;
    if (Math.abs(dy) >= WHEEL_STEP) {
      step = dy > 0 ? 1 : -1;
    } else {
      this.wheelAcc += dy;
      if (Math.abs(this.wheelAcc) >= WHEEL_STEP) {
        step = this.wheelAcc > 0 ? 1 : -1;
        this.wheelAcc = 0;
      }
    }
    if (step) this.setIndex(this.index + step);
  };

  Viewer.prototype.onKey = function (e) {
    if (this.destroyed || !this.series) return;
    var n = this.series.slices.length;
    var handled = true;
    switch (e.key) {
      case 'ArrowUp':
      case 'PageUp': this.setIndex(this.index - 1); break;
      case 'ArrowDown':
      case 'PageDown': this.setIndex(this.index + 1); break;
      case 'Home': this.setIndex(0); break;
      case 'End': this.setIndex(n - 1); break;
      case '+':
      case '=': this.zoomAt(this.w / 2, this.h / 2, 1.25); break;
      case '-':
      case '_': this.zoomAt(this.w / 2, this.h / 2, 0.8); break;
      case 'r':
      case 'R': this.resetView(); break;
      default: handled = false;
    }
    if (handled) e.preventDefault();
  };

  // ----- API publica -----

  Viewer.prototype.setSeries = function (series) {
    var hadMeasures = this.hasMeasures();
    this.series = (series && series.slices && series.slices.length) ? series : null;
    this.processed = null;
    this.procGeom = null;
    this.gen++;
    this.pgen++;
    this.measures = {};
    this.pending = null;
    this.anglePts = [];
    this.drag = null;
    this.pointers.clear();
    this.hover = null;
    this.cache = { original: null, processed: null };
    this.zoom = 1;
    this.zoomFit = true;
    this.panX = 0;
    this.panY = 0;
    if (!this.series) {
      this.index = 0;
      this.render();
      if (hadMeasures) this.emitMeasure();
      return;
    }
    var sl = this.series.slices, n = sl.length, f = sl[0];
    this.index = Math.floor(n / 2);
    var c = numOr(f.windowCenter, NaN), w = numOr(f.windowWidth, NaN);
    var mn = numOr(f.min, NaN), mx = numOr(f.max, NaN);
    var hasRange = finite(mn) && finite(mx) && mx > mn;
    if (!(finite(c) && finite(w) && w > 0)) {
      if (hasRange) { c = (mn + mx) / 2; w = mx - mn; }
      else { c = 0.5; w = 1; }
    }
    this.center = c;
    this.width = w;
    var range = hasRange ? mx - mn : w;
    this.sens = range > 0 ? range / 400 : 0.25;
    this.render();
    if (hadMeasures) this.emitMeasure();
    this.emit('onSliceChange', this.index, n);
    this.emit('onWindowChange', c, w);
  };

  // arr: Float32Array[] por corte; geom opcional {rows, cols, pixelSpacing} se o processado tem outra matriz
  Viewer.prototype.setProcessed = function (arr, geom) {
    this.processed = (arr && arr.length) ? arr : null;
    var valid = !!(geom && geom.rows > 0 && geom.cols > 0 && isFinite(geom.rows) && isFinite(geom.cols));
    this.procGeom = (this.processed && valid)
      ? { rows: Math.round(geom.rows), cols: Math.round(geom.cols), pixelSpacing: geom.pixelSpacing || null }
      : null;
    this.pgen++;
    this.cache.processed = null;
    this.render();
  };

  Viewer.prototype.setHideInfo = function (on) {
    this.hideInfo = !!on;
    this.render();
  };

  Viewer.prototype.setMode = function (m) {
    if (!MODES[m]) return;
    this.mode = m;
    this.render();
    this.emit('onStatus', 'Modo: ' + m);
  };

  Viewer.prototype.setIndex = function (i) {
    if (!this.series) return;
    var n = this.series.slices.length;
    var ni = clamp(Math.round(numOr(i, this.index)), 0, n - 1);
    if (ni === this.index) return;
    this.index = ni;
    this.render();
    this.emit('onSliceChange', ni, n);
  };

  Viewer.prototype.getIndex = function () { return this.index; };

  Viewer.prototype.setWindow = function (c, w) {
    var nc = numOr(c, this.center);
    var nw = Math.max(1e-6, numOr(w, this.width));
    if (nc === this.center && nw === this.width) return;
    this.center = nc;
    this.width = nw;
    this.render();
    this.emit('onWindowChange', nc, nw);
  };

  Viewer.prototype.getWindow = function () { return { center: this.center, width: this.width }; };

  Viewer.prototype.setTool = function (t) {
    if (!TOOLS[t]) return;
    this.tool = t;
    this.pending = null;
    this.anglePts = [];
    this.drag = null;
    this.render();
    this.emit('onStatus', 'Ferramenta: ' + t);
  };

  Viewer.prototype.clearMeasurements = function () {
    this.measures = {};
    this.pending = null;
    this.anglePts = [];
    this.render();
    this.emitMeasure();
  };

  Viewer.prototype.setZoom = function (z) {
    if (z === 'fit') {
      this.zoomFit = true;
    } else {
      var n = Number(z);
      if (!finite(n) || n <= 0) return;
      this.zoom = clamp(n, MIN_ZOOM, MAX_ZOOM);
      this.zoomFit = false;
    }
    this.render();
  };

  Viewer.prototype.resetView = function () {
    this.zoomFit = true;
    this.panX = 0;
    this.panY = 0;
    this.render();
  };

  // img {data Float32Array 0..1 janelado, width, height} do corte atual
  Viewer.prototype.getDisplayedImage = function (which) {
    if (!this.series) return null;
    var i = this.index, sl = this.series.slices[i];
    var wh = which || 'current';
    if (wh === 'current') wh = (this.mode === 'processed' && this.hasProc(i)) ? 'processed' : 'original';
    if (wh === 'processed' && !this.hasProc(i)) wh = 'original';
    var raw = this.rawFor(wh, i);
    var d = this.dimsFor(wh, i);
    var n = d.cols * d.rows;
    var out = new Float32Array(n);
    var lo = this.center - this.width / 2, inv = 1 / this.width;
    var inv1 = sl.photometric === 'MONOCHROME1';
    for (var k = 0; k < n; k++) {
      var t = (raw[k] - lo) * inv;
      t = t < 0 ? 0 : (t > 1 ? 1 : t);
      out[k] = inv1 ? 1 - t : t;
    }
    return { data: out, width: d.cols, height: d.rows };
  };

  Viewer.prototype.destroy = function () {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (var i = 0; i < this.listeners.length; i++) {
      var l = this.listeners[i];
      this.wrap.removeEventListener(l[0], l[1], l[2]);
    }
    this.listeners = [];
    if (this.ro) this.ro.disconnect();
    if (this.onWinResize) window.removeEventListener('resize', this.onWinResize);
    if (this.wrap.parentNode) this.wrap.parentNode.removeChild(this.wrap);
    this.series = null;
    this.processed = null;
    this.measures = {};
    this.cache = { original: null, processed: null };
    this.pointers.clear();
    this.drag = null;
  };

  window.Viewer = Viewer;
})();
