/*
 * SPARC project page -- interactive widgets (plain JS, no build step).
 *   1. Results explorer with before/after slider and per-scene metrics
 *   2. Pixel probe (depth per method + in-browser re-simulated histogram vs. compressed representation)
 *   3. Rate-distortion plot from the paper's tables
 *   4. Compression playground (runs in a Web Worker)
 *   5. Paper tables rendered from static/data/paper_tables.json (parsed from the LaTeX sources)
 */
/* global SPARC, MathJax */
(function () {
  'use strict';

  var DATA = './static/data/';
  var COLORS = { STC: '#257de0', DFT: '#f47230', CSPH1D: '#00b894' };       // categorical slots 1-3
  var METHOD_NAMES = { STC: 'SPARC (STC + sparseSPADnet)', DFT: 'DFT + sparseSPADnet', CSPH1D: 'CSPH1D' };
  var DEPTH_RANGE = { eventscape: [1, 5], real: [2.9, 4.2] };
  var DEPTH_TICKS = { eventscape: [1, 2, 3, 4, 5], real: [3.0, 3.2, 3.4, 3.6, 3.8, 4.0, 4.2] };
  var ERR_MAX = 0.5;

  var st = {
    scenes: null, tables: null, W: null,
    ds: 'eventscape', scene: 0, rho: '0.25', flux: '(10,4)',
    left: 'sparc_depth', right: 'gt_depth', split: 0.5,
    probe: null, histFull: false, resample: 0,
    cache: {}, imgs: {}, sceneStats: {}
  };

  // ------------------------------------------------------------------------------------------ utils
  function $(s, r) { return (r || document).querySelector(s); }
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'text') e.textContent = attrs[k];
      else if (k === 'html') e.innerHTML = attrs[k];
      else if (k === 'class') e.className = attrs[k];
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), attrs[k]);
      else e.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  var SVGNS = 'http://www.w3.org/2000/svg';
  function sv(tag, attrs, parent) {
    var e = document.createElementNS(SVGNS, tag);
    Object.keys(attrs || {}).forEach(function (k) { if (k === 'text') e.textContent = attrs[k]; else e.setAttribute(k, attrs[k]); });
    if (parent) parent.appendChild(e);
    return e;
  }
  function typeset(node) {
    if (window.MathJax && MathJax.typesetPromise) MathJax.typesetPromise([node]).catch(function () {});
  }
  function fmt(v, d) { return (v === null || v === undefined || v !== v) ? '\u2013' : Number(v).toFixed(d === undefined ? 3 : d); }
  function fluxObj(label) { return st.scenes.flux.filter(function (f) { return f.label === label; })[0]; }
  function rhoCode(r) { return st.scenes.rhos.filter(function (x) { return String(x.rho) === String(r); })[0].code; }
  function rkey(r) { r = Number(r); return Number.isInteger(r) ? r.toFixed(1) : String(r); }   // JSON keys: '0.125' ... '1.0'
  function ratioScalars(rho) { return 1024 / (8 * rho); }
  function ratioBits(rho) { return 8192 / (92 * rho); }
  function segmented(container, items, value, onPick) {
    container.innerHTML = '';
    items.forEach(function (it) {
      var b = el('button', { type: 'button', class: 'seg' + (String(it.v) === String(value) ? ' is-on' : '') + (it.disabled ? ' is-disabled' : ''),
        'data-v': it.v, 'aria-pressed': String(String(it.v) === String(value)), html: it.html });
      if (it.title) b.title = it.title;
      if (it.disabled) b.disabled = true;
      b.addEventListener('click', function () { onPick(it.v); });
      container.appendChild(b);
    });
    typeset(container);
  }
  function loadImage(src) {
    return new Promise(function (res, rej) { var im = new Image(); im.onload = function () { res(im); }; im.onerror = rej; im.src = src; });
  }
  function getBundle(file) {
    if (!st.cache[file]) st.cache[file] = SPARC.loadBundle(DATA + file);
    return st.cache[file];
  }
  // scene data: main bundle plus (EventScape) the classical-baseline bundle, merged into one array map
  function getScene(s) {
    var key = 'scene:' + s.file;
    if (!st.cache[key]) st.cache[key] = Promise.all([getBundle(s.file), s.classical_file ? getBundle(s.classical_file) : null]).then(function (r) {
      var A = {}, k;
      for (k in r[0].arrays) A[k] = r[0].arrays[k];
      if (r[1]) for (k in r[1].arrays) A['cl_' + k] = r[1].arrays[k];
      return { arrays: A, meta: r[0].meta };
    });
    return st.cache[key];
  }

  // ---------------------------------------------------------------------------------- colorbars
  function colorbar(cmap, vmin, vmax, ticks, label) {
    var wrap = el('div', { class: 'cbar' });
    var cv = el('canvas', { width: 256, height: 1, class: 'cbar-ramp', 'aria-hidden': 'true' });
    var ctx = cv.getContext('2d'), img = ctx.createImageData(256, 1), ramp = new Float32Array(256);
    for (var i = 0; i < 256; i++) ramp[i] = vmin + (vmax - vmin) * i / 255;
    SPARC.colorize(ramp, 256, cmap, vmin, vmax, img);
    ctx.putImageData(img, 0, 0);
    var tk = el('div', { class: 'cbar-ticks' });
    ticks.forEach(function (t) {
      tk.appendChild(el('span', { style: 'left:' + (100 * (t - vmin) / (vmax - vmin)) + '%', text: String(t) }));
    });
    wrap.appendChild(el('div', { class: 'cbar-label', text: label }));
    wrap.appendChild(cv); wrap.appendChild(tk);
    return wrap;
  }
  function cbarFor(type) {
    var r = DEPTH_RANGE[st.ds];
    if (type === 'depth') return colorbar('viridis', r[0], r[1], DEPTH_TICKS[st.ds], 'Depth (m)');
    if (type === 'err') return colorbar('magma', 0, ERR_MAX, [0, 0.1, 0.2, 0.3, 0.4, 0.5], 'Absolute depth error (m)');
    if (type === 'refl') return colorbar('gray', 0, 1, [0, 0.25, 0.5, 0.75, 1], 'Reflectivity (normalized)');
    if (type === 'mask') {
      var w = el('div', { class: 'cbar cbar-legend' });
      w.appendChild(el('span', { class: 'sw sw-on' })); w.appendChild(document.createTextNode(' sampled pixel  '));
      w.appendChild(el('span', { class: 'sw sw-off' })); w.appendChild(document.createTextNode(' not measured'));
      return w;
    }
    return null;
  }

  // =========================================================================== 1. EXPLORER
  function layerDefs() {
    if (st.ds === 'eventscape') return [
      { k: 'sparc_depth', name: 'SPARC depth', type: 'depth' },
      { k: 'gt_depth', name: 'Ground-truth depth', type: 'depth' },
      { k: 'sparc_err', name: '|SPARC \u2212 GT| depth error', type: 'err' },
      { k: 'tfc_depth', name: 'Classical: TFC (K = 8) + NCC + WMI', type: 'depth' },
      { k: 'frh_depth', name: 'Classical: full histogram + MF + WMI', type: 'depth' },
      { k: 'tfc_err', name: '|TFC \u2212 GT| depth error', type: 'err' },
      { k: 'sparc_refl', name: 'SPARC reflectivity', type: 'refl' },
      { k: 'gt_refl', name: 'Ground-truth reflectivity (RGB guide)', type: 'refl' },
      { k: 'mask', name: 'Sampling mask, SPARC run (texture-aware)', type: 'mask' },
      { k: 'cl_mask', name: 'Sampling mask, classical run (texture-aware)', type: 'mask' }
    ];
    return [
      { k: 'sparc_depth', name: 'SPARC depth', type: 'depth' },
      { k: 'csph1d_depth', name: 'CSPH1D depth', type: 'depth' },
      { k: 'ref_depth', name: 'Pseudo-reference depth', type: 'depth' },
      { k: 'sparc_refl', name: 'SPARC reflectivity', type: 'refl' },
      { k: 'rgb', name: 'Reference RGB photo', type: 'rgb' },
      { k: 'mask', name: 'Sampling mask', type: 'mask' }
    ];
  }
  function sceneList() { return st.scenes[st.ds]; }
  function curScene() { return sceneList()[st.scene]; }

  function layerData(b, k) {
    var A = b.arrays;
    if (st.ds === 'eventscape') {
      var code = rhoCode(st.rho), fi = fluxObj(st.flux).idx;
      if (k === 'sparc_depth') return A['sparc_depth_' + code + '_' + fi].data;
      if (k === 'sparc_refl') return A['sparc_refl_' + code + '_' + fi].data;
      if (k === 'gt_depth') return A.gt_depth.data;
      if (k === 'gt_refl') return A.gt_refl.data;
      if (k === 'mask') return A['mask_' + code].data;
      if (k === 'cl_mask') return A['cl_mask_' + code].data;
      if (k === 'tfc_depth') return A['cl_tfc_depth_' + code + '_' + fi].data;
      if (k === 'frh_depth') return A['cl_frh_depth_' + code + '_' + fi].data;
      if (k === 'sparc_err' || k === 'tfc_err') {
        var p = k === 'sparc_err' ? A['sparc_depth_' + code + '_' + fi].data : A['cl_tfc_depth_' + code + '_' + fi].data;
        var g = A.gt_depth.data, e = new Float32Array(g.length);
        for (var i = 0; i < g.length; i++) e[i] = Math.abs(p[i] - g[i]);
        return e;
      }
    } else {
      if (k === 'mask') return A.mask.data;
      return A[k] ? A[k].data : null;
    }
  }

  function drawLayer(canvas, b, def, H, W) {
    canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext('2d');
    if (def.type === 'rgb') {
      var im = st.imgs[curScene().rgb];
      ctx.imageSmoothingEnabled = true;
      if (im) ctx.drawImage(im, 0, 0, W, H);
      return;
    }
    var d = layerData(b, def.k), img = ctx.createImageData(W, H), r = DEPTH_RANGE[st.ds];
    if (def.type === 'depth') SPARC.colorize(d, H * W, 'viridis', r[0], r[1], img);
    else if (def.type === 'err') SPARC.colorize(d, H * W, 'magma', 0, ERR_MAX, img);
    else if (def.type === 'refl') SPARC.colorize(d, H * W, 'gray', 0, 1, img);
    else if (def.type === 'mask') {
      var dd = img.data;
      for (var i = 0; i < H * W; i++) { var v = d[i] ? 255 : 24; dd[4 * i] = dd[4 * i + 1] = dd[4 * i + 2] = v; dd[4 * i + 3] = 255; }
    }
    ctx.putImageData(img, 0, 0);
  }

  function buildExplorerControls() {
    segmented($('#ex-dataset'), [
      { v: 'eventscape', html: 'EventScape (simulated)' },
      { v: 'real', html: 'Real SP-LiDAR scans' }
    ], st.ds, function (v) {
      if (v === st.ds) return;
      st.ds = v; st.scene = 0; st.probe = null;
      st.left = 'sparc_depth'; st.right = v === 'real' ? 'csph1d_depth' : 'gt_depth';
      if (v === 'real') st.rho = '0.25';
      buildExplorerControls(); renderExplorer();
    });
    var sc = $('#ex-scenes'); sc.innerHTML = '';
    sceneList().forEach(function (s, i) {
      var b = el('button', { type: 'button', class: 'thumb' + (i === st.scene ? ' is-on' : ''), 'aria-pressed': String(i === st.scene),
        title: s.name, 'aria-label': s.name });
      b.appendChild(el('img', { src: DATA + (s.thumb || s.rgb), alt: '', loading: 'lazy' }));
      b.appendChild(el('span', { text: st.ds === 'real' ? s.id : 'seq ' + s.id.replace('seq', '') }));
      b.addEventListener('click', function () { st.scene = i; st.probe = null; buildExplorerControls(); renderExplorer(); });
      sc.appendChild(b);
    });
    var rhos = st.ds === 'eventscape' ? [0.125, 0.25] : [0.25];
    segmented($('#ex-rho'), rhos.map(function (r) {
      return { v: String(r), html: '\\(\\rho=' + r + '\\)<small>' + ratioScalars(r) + '\u00d7</small>' };
    }), st.rho, function (v) { st.rho = v; buildExplorerControls(); renderExplorer(); });
    var fluxBox = $('#ex-flux');
    $('#ex-flux-field').style.display = st.ds === 'eventscape' ? '' : 'none';
    if (st.ds === 'eventscape') segmented(fluxBox, st.scenes.flux.map(function (f) {
      return { v: f.label, html: '\\((S,\\eta)=(' + f.S + ',' + f.eta + ')\\)<small>\\(\\text{SBR}=' + (+(f.S / f.eta).toFixed(3)) + '\\)</small>' };
    }), st.flux, function (v) { st.flux = v; buildExplorerControls(); renderExplorer(); });
    ['left', 'right'].forEach(function (side) {
      var s = $('#ex-' + side); s.innerHTML = '';
      layerDefs().forEach(function (d) { s.appendChild(el('option', { value: d.k, text: d.name })); });
      s.value = st[side];
    });
  }

  function renderExplorer() {
    var s = curScene(), stage = $('#ex-stage');
    stage.classList.add('is-loading');
    var pre = st.ds === 'real' && !st.imgs[s.rgb] ? loadImage(DATA + s.rgb).then(function (im) { st.imgs[s.rgb] = im; }) : Promise.resolve();
    return Promise.all([getScene(s), pre]).then(function (r) {
      var b = r[0], H = s.H, W = s.W, defs = layerDefs();
      var L = defs.filter(function (d) { return d.k === st.left; })[0] || defs[0];
      var R = defs.filter(function (d) { return d.k === st.right; })[0] || defs[1];
      stage.style.aspectRatio = W + ' / ' + H;
      drawLayer($('#ex-canvas-a'), b, L, H, W);
      drawLayer($('#ex-canvas-b'), b, R, H, W);
      $('#ex-tag-left').textContent = '\u25C0 ' + L.name;
      $('#ex-tag-right').textContent = R.name + ' \u25B6';
      setSplit(st.split);
      var cb = $('#ex-cbars'); cb.innerHTML = '';
      var seen = {};
      [L, R].forEach(function (d) { if (!seen[d.type]) { seen[d.type] = 1; var c = cbarFor(d.type); if (c) cb.appendChild(c); } });
      renderMetrics(b);
      renderProbe(b);
      stage.classList.remove('is-loading');
    }).catch(function (err) {
      stage.classList.remove('is-loading');
      $('#ex-metrics').textContent = 'Could not load scene data: ' + err.message;
      throw err;
    });
  }

  function setSplit(f) {
    st.split = Math.max(0, Math.min(1, f));
    $('#ex-canvas-b').style.clipPath = 'inset(0 0 0 ' + (st.split * 100) + '%)';
    var h = $('#ex-handle');
    h.style.left = (st.split * 100) + '%';
    h.setAttribute('aria-valuenow', Math.round(st.split * 100));
  }

  function bindStage() {
    var stage = $('#ex-stage'), handle = $('#ex-handle'), drag = false, down = null;
    function frac(ev) { var r = stage.getBoundingClientRect(); return { x: (ev.clientX - r.left) / r.width, y: (ev.clientY - r.top) / r.height }; }
    handle.addEventListener('pointerdown', function (ev) { drag = true; handle.setPointerCapture(ev.pointerId); ev.preventDefault(); });
    handle.addEventListener('pointermove', function (ev) { if (drag) setSplit(frac(ev).x); });
    handle.addEventListener('pointerup', function () { drag = false; });
    handle.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowLeft') { setSplit(st.split - 0.05); ev.preventDefault(); }
      if (ev.key === 'ArrowRight') { setSplit(st.split + 0.05); ev.preventDefault(); }
    });
    stage.addEventListener('pointerdown', function (ev) { if (ev.target !== handle) down = { x: ev.clientX, y: ev.clientY }; });
    stage.addEventListener('pointerup', function (ev) {
      if (!down || ev.target === handle) return;
      var moved = Math.abs(ev.clientX - down.x) + Math.abs(ev.clientY - down.y); down = null;
      if (moved > 8) return;
      var f = frac(ev), s = curScene();
      st.probe = { x: Math.min(s.W - 1, Math.max(0, Math.floor(f.x * s.W))), y: Math.min(s.H - 1, Math.max(0, Math.floor(f.y * s.H))) };
      st.resample = 0;
      getScene(s).then(renderProbe);
    });
    ['left', 'right'].forEach(function (side) {
      $('#ex-' + side).addEventListener('change', function (ev) { st[side] = ev.target.value; renderExplorer(); });
    });
  }

  // ----------------------------------------------------------------------------- metrics panel
  function tableValue(key, method, flux, rho) {
    var t = st.tables[key]; if (!t || !t.data[method]) return null;
    var c = t.data[method][flux] && t.data[method][flux][rkey(rho)];
    return c || null;
  }
  function metricRow(label, cell, digits, color) {
    var tr = el('tr');
    var th = el('th');
    if (color) th.appendChild(el('span', { class: 'key-line', style: 'background:' + color }));
    th.appendChild(document.createTextNode(label));
    tr.appendChild(th);
    var td = el('td', { class: cell && cell.best ? 'best' : '' , text: cell ? cell.s : '\u2013' });
    tr.appendChild(td);
    return tr;
  }
  function renderMetrics() {
    var box = $('#ex-metrics'); box.innerHTML = '';
    var s = curScene();
    if (st.ds === 'eventscape') {
      var m = s.metrics[String(Number(st.rho))][st.flux], f = fluxObj(st.flux);
      box.appendChild(el('h4', { class: 'm-head', text: 'This scene (' + s.name + ')' }));
      var t1 = el('table', { class: 'm-table' });
      t1.appendChild(el('tr', {}, [el('th', { text: 'SPARC depth RMSE' }), el('td', { text: fmt(m.rmse, 4) + ' m' })]));
      t1.appendChild(el('tr', {}, [el('th', { text: 'SPARC depth MAE' }), el('td', { text: fmt(m.mae, 4) + ' m' })]));
      box.appendChild(t1);
      box.appendChild(el('p', { class: 'm-note', html: 'Computed by the evaluation script on this frame (precomputed network output).' }));
      var rk = String(Number(st.rho)), cl = s.classical[rk][st.flux], agree = s.classical.mask_agreement[rk];
      box.appendChild(el('h4', { class: 'm-head', text: 'Classical decoders on this scene' }));
      var tc = el('table', { class: 'm-table' });
      tc.appendChild(el('tr', {}, [el('th', { text: 'TFC (K = 8) + NCC + WMI' }), el('td', { text: fmt(cl.TFC.rmse, 4) + ' m' })]));
      tc.appendChild(el('tr', {}, [el('th', { text: 'Full histogram + MF + WMI' }), el('td', { text: fmt(cl.FRH.rmse, 4) + ' m' })]));
      box.appendChild(tc);
      box.appendChild(el('p', { class: 'm-note', text: 'Depth RMSE from the classical-baseline evaluation run: no learned decoder, weighted mode interpolation fills unmeasured pixels. ' +
        'Same texture-aware strategy and budget, but its own photon draw and ' + (agree < 1 ? 'mask draw (masks agree on ' + Math.round(100 * agree) + '% of pixels)' : 'an identical mask') +
        '. These per-scene numbers are not a table in the paper.' }));
      box.appendChild(el('h4', { class: 'm-head', html: 'Test-set mean, 200 scenes (Tab. 2)' }));
      var t2 = el('table', { class: 'm-table' });
      ['STC', 'DFT', 'CSPH1D'].forEach(function (k) {
        t2.appendChild(metricRow(METHOD_NAMES[k], tableValue('eventscape_depth_rmse', k, st.flux, st.rho), 4, COLORS[k]));
      });
      box.appendChild(t2);
      box.appendChild(el('p', { class: 'm-note', text: 'Depth RMSE (m); bold = best. The released per-frame outputs reproduce SPARC\u2019s set mean: ' + fmt(m.set_mean_rmse, 4) + ' m.' }));
      box.appendChild(el('h4', { class: 'm-head', text: 'Reflectivity, test-set mean (Tab. 3)' }));
      var t3 = el('table', { class: 'm-table' });
      ['STC', 'DFT'].forEach(function (k) {
        var p = tableValue('eventscape_refl_psnr', k, st.flux, st.rho), q = tableValue('eventscape_refl_ssim', k, st.flux, st.rho);
        var tr = el('tr');
        tr.appendChild(el('th', {}, [el('span', { class: 'key-line', style: 'background:' + COLORS[k] }), k === 'STC' ? 'SPARC' : 'DFT']));
        tr.appendChild(el('td', { class: p && p.best ? 'best' : '', text: (p ? p.s : '\u2013') + ' dB' }));
        tr.appendChild(el('td', { class: q && q.best ? 'best' : '', text: q ? q.s : '\u2013' }));
        t3.appendChild(tr);
      });
      box.appendChild(t3);
      var rho = Number(st.rho);
      box.appendChild(el('div', { class: 'm-ratio', html:
        '<b>Compression at \\(\\rho=' + rho + '\\)</b>: \\(N_{\\text{bins}}/(2s\\rho) = ' + ratioScalars(rho) + '\\times\\) in scalars, ' +
        Math.round(ratioBits(rho)) + '\u00d7 in bits (92 bits per sampled pixel vs. 8-bit 1024-bin histograms). ' +
        '\\((S,\\eta)=(' + f.S + ',' + f.eta + ')\\) signal/background photons per pixel.' }));
      box.appendChild(el('p', { class: 'm-note', text: 'Per-scene CSPH1D and DFT outputs are not part of this page\u2019s data; their qualitative results are in the paper figure below.' }));
    } else {
      var rd = st.tables.real_data.scenes[s.id];
      box.appendChild(el('h4', { class: 'm-head', text: 'Real scan: ' + s.id }));
      var t = el('table', { class: 'm-table' });
      t.appendChild(metricRow('SPARC RMSE', { s: fmt(rd.SPARC, 4) + ' m', best: rd.SPARC < rd.CSPH1D }, 4, COLORS.STC));
      t.appendChild(metricRow('CSPH1D RMSE', { s: fmt(rd.CSPH1D, 4) + ' m', best: rd.CSPH1D < rd.SPARC }, 4, COLORS.CSPH1D));
      box.appendChild(t);
      box.appendChild(el('p', { class: 'm-note', text: 'As reported in the paper (Fig. 7 insets and Sec. 5.3), against a pseudo-reference from the uncompressed long-dwell scan.' }));
      box.appendChild(el('div', { class: 'm-ratio', html:
        '<b>Acquisition</b>: 510 nm pulsed laser, MPD SPAD, PicoHarp 300; 256\u00d7256 raster scan, 10 ms dwell, 40 MHz. ' +
        '\\(\\rho=0.25\\) (' + s.sampled.toLocaleString() + ' of 65,536 pixels), \\(s=4\\); the 4096-bin histograms are cropped to the 1024 bins containing the returns.' }));
      box.appendChild(el('p', { class: 'm-note', text: 'The pseudo-reference is shown after removing its constant, uncalibrated timing offset (median difference). Method outputs are shown unmodified.' }));
    }
    typeset(box);
  }

  // ===================================================================== 2. PIXEL PROBE
  function sceneFluxStats(sid, refl) {
    if (st.sceneStats[sid]) return st.sceneStats[sid];
    var ma = 0, mr = 0, n = refl.length;
    for (var i = 0; i < n; i++) { ma += Math.max(refl[i], 1e-3); mr += refl[i]; }
    return (st.sceneStats[sid] = { ma: ma / n, mr: mr / n });
  }

  function renderProbe(b) {
    var vbox = $('#probe-values'), hbox = $('#probe-hist'), mk = $('#ex-marker'), s = curScene();
    if (!st.probe) {
      mk.style.display = 'none';
      vbox.innerHTML = '<p class="m-note">Click (or tap) a pixel in the image above to probe it.</p>';
      hbox.innerHTML = '';
      $('#probe-controls').style.display = 'none';
      return;
    }
    var x = st.probe.x, y = st.probe.y, i = y * s.W + x, A = b.arrays;
    mk.style.display = 'block';
    mk.style.left = (100 * (x + 0.5) / s.W) + '%';
    mk.style.top = (100 * (y + 0.5) / s.H) + '%';
    vbox.innerHTML = '';
    vbox.appendChild(el('div', { class: 'probe-head', text: 'Pixel (x = ' + x + ', y = ' + y + ')' }));
    if (st.ds === 'eventscape') {
      var g = A.gt_depth.data[i];
      var t = el('table', { class: 'm-table probe-table' });
      var hr = el('tr', {}, [el('th', { text: 'SPARC depth (m)' })]);
      st.scenes.flux.forEach(function (f) { hr.appendChild(el('th', { class: 'num', text: '(' + f.S + ',' + f.eta + ')' })); });
      t.appendChild(hr);
      st.scenes.rhos.forEach(function (r) {
        var tr = el('tr', {}, [el('th', { html: '\u03c1 = ' + r.rho + (A['mask_' + r.code].data[i] ? ' <span class="pill">sampled</span>' : '') })]);
        st.scenes.flux.forEach(function (f) {
          var v = A['sparc_depth_' + r.code + '_' + f.idx].data[i];
          var cur = String(r.rho) === String(Number(st.rho)) && f.label === st.flux;
          tr.appendChild(el('td', { class: 'num' + (cur ? ' cur' : ''), title: 'error ' + fmt(v - g, 3) + ' m', text: fmt(v, 3) }));
        });
        t.appendChild(tr);
      });
      vbox.appendChild(el('table', { class: 'm-table' }, [
        el('tr', {}, [el('th', { text: 'Ground-truth depth' }), el('td', { text: fmt(g, 3) + ' m' })]),
        el('tr', {}, [el('th', { text: 'GT reflectivity / SPARC reflectivity' }),
          el('td', { text: fmt(A.gt_refl.data[i], 2) + ' / ' + fmt(A['sparc_refl_' + rhoCode(st.rho) + '_' + fluxObj(st.flux).idx].data[i], 2) })])
      ]));
      vbox.appendChild(t);
      var cc = rhoCode(st.rho), cfi = fluxObj(st.flux).idx;
      vbox.appendChild(el('table', { class: 'm-table' }, [
        el('tr', {}, [el('th', { text: 'Current setting, TFC + NCC + WMI' }), el('td', { text: fmt(A['cl_tfc_depth_' + cc + '_' + cfi].data[i], 3) + ' m' })]),
        el('tr', {}, [el('th', { text: 'Current setting, full histogram + MF + WMI' }), el('td', { text: fmt(A['cl_frh_depth_' + cc + '_' + cfi].data[i], 3) + ' m' })])
      ]));
      vbox.appendChild(el('p', { class: 'm-note', text: 'Highlighted: the setting shown above. Hover a value for its error. Unmeasured pixels are completed by sparseSPADnet (SPARC) or WMI (classical). Classical depths are stored at one-bin (5.86 mm) precision.' }));
      $('#probe-controls').style.display = '';
      drawHistogram(A, i, s);
    } else {
      vbox.appendChild(el('table', { class: 'm-table' }, [
        el('tr', {}, [el('th', {}, [el('span', { class: 'key-line', style: 'background:#555' }), 'Pseudo-reference']), el('td', { text: fmt(A.ref_depth.data[i], 3) + ' m' })]),
        el('tr', {}, [el('th', {}, [el('span', { class: 'key-line', style: 'background:' + COLORS.STC }), 'SPARC']), el('td', { text: fmt(A.sparc_depth.data[i], 3) + ' m' })]),
        el('tr', {}, [el('th', {}, [el('span', { class: 'key-line', style: 'background:' + COLORS.CSPH1D }), 'CSPH1D']), el('td', { text: fmt(A.csph1d_depth.data[i], 3) + ' m' })]),
        el('tr', {}, [el('th', { text: 'SPARC reflectivity' }), el('td', { text: fmt(A.sparc_refl.data[i], 2) })]),
        el('tr', {}, [el('th', { text: 'Measured at \u03c1 = 0.25' }), el('td', { text: A.mask.data[i] ? 'yes' : 'no (completed by the network)' })])
      ]));
      $('#probe-controls').style.display = 'none';
      hbox.innerHTML = '<p class="m-note">The raw photon timestamps of the real scans are not included in this page, so no histogram is shown for real data.</p>';
    }
  }

  function drawHistogram(A, i, s) {
    var hbox = $('#probe-hist');
    if (!SPARC.stc()) { hbox.textContent = 'Loading learned transform\u2026'; return; }
    var f = fluxObj(st.flux), refl = A.gt_refl.data, stats = sceneFluxStats(s.id, refl);
    var sig = Math.max(refl[i], 1e-3) / (stats.ma + 1e-9) * f.S;
    var bg = stats.mr > 1e-9 ? f.eta * refl[i] / stats.mr : f.eta;
    var depth = A.gt_depth.data[i];
    var rnd = SPARC.makeRng(1 + i * 7919 + st.resample * 104729 + f.idx * 31);
    var N = SPARC.NBINS, counts = new Uint16Array(N), nz = new Int32Array(N);
    var nnz = SPARC.simulatePixel(depth, sig, bg, rnd, counts, nz);
    var code = SPARC.encodeSTC(counts, nz, nnz, 4);
    var recon = SPARC.reconSTC(code);
    var tfc = st.tfcCode || (st.tfcCode = SPARC.makeFixedCode(SPARC.tfcBasis(8)));
    var Bt = SPARC.encodeFixed(tfc, counts, nz, nnz, new Float64Array(8)), reconT = SPARC.reconFixed(tfc, Bt);
    var dSTC = SPARC.decodeSTC_MF(code) * SPARC.BIN_M, dTFC = SPARC.decodeFixedZNCC(tfc, Bt) * SPARC.BIN_M;
    var dFRH = SPARC.decodeFRH_MF(counts, nz, nnz, new Float64Array(N)) * SPARC.BIN_M;
    var tot = 0; for (var t = 0; t < nnz; t++) tot += counts[nz[t]];
    var gbin = depth / SPARC.BIN_M, lo = 0, hi = N - 1;
    if (!st.histFull) { lo = Math.max(0, Math.round(gbin) - 90); hi = Math.min(N - 1, lo + 180); lo = Math.max(0, hi - 180); }

    var Wd = Math.round(Math.max(320, Math.min(680, hbox.clientWidth || 640))), Hd = Wd < 480 ? 220 : 250;
    var ml = 46, mr = 12, mt = 14, mb = 40, pw = Wd - ml - mr, ph = Hd - mt - mb;
    var ymax = 1;
    for (var j = lo; j <= hi; j++) { ymax = Math.max(ymax, counts[j], recon[j], reconT[j]); }
    ymax = Math.ceil(ymax * 1.1);
    var ymin = 0; for (j = lo; j <= hi; j++) ymin = Math.min(ymin, recon[j], reconT[j]);
    ymin = Math.floor(ymin);
    function X(b) { return ml + (b - lo + 0.5) / (hi - lo + 1) * pw; }
    function Y(v) { return mt + (1 - (v - ymin) / (ymax - ymin)) * ph; }
    hbox.innerHTML = '';
    var svg = sv('svg', { viewBox: '0 0 ' + Wd + ' ' + Hd, class: 'hist-svg', role: 'img',
      'aria-label': 'Simulated photon histogram at the probed pixel with the s = 4 learned sparse reconstruction' });
    // grid + axes
    var yt = niceTicks(ymin, ymax, 4);
    yt.forEach(function (v) {
      sv('line', { x1: ml, x2: Wd - mr, y1: Y(v), y2: Y(v), class: 'grid' }, svg);
      sv('text', { x: ml - 6, y: Y(v) + 4, 'text-anchor': 'end', class: 'tick', text: String(v) }, svg);
    });
    var xt = niceTicks(lo * SPARC.BIN_M, hi * SPARC.BIN_M, 6);
    xt.forEach(function (m) {
      var b = m / SPARC.BIN_M; if (b < lo || b > hi) return;
      sv('text', { x: X(b), y: Hd - mb + 16, 'text-anchor': 'middle', class: 'tick', text: (+m.toFixed(2)) + '' }, svg);
    });
    sv('text', { x: ml + pw / 2, y: Hd - 4, 'text-anchor': 'middle', class: 'axis-title', text: 'Depth / time of flight (m), bin width 5.86 mm' }, svg);
    sv('text', { x: 12, y: mt + ph / 2, 'text-anchor': 'middle', class: 'axis-title', transform: 'rotate(-90 12 ' + (mt + ph / 2) + ')', text: 'Photon counts' }, svg);
    // counts as thin bars
    var bw = Math.max(1, pw / (hi - lo + 1) - 1), dpath = '';
    for (j = lo; j <= hi; j++) if (counts[j]) dpath += 'M' + X(j).toFixed(2) + ' ' + Y(0).toFixed(2) + 'V' + Y(counts[j]).toFixed(2);
    sv('path', { d: dpath, class: 'h-counts', 'stroke-width': Math.min(bw, 3) }, svg);
    function line(arr, cls) {
      var p = '';
      for (var k = lo; k <= hi; k++) p += (k === lo ? 'M' : 'L') + X(k).toFixed(2) + ' ' + Y(arr[k]).toFixed(2);
      sv('path', { d: p, class: cls }, svg);
    }
    line(reconT, 'h-tfc');
    line(recon, 'h-stc');
    sv('line', { x1: X(gbin), x2: X(gbin), y1: mt, y2: mt + ph, class: 'h-gt' }, svg);
    sv('line', { x1: ml, x2: Wd - mr, y1: Y(0), y2: Y(0), class: 'axis' }, svg);
    hbox.appendChild(svg);
    var lg = el('div', { class: 'legend' }, [
      el('span', {}, [el('i', { class: 'lg-bar' }), 'simulated counts (' + tot + ' photons)']),
      el('span', {}, [el('i', { class: 'lg-line', style: 'background:' + COLORS.STC }), 'learned transform, s = 4 (8 scalars)']),
      el('span', {}, [el('i', { class: 'lg-line', style: 'background:' + COLORS.DFT }), 'truncated Fourier, K = 8']),
      el('span', {}, [el('i', { class: 'lg-line lg-gt' }), 'ground-truth depth'])
    ]);
    hbox.appendChild(lg);
    var pairs = Array.from(code.idx).map(function (k, r) { return '(' + k + ', ' + code.val[r].toFixed(2) + ')'; }).join('  ');
    hbox.appendChild(el('div', { class: 'probe-code' }, [
      el('div', { html: '<b>Payload</b> (atom index, coefficient): ' + pairs + ' &nbsp;\u2192 92 bits, vs. 8192 bits for the 8-bit 1024-bin histogram.' }),
      el('div', { html: '<b>Per-pixel decode of this histogram</b>: full histogram + matched filter ' + fmt(dFRH, 3) +
        ' m; learned transform (s = 4) + matched filter ' + fmt(dSTC, 3) + ' m; truncated Fourier (K = 8) + NCC ' + fmt(dTFC, 3) + ' m.' }),
      el('div', { class: 'm-note', text: 'This histogram is re-simulated in your browser with the paper\u2019s forward model at (S, \u03b7) = (' + f.S + ', ' + f.eta +
        ') from the pixel\u2019s ground-truth depth and reflectivity; the raw histograms behind the SPARC outputs above are not stored. The encoding uses the actual learned transform W_eff (79 \u00d7 1024).' })
    ]));
  }

  function niceTicks(a, b, n) {
    var span = b - a; if (span <= 0) return [a];
    var step = Math.pow(10, Math.floor(Math.log10(span / n))), err = span / n / step;
    if (err >= 7.5) step *= 10; else if (err >= 3.5) step *= 5; else if (err >= 1.5) step *= 2;
    var out = [], v = Math.ceil(a / step) * step;
    for (; v <= b + 1e-9; v += step) out.push(+v.toFixed(10));
    return out;
  }

  // ====================================================================== 3. RATE-DISTORTION
  var rd = { ds: 'eventscape', metric: 'depth_rmse', flux: '(10,4)', log: true, on: { STC: true, DFT: true, CSPH1D: true } };
  function rdKey() { return rd.ds + '_' + (rd.metric === 'depth_rmse' ? 'depth_rmse' : rd.metric); }
  function buildRDControls() {
    segmented($('#rd-ds'), [{ v: 'eventscape', html: 'EventScape (Tab. 2, 3)' }, { v: 'middlebury', html: 'Middlebury (Supp. Tab. 7, 8)' }], rd.ds,
      function (v) { rd.ds = v; buildRDControls(); renderRD(); });
    segmented($('#rd-metric'), [{ v: 'depth_rmse', html: 'Depth RMSE' }, { v: 'refl_psnr', html: 'Reflectivity PSNR' }, { v: 'refl_ssim', html: 'Reflectivity SSIM' }], rd.metric,
      function (v) { rd.metric = v; buildRDControls(); renderRD(); });
    segmented($('#rd-flux'), st.scenes.flux.map(function (f) { return { v: f.label, html: '\\((' + f.S + ',' + f.eta + ')\\)' }; }), rd.flux,
      function (v) { rd.flux = v; buildRDControls(); renderRD(); });
    var lg = $('#rd-legend'); lg.innerHTML = '';
    var tab = st.tables[rdKey()];
    ['STC', 'DFT', 'CSPH1D'].forEach(function (k) {
      var avail = !!tab.data[k];
      var b = el('button', { type: 'button', class: 'chip' + (rd.on[k] && avail ? ' is-on' : '') + (avail ? '' : ' is-disabled'),
        'aria-pressed': String(rd.on[k] && avail), title: avail ? 'Show / hide' : 'CSPH1D does not predict reflectivity' });
      if (!avail) b.disabled = true;
      b.appendChild(el('i', { class: 'lg-line', style: 'background:' + COLORS[k] }));
      b.appendChild(document.createTextNode(METHOD_NAMES[k] + (avail ? '' : ' (n/a)')));
      b.addEventListener('click', function () { rd.on[k] = !rd.on[k]; buildRDControls(); renderRD(); });
      lg.appendChild(b);
    });
    var lt = $('#rd-log');
    lt.checked = rd.log; lt.disabled = rd.metric !== 'depth_rmse';
    lt.parentNode.classList.toggle('is-disabled', rd.metric !== 'depth_rmse');
  }

  function renderRD() {
    var tab = st.tables[rdKey()], rhos = st.tables.rhos, box = $('#rd-chart');
    var series = ['STC', 'DFT', 'CSPH1D'].filter(function (k) { return tab.data[k] && rd.on[k]; }).map(function (k) {
      return { k: k, pts: rhos.map(function (r) { var c = tab.data[k][rd.flux][rkey(r)]; return { rho: r, x: ratioScalars(r), v: c.v, s: c.s, best: c.best }; }) };
    });
    var useLog = rd.log && rd.metric === 'depth_rmse';
    var all = [];
    ['STC', 'DFT', 'CSPH1D'].forEach(function (k) { if (tab.data[k]) rhos.forEach(function (r) { all.push(tab.data[k][rd.flux][rkey(r)].v); }); });
    var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all), yt;
    if (useLog) {
      lo = Math.pow(10, Math.floor(Math.log10(lo) * 4) / 4); hi = Math.pow(10, Math.ceil(Math.log10(hi) * 4) / 4);
      yt = [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1].filter(function (v) { return v >= lo * 0.999 && v <= hi * 1.001; });
    } else {
      var pad = (hi - lo) * 0.12 || 0.01; lo -= pad; hi += pad;
      if (rd.metric === 'depth_rmse') lo = Math.max(0, lo);
      yt = niceTicks(lo, hi, 5);
    }
    var W = Math.round(Math.max(330, Math.min(760, box.clientWidth || 760))), H = W < 520 ? 330 : 380;
    var ml = W < 520 ? 52 : 64, mr = W < 520 ? 34 : 44, mt = 18, mb = 62, pw = W - ml - mr, ph = H - mt - mb;
    function X(x) { return ml + (Math.log2(x) - 7) / 3 * pw; }
    function Y(v) { var t = useLog ? (Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) : (v - lo) / (hi - lo); return mt + (1 - t) * ph; }
    box.innerHTML = '';
    var svg = sv('svg', { viewBox: '0 0 ' + W + ' ' + H, id: 'rd-svg', class: 'rd-svg', role: 'img',
      'aria-label': tab.metric + ' versus compression ratio' });
    yt.forEach(function (v) {
      sv('line', { x1: ml, x2: W - mr, y1: Y(v), y2: Y(v), class: 'grid' }, svg);
      sv('text', { x: ml - 8, y: Y(v) + 4, 'text-anchor': 'end', class: 'tick', text: String(v) }, svg);
    });
    rhos.forEach(function (r) {
      var x = X(ratioScalars(r));
      sv('line', { x1: x, x2: x, y1: mt, y2: mt + ph, class: 'grid' }, svg);
      sv('text', { x: x, y: mt + ph + 18, 'text-anchor': 'middle', class: 'tick', text: ratioScalars(r) + '\u00d7' }, svg);
      sv('text', { x: x, y: mt + ph + 34, 'text-anchor': 'middle', class: 'tick sub', text: '\u03c1 = ' + r }, svg);
    });
    var xt = sv('text', { x: ml + pw / 2, y: H - 6, 'text-anchor': 'middle', class: 'axis-title' }, svg);
    sv('tspan', { text: W < 520 ? 'Compression ' : 'Total compression ratio ' }, xt);
    sv('tspan', { 'font-style': 'italic', text: 'N' }, xt);
    sv('tspan', { 'baseline-shift': 'sub', 'font-size': '10px', text: 'bins' }, xt);
    sv('tspan', { text: ' / (2' }, xt);
    sv('tspan', { 'font-style': 'italic', text: 's\u03c1' }, xt);
    sv('tspan', { text: W < 520 ? '), log scale' : '), in scalars (log scale)' }, xt);
    var yl = tab.metric + (useLog ? ', log scale' : '') + (tab.lower_better ? '  (lower is better)' : '  (higher is better)');
    sv('text', { x: 14, y: mt + ph / 2, 'text-anchor': 'middle', class: 'axis-title', transform: 'rotate(-90 14 ' + (mt + ph / 2) + ')', text: yl }, svg);
    sv('line', { x1: ml, x2: W - mr, y1: mt + ph, y2: mt + ph, class: 'axis' }, svg);
    var cross = sv('line', { x1: 0, x2: 0, y1: mt, y2: mt + ph, class: 'crosshair', visibility: 'hidden' }, svg);
    series.forEach(function (s) {
      var d = s.pts.map(function (p, i) { return (i ? 'L' : 'M') + X(p.x).toFixed(1) + ' ' + Y(p.v).toFixed(1); }).join('');
      sv('path', { d: d, class: 'rd-line', stroke: COLORS[s.k] }, svg);
    });
    series.forEach(function (s) {
      s.pts.forEach(function (p) { sv('circle', { cx: X(p.x), cy: Y(p.v), r: 5, fill: COLORS[s.k], class: 'rd-dot' }, svg); });
      var last = s.pts[0];   // label at the most compressed end
      sv('text', { x: X(last.x) - 8, y: Y(last.v) - 9, 'text-anchor': 'end', class: 'direct-label', text: s.k === 'STC' ? 'SPARC' : s.k }, svg);
    });
    var hit = sv('rect', { x: ml, y: mt, width: pw, height: ph, fill: 'transparent', class: 'hit', tabindex: 0 }, svg);
    box.appendChild(svg);
    var tip = el('div', { class: 'rd-tip', role: 'status' }); box.appendChild(tip);
    function show(idx) {
      var r = rhos[idx], x = X(ratioScalars(r));
      cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
      tip.innerHTML = '';
      tip.appendChild(el('div', { class: 'tip-head', text: ratioScalars(r) + '\u00d7 compression, \u03c1 = ' + r + ', (S, \u03b7) = ' + rd.flux }));
      series.forEach(function (s) {
        var p = s.pts[idx];
        tip.appendChild(el('div', { class: 'tip-row' }, [el('i', { class: 'lg-line', style: 'background:' + COLORS[s.k] }),
          el('b', { class: p.best ? 'best' : '', text: p.s }), ' ' + METHOD_NAMES[s.k]]));
      });
      var bx = svg.getBoundingClientRect(), fx = x / W;
      tip.style.left = Math.min(Math.max(fx * bx.width, 90), bx.width - 90) + 'px';
      tip.style.display = 'block';
    }
    function nearest(ev) {
      var bx = svg.getBoundingClientRect(), xx = (ev.clientX - bx.left) / bx.width * W, best = 0, bd = Infinity;
      rhos.forEach(function (r, i) { var d = Math.abs(X(ratioScalars(r)) - xx); if (d < bd) { bd = d; best = i; } });
      return best;
    }
    var kIdx = 0;
    hit.addEventListener('pointermove', function (ev) { kIdx = nearest(ev); show(kIdx); });
    hit.addEventListener('pointerdown', function (ev) { kIdx = nearest(ev); show(kIdx); });
    hit.addEventListener('pointerleave', function () { tip.style.display = 'none'; cross.setAttribute('visibility', 'hidden'); });
    hit.addEventListener('focus', function () { show(kIdx); });
    hit.addEventListener('blur', function () { tip.style.display = 'none'; cross.setAttribute('visibility', 'hidden'); });
    hit.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowRight') { kIdx = Math.max(0, kIdx - 1); show(kIdx); ev.preventDefault(); }
      if (ev.key === 'ArrowLeft') { kIdx = Math.min(rhos.length - 1, kIdx + 1); show(kIdx); ev.preventDefault(); }
    });
    // table view
    var tv = $('#rd-table'); tv.innerHTML = '';
    var t = el('table', { class: 'table is-narrow paper-table' });
    var hr = el('tr', {}, [el('th', { text: 'Method' })]);
    rhos.forEach(function (r) { hr.appendChild(el('th', { class: 'num', text: ratioScalars(r) + '\u00d7 (\u03c1 = ' + r + ')' })); });
    t.appendChild(el('thead', {}, [hr]));
    var tb = el('tbody');
    ['STC', 'DFT', 'CSPH1D'].filter(function (k) { return tab.data[k]; }).forEach(function (k) {
      var tr = el('tr', {}, [el('th', { text: METHOD_NAMES[k] })]);
      rhos.forEach(function (r) { var c = tab.data[k][rd.flux][rkey(r)]; tr.appendChild(el('td', { class: 'num' + (c.best ? ' best' : ''), text: c.s })); });
      tb.appendChild(tr);
    });
    t.appendChild(tb); tv.appendChild(t);
    tv.appendChild(el('p', { class: 'm-note', text: tab.metric + ' at (S, \u03b7) = ' + rd.flux + '. Source: ' + tab.source + '. Bold = best in the paper\u2019s column.' }));
  }

  // ========================================================================= 5. PAPER TABLES
  function renderPaperTables() {
    var T = st.tables, box = $('#paper-tables'), flux = T.flux_conditions;
    box.innerHTML = '';
    function grid(key, title, methods) {
      var tab = T[key], t = el('table', { class: 'table is-narrow paper-table' });
      var h1 = el('tr', {}, [el('th', { text: '' })]), h2 = el('tr', {}, [el('th', { text: '\u03c1' })]);
      flux.forEach(function (f) {
        h1.appendChild(el('th', { colspan: 4, class: 'num grp', text: '(S, \u03b7) = (' + f.S + ', ' + f.eta + ')' }));
        T.rhos.forEach(function (r) { h2.appendChild(el('th', { class: 'num', text: String(r) })); });
      });
      t.appendChild(el('thead', {}, [h1, h2]));
      var tb = el('tbody');
      (methods || Object.keys(tab.data)).forEach(function (m) {
        if (!tab.data[m]) return;
        var tr = el('tr', {}, [el('th', { text: m === 'STC' ? 'STC (ours)' : m })]);
        flux.forEach(function (f) { T.rhos.forEach(function (r) { var c = tab.data[m][f.label][rkey(r)]; tr.appendChild(el('td', { class: 'num' + (c.best ? ' best' : ''), text: c.s })); }); });
        tb.appendChild(tr);
      });
      t.appendChild(tb);
      return el('div', { class: 'ptab' }, [el('h4', { class: 'm-head', text: title }), el('div', { class: 'table-scroll' }, [t]),
        el('p', { class: 'm-note', text: tab.metric + '. ' + tab.source + '. Bold = best per column.' })]);
    }
    box.appendChild(grid('eventscape_depth_rmse', 'Depth RMSE (m) on EventScape versus sampling ratio'));
    box.appendChild(grid('eventscape_refl_psnr', 'Reflectivity PSNR (dB) on EventScape'));
    box.appendChild(grid('eventscape_refl_ssim', 'Reflectivity SSIM on EventScape'));
    // Tab. 1
    var r1 = T.middlebury_representation, t1 = el('table', { class: 'table is-narrow paper-table' });
    var a = el('tr', {}, [el('th', { text: 'Decode' }), el('th', { text: 'Method' })]), b2 = el('tr', {}, [el('th'), el('th')]);
    flux.slice(0, 3).forEach(function (f) { a.appendChild(el('th', { colspan: 3, class: 'num grp', text: '(S, \u03b7) = (' + f.S + ', ' + f.eta + ')' })); });
    r1.columns.forEach(function (c) { b2.appendChild(el('th', { class: 'num', text: c.setting.replace('\\rho', '\u03c1') })); });
    t1.appendChild(el('thead', {}, [a, b2]));
    var tb1 = el('tbody');
    r1.rows.forEach(function (r) {
      var tr = el('tr', {}, [el('th', { text: r.decode }), el('th', { text: r.method === 'Ours' ? 'STC (ours)' : r.method })]);
      r.cells.forEach(function (c) { tr.appendChild(el('td', { class: 'num' + (c.best ? ' best' : ''), text: c.s })); });
      tb1.appendChild(tr);
    });
    t1.appendChild(tb1);
    box.appendChild(el('div', { class: 'ptab' }, [el('h4', { class: 'm-head', text: 'Representation-level comparison on Middlebury with a common decoder' }),
      el('div', { class: 'table-scroll' }, [t1]),
      el('p', { class: 'm-note', text: 'Depth RMSE (m) at K_s = 8 (fixed bases) / s = 4 (sparse-atom methods). MF = matched filtering, NCC = normalized cross-correlation, WMI = weighted mode interpolation, FRH = full-resolution histogram. ' + r1.source + '.' })]));
    // Tab. 4
    var r4 = T.texture_vs_uniform, t4 = el('table', { class: 'table is-narrow paper-table' });
    var c1 = el('tr', {}, [el('th', { text: '' })]), c2 = el('tr', {}, [el('th', { text: 'Sampling' })]);
    flux.forEach(function (f) { c1.appendChild(el('th', { colspan: 3, class: 'num grp', text: '(S, \u03b7) = (' + f.S + ', ' + f.eta + ')' })); });
    r4.columns.forEach(function (c) { c2.appendChild(el('th', { class: 'num', text: c.metric })); });
    t4.appendChild(el('thead', {}, [c1, c2]));
    var tb4 = el('tbody');
    r4.rows.forEach(function (r) {
      var tr = el('tr', {}, [el('th', { text: r.sampling })]);
      r.cells.forEach(function (c) { tr.appendChild(el('td', { class: 'num' + (c.best ? ' best' : ''), text: c.s })); });
      tb4.appendChild(tr);
    });
    t4.appendChild(tb4);
    box.appendChild(el('div', { class: 'ptab' }, [el('h4', { class: 'm-head', text: 'Texture-aware versus uniform sampling at \u03c1 = 0.125' }),
      el('div', { class: 'table-scroll' }, [t4]),
      el('p', { class: 'm-note', text: 'Depth RMSE (m), reflectivity PSNR (dB) and SSIM; same decoder (sparseSPADnet) retrained per strategy. ' + r4.source + '.' })]));
    box.appendChild(grid('middlebury_depth_rmse', 'Depth RMSE (m) on Middlebury (generalization)'));
    box.appendChild(grid('middlebury_refl_psnr', 'Reflectivity PSNR (dB) on Middlebury'));
    box.appendChild(grid('middlebury_refl_ssim', 'Reflectivity SSIM on Middlebury'));
  }

  // ============================================================================ 4. PLAYGROUND
  var pg = { worker: null, ready: false, input: null, result: null, show: 'stc_mf', rho: 0.25, res: 256, S: 10, eta: 4, src: 'seq1' };
  var PG_METHODS = [
    { k: 'frh', name: 'Full histogram + matched filter', note: 'no temporal compression', scalars: 1024, bits: 8192 },
    { k: 'stc_mf', name: 'Learned transform (STC), s = 4 + matched filter', note: 'SPARC\u2019s representation', scalars: 8, bits: 92 },
    { k: 'stc_ncc', name: 'Learned transform (STC), s = 4 + NCC', note: 'SPARC\u2019s representation', scalars: 8, bits: 92 },
    { k: 'tfc', name: 'Truncated Fourier (TFC), K = 8 + NCC', note: 'fixed basis', scalars: 8, bits: 128 },
    { k: 'ch', name: 'Coarse histogram (CH), K = 8 + NCC', note: 'fixed basis', scalars: 8, bits: 128 }
  ];

  function initPlayground() {
    var src = $('#pg-src');
    st.scenes.eventscape.forEach(function (s) { src.appendChild(el('option', { value: s.id, text: 'EventScape ' + s.name + ' (depth + reflectivity)' })); });
    src.appendChild(el('option', { value: 'synthetic', text: 'Synthetic scene: planes, boxes and a sphere' }));
    src.appendChild(el('option', { value: 'upload', text: 'Upload your own depth map\u2026' }));
    src.value = pg.src;
    src.addEventListener('change', function () { pg.src = src.value; $('#pg-upload-row').style.display = pg.src === 'upload' ? '' : 'none'; if (pg.src !== 'upload') prepareInput(); });
    $('#pg-file').addEventListener('change', function (ev) { if (ev.target.files[0]) readUpload(ev.target.files[0]); });
    ['#pg-near', '#pg-far', '#pg-invert'].forEach(function (s) { $(s).addEventListener('change', function () { if (pg.upload) applyUpload(); }); });
    segmented($('#pg-resbox'), [128, 192, 256].map(function (r) { return { v: r, html: r + ' px' }; }), pg.res, function setRes(v) {
      pg.res = Number(v); segmented($('#pg-resbox'), [128, 192, 256].map(function (r) { return { v: r, html: r + ' px' }; }), pg.res, setRes); prepareInput();
    });
    function fluxButtons() {
      segmented($('#pg-preset'), st.scenes.flux.map(function (f) { return { v: f.label, html: '\\((' + f.S + ',' + f.eta + ')\\)' }; }).concat([{ v: 'custom', html: 'custom' }]),
        (st.scenes.flux.filter(function (f) { return f.S === pg.S && f.eta === pg.eta; })[0] || { label: 'custom' }).label,
        function (v) { if (v !== 'custom') { var f = fluxObj(v); pg.S = f.S; pg.eta = f.eta; syncFlux(); } fluxButtons(); });
    }
    function syncFlux() {
      $('#pg-S').value = pg.S; $('#pg-eta').value = pg.eta;
      $('#pg-S-out').textContent = pg.S; $('#pg-eta-out').textContent = pg.eta;
      $('#pg-sbr').textContent = pg.eta > 0 ? (pg.S / pg.eta).toPrecision(3) : '\u221e';
    }
    $('#pg-S').addEventListener('input', function (e) { pg.S = Number(e.target.value); syncFlux(); fluxButtons(); });
    $('#pg-eta').addEventListener('input', function (e) { pg.eta = Number(e.target.value); syncFlux(); fluxButtons(); });
    fluxButtons(); syncFlux();
    function rhoButtons() {
      segmented($('#pg-rho'), [0.125, 0.25, 0.5, 1].map(function (r) { return { v: r, html: '\\(' + r + '\\)' }; }), pg.rho, function (v) { pg.rho = Number(v); rhoButtons(); });
    }
    rhoButtons();
    $('#pg-run').addEventListener('click', runPlayground);
    pg.worker = new Worker('./static/js/playground-worker.js');
    pg.worker.onmessage = onWorker;
    pg.worker.onerror = function (e) { setStatus('error', 'Worker error: ' + e.message); };
    pg.worker.postMessage({ type: 'init', W: st.W.buffer.slice(0) });
    prepareInput();
  }
  function setStatus(state, text, frac) {
    var s = $('#pg-status'); s.dataset.state = state; s.textContent = text;
    var bar = $('#pg-progress');
    if (frac === undefined) bar.style.display = 'none'; else { bar.style.display = ''; bar.value = frac; }
  }
  function onWorker(e) {
    var m = e.data;
    if (m.type === 'ready') { pg.ready = true; $('#pg-run').disabled = false; setStatus('idle', 'Ready. Choose settings and press Run.'); }
    else if (m.type === 'progress') setStatus('running', 'Simulating photons and encoding\u2026', m.f);
    else if (m.type === 'error') { setStatus('error', 'Error: ' + m.message); $('#pg-run').disabled = false; }
    else if (m.type === 'done') {
      pg.result = m; $('#pg-run').disabled = false;
      setStatus('done', 'Done in ' + (m.ms / 1000).toFixed(1) + ' s: ' + m.nSampled.toLocaleString() + ' pixels measured, ' + m.meanPhotons.toFixed(1) + ' photons per measured pixel on average.');
      renderPlaygroundResult();
    }
  }

  function resample(src, H, W, h, w, mode) {   // block average (ignores NaN); mode 'min' unused
    var out = new Float32Array(h * w), sy = H / h, sx = W / w;
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
      var y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy)), x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx)), s = 0, n = 0;
      for (var yy = y0; yy < y1; yy++) for (var xx = x0; xx < x1; xx++) { var v = src[yy * W + xx]; if (v === v) { s += v; n++; } }
      out[y * w + x] = n ? s / n : NaN;
    }
    return out;
  }
  function targetSize(H, W) { var sc = Math.min(1, pg.res / Math.max(H, W)); return { h: Math.max(8, Math.round(H * sc)), w: Math.max(8, Math.round(W * sc)) }; }

  function prepareInput() {
    pg.result = null; $('#pg-results').innerHTML = ''; $('#pg-out').style.display = 'none';
    if (pg.src === 'upload') { if (pg.upload) applyUpload(); return Promise.resolve(); }
    if (pg.src === 'synthetic') { setInput(synthetic(), 'Synthetic scene'); return Promise.resolve(); }
    var s = st.scenes.eventscape.filter(function (x) { return x.id === pg.src; })[0];
    return getBundle(s.file).then(function (b) {
      var t = targetSize(s.H, s.W);
      setInput({ H: t.h, W: t.w, depth: resample(b.arrays.gt_depth.data, s.H, s.W, t.h, t.w),
        refl: resample(b.arrays.gt_refl.data, s.H, s.W, t.h, t.w) }, 'EventScape ' + s.name);
    });
  }
  function synthetic() {
    var t = targetSize(128, 256), H = t.h, W = t.w, d = new Float32Array(H * W), r = new Float32Array(H * W);
    for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
      var u = x / W, v = y / H, z = 4.6, a = 0.35 + 0.25 * (((Math.floor(u * 16) + Math.floor(v * 8)) % 2));
      if (v > 0.55) { z = 4.6 - (v - 0.55) / 0.45 * 3.2; a = 0.55; }                    // ground plane
      if (u > 0.08 && u < 0.3 && v > 0.3 && v < 0.85) { z = 2.0; a = 0.8; }               // near box
      if (u > 0.4 && u < 0.55 && v > 0.2 && v < 0.7) { z = 3.1; a = 0.25; }               // mid box (dark)
      var cx = (u - 0.78) * W, cy = (v - 0.45) * H, R = 0.22 * H;
      if (cx * cx + cy * cy < R * R) { z = 2.6 - 0.35 * Math.sqrt(1 - (cx * cx + cy * cy) / (R * R)); a = 0.6 + 0.3 * (cy / R); }
      d[y * W + x] = z; r[y * W + x] = Math.max(0.02, Math.min(1, a));
    }
    return { H: H, W: W, depth: d, refl: r };
  }
  function readUpload(file) {
    var name = file.name.toLowerCase();
    var reader = new FileReader();
    if (name.slice(-4) === '.npy') {
      reader.onload = function () {
        try { pg.upload = { kind: 'npy', arr: parseNpy(new Uint8Array(reader.result)), name: file.name }; applyUpload(); }
        catch (err) { setStatus('error', 'Could not read .npy: ' + err.message); }
      };
      reader.readAsArrayBuffer(file);
    } else {
      reader.onload = function () {
        loadImage(reader.result).then(function (im) {
          var c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
          var cx = c.getContext('2d'); cx.drawImage(im, 0, 0);
          var px = cx.getImageData(0, 0, c.width, c.height).data, n = c.width * c.height, g = new Float32Array(n);
          for (var i = 0; i < n; i++) g[i] = (0.299 * px[4 * i] + 0.587 * px[4 * i + 1] + 0.114 * px[4 * i + 2]) / 255;
          pg.upload = { kind: 'image', arr: { H: c.height, W: c.width, data: g }, name: file.name };
          applyUpload();
        }).catch(function () { setStatus('error', 'Could not decode that image.'); });
      };
      reader.readAsDataURL(file);
    }
  }
  function parseNpy(u8) {
    if (u8[0] !== 0x93 || String.fromCharCode(u8[1], u8[2], u8[3], u8[4], u8[5]) !== 'NUMPY') throw new Error('not a .npy file');
    var major = u8[6], hl, off;
    if (major === 1) { hl = u8[8] | (u8[9] << 8); off = 10; } else { hl = new DataView(u8.buffer, u8.byteOffset + 8, 4).getUint32(0, true); off = 12; }
    var hdr = new TextDecoder().decode(u8.subarray(off, off + hl));
    var descr = /'descr':\s*'([^']+)'/.exec(hdr)[1], fortran = /'fortran_order':\s*True/.test(hdr);
    var shape = /'shape':\s*\(([^)]*)\)/.exec(hdr)[1].split(',').map(function (s) { return s.trim(); }).filter(Boolean).map(Number);
    if (shape.length === 3 && shape[2] === 1) shape = shape.slice(0, 2);
    if (shape.length !== 2) throw new Error('expected a 2-D array, got shape (' + shape.join(', ') + ')');
    if (descr[0] === '>') throw new Error('big-endian arrays are not supported');
    var buf = u8.slice(off + hl).buffer, T = { f4: Float32Array, f8: Float64Array, u2: Uint16Array, i2: Int16Array, u1: Uint8Array, i4: Int32Array, u4: Uint32Array }[descr.slice(1)];
    if (!T) throw new Error('unsupported dtype ' + descr);
    var raw = new T(buf, 0, shape[0] * shape[1]), H = shape[0], W = shape[1], d = new Float32Array(H * W);
    for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) d[y * W + x] = fortran ? raw[x * H + y] : raw[y * W + x];
    return { H: H, W: W, data: d };
  }
  function applyUpload() {
    var u = pg.upload, a = u.arr, n = a.H * a.W, near = Number($('#pg-near').value) || 1.2, far = Number($('#pg-far').value) || 4.8, inv = $('#pg-invert').checked;
    var d = new Float32Array(n), lo = Infinity, hi = -Infinity, i, note;
    for (i = 0; i < n; i++) { var v = a.data[i]; if (v === v && isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    var metres = u.kind === 'npy' && lo >= 0 && hi > 0 && hi <= SPARC.DEPTH_MAX;   // plausible metric depth
    var mm = u.kind === 'npy' && !metres && lo >= 0 && hi > 6 && hi <= 6000;                 // plausible millimetres
    if ((metres || mm) && !$('#pg-npy-normalize').checked) {
      var sc = mm ? 1e-3 : 1;
      for (i = 0; i < n; i++) d[i] = a.data[i] > 0 ? a.data[i] * sc : NaN;
      note = mm ? 'values read as millimetres' : 'values read as metres';
    } else {
      for (i = 0; i < n; i++) { var t = hi > lo ? (a.data[i] - lo) / (hi - lo) : 0.5; if (inv) t = 1 - t; d[i] = near + t * (far - near); }
      note = 'mapped to ' + near + '\u2013' + far + ' m (' + (inv ? 'bright = near' : 'bright = far') + ')';
    }
    for (i = 0; i < n; i++) if (d[i] === d[i]) d[i] = Math.min(Math.max(d[i], 0.05), SPARC.DEPTH_MAX - 0.05);
    var t2 = targetSize(a.H, a.W);
    var guide = null;
    if (u.kind === 'image') guide = resample(a.data, a.H, a.W, t2.h, t2.w);
    setInput({ H: t2.h, W: t2.w, depth: resample(d, a.H, a.W, t2.h, t2.w), refl: null, guide: guide }, u.name + ' (' + note + ')');
  }
  function setInput(inp, label) {
    pg.input = inp; pg.label = label;
    $('#pg-input-label').textContent = label + ', ' + inp.W + ' \u00d7 ' + inp.H + ' px';
    var r = depthRangeOf(inp.depth);
    pg.range = r;
    paint($('#pg-c-gt'), inp.depth, inp.H, inp.W, 'viridis', r[0], r[1]);
    var cb = $('#pg-cbar'); cb.innerHTML = '';
    cb.appendChild(colorbar('viridis', r[0], r[1], niceTicks(r[0], r[1], 5), 'Depth (m), shared by all depth maps here'));
    $('#pg-out').style.display = 'none';
  }
  function depthRangeOf(d) {
    var lo = Infinity, hi = -Infinity;
    for (var i = 0; i < d.length; i++) { var v = d[i]; if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    if (!isFinite(lo)) return [0, 6];
    lo = Math.floor(lo * 2) / 2; hi = Math.ceil(hi * 2) / 2; if (hi - lo < 0.5) hi = lo + 0.5;
    return [lo, hi];
  }
  function paint(canvas, vals, H, W, cmap, a, b) {
    canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext('2d'), img = ctx.createImageData(W, H);
    SPARC.colorize(vals, H * W, cmap, a, b, img);
    ctx.putImageData(img, 0, 0);
  }
  function runPlayground() {
    if (!pg.ready || !pg.input) { setStatus('error', pg.input ? 'Still loading the learned transform\u2026' : 'Choose or upload an input first.'); return; }
    var inp = pg.input, n = inp.H * inp.W;
    var guide = inp.guide || inp.refl;
    if (!guide) {   // depth-only input: use normalised depth as the guide image
      guide = new Float32Array(n); var r = pg.range;
      for (var i = 0; i < n; i++) guide[i] = inp.depth[i] === inp.depth[i] ? (inp.depth[i] - r[0]) / (r[1] - r[0]) : 0;
    }
    $('#pg-run').disabled = true;
    setStatus('running', 'Starting\u2026', 0);
    pg.worker.postMessage({ type: 'run', p: { H: inp.H, W: inp.W, depth: Float32Array.from(inp.depth), refl: inp.refl ? Float32Array.from(inp.refl) : null,
      guide: Float32Array.from(guide), S: pg.S, eta: pg.eta, rho: pg.rho, sampling: $('#pg-sampling').value, seed: Number($('#pg-seed').value) || 1 } });
  }
  function renderPlaygroundResult() {
    var m = pg.result, inp = pg.input, r = pg.range;
    $('#pg-out').style.display = '';
    var mc = $('#pg-c-mask'); mc.width = inp.W; mc.height = inp.H;
    var ctx = mc.getContext('2d'), img = ctx.createImageData(inp.W, inp.H);
    for (var i = 0; i < inp.W * inp.H; i++) { var v = m.mask[i] ? 255 : 24; img.data[4 * i] = img.data[4 * i + 1] = img.data[4 * i + 2] = v; img.data[4 * i + 3] = 255; }
    ctx.putImageData(img, 0, 0);
    var meth = m.methods[pg.show];
    paint($('#pg-c-rec'), meth.depth, inp.H, inp.W, 'viridis', r[0], r[1]);
    paint($('#pg-c-err'), meth.err, inp.H, inp.W, 'magma', 0, ERR_MAX);
    var name = PG_METHODS.filter(function (x) { return x.k === pg.show; })[0].name;
    $('#pg-rec-label').textContent = 'Reconstruction: ' + name;
    var ce = $('#pg-ecbar'); ce.innerHTML = ''; ce.appendChild(colorbar('magma', 0, ERR_MAX, [0, 0.1, 0.2, 0.3, 0.4, 0.5], 'Absolute depth error (m)'));
    var box = $('#pg-results'); box.innerHTML = '';
    var t = el('table', { class: 'table is-narrow is-hoverable paper-table pg-table' });
    t.appendChild(el('thead', {}, [el('tr', {}, [el('th', { text: 'Temporal representation + decoder' }), el('th', { class: 'num', text: 'RMSE (m)' }), el('th', { class: 'num', text: 'MAE (m)' }), el('th', { class: 'num', text: 'Scalars / px' }),
      el('th', { class: 'num', text: 'Bits / px' }), el('th', { class: 'num', text: 'Total ratio (scalars)' }), el('th', { class: 'num', text: 'Total ratio (bits)' })])]));
    var tb = el('tbody'), best = Infinity;
    PG_METHODS.forEach(function (p) { if (p.k !== 'frh') best = Math.min(best, m.methods[p.k].rmse); });
    var rho = Math.min(1, pg.rho);
    PG_METHODS.forEach(function (p) {
      var q = m.methods[p.k];
      var tr = el('tr', { class: (p.k === pg.show ? 'is-selected-row' : ''), tabindex: 0, role: 'button', title: 'Show this reconstruction' }, [
        el('th', {}, [p.name, el('br'), el('small', { text: p.note })]),
        el('td', { class: 'num' + (p.k !== 'frh' && q.rmse === best ? ' best' : ''), text: q.rmse.toFixed(4) }),
        el('td', { class: 'num', text: q.mae.toFixed(4) }),
        el('td', { class: 'num', text: String(p.scalars) }), el('td', { class: 'num', text: String(p.bits) }),
        el('td', { class: 'num', text: (1024 / (p.scalars * rho)).toFixed(0) + '\u00d7' }),
        el('td', { class: 'num', text: (8192 / (p.bits * rho)).toFixed(0) + '\u00d7' })]);
      function pick() { pg.show = p.k; renderPlaygroundResult(); }
      tr.addEventListener('click', pick);
      tr.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); } });
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    box.appendChild(el('div', { class: 'table-scroll' }, [t]));
    box.appendChild(el('p', { class: 'm-note', text: 'Click a row to display it. Bold = lowest RMSE among the compressed representations. Ratios are relative to an 8-bit, 1024-bin histogram at every pixel; bit counts follow the paper\u2019s supplement (STC: 4 \u00d7 16-bit coefficients + 4 \u00d7 7-bit indices; fixed bases: 8 \u00d7 16 bits). ' +
      (pg.rho < 1 ? 'Unmeasured pixels are filled with the nearest measured pixel\u2019s depth.' : '') }));
  }

  // ================================================================================== boot
  function boot() {
    Promise.all([
      fetch(DATA + 'scenes.json').then(function (r) { return r.json(); }),
      fetch(DATA + 'paper_tables.json').then(function (r) { return r.json(); }),
      fetch(DATA + 'stc_W_eff_79x1024.f32').then(function (r) { return r.arrayBuffer(); })
    ]).then(function (r) {
      st.scenes = r[0]; st.tables = r[1]; st.W = new Float32Array(r[2]);
      SPARC.initSTC(st.W, 79);
      buildExplorerControls(); bindStage();
      buildRDControls(); renderRD();
      $('#rd-log').addEventListener('change', function (e) { rd.log = e.target.checked; renderRD(); });
      $('#probe-full').addEventListener('change', function (e) { st.histFull = e.target.checked; if (st.probe) getScene(curScene()).then(renderProbe); });
      $('#probe-resample').addEventListener('click', function () { st.resample++; if (st.probe) getScene(curScene()).then(renderProbe); });
      renderPaperTables();
      initPlayground();
      return renderExplorer();
    }).then(function () { window.__sparcReady = true; })
      .catch(function (err) {
        console.error(err);
        ['#ex-metrics', '#rd-chart'].forEach(function (s) { var e = $(s); if (e) e.textContent = 'Interactive content failed to load: ' + err.message; });
      });
  }
  var resizeT = null, lastW = window.innerWidth;
  window.addEventListener('resize', function () {
    if (Math.abs(window.innerWidth - lastW) < 40) return;
    lastW = window.innerWidth;
    clearTimeout(resizeT);
    resizeT = setTimeout(function () {
      if (!st.tables) return;
      renderRD();
      if (st.probe) getScene(curScene()).then(renderProbe);
    }, 200);
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
