/* SPARC — live demos on the paper's EventScape test scenes.
 *
 *  #sdemo  sampling lab (Method section): RGB guide / importance map and the sampling mask.
 *  #sgen   interactive session (Results section): one frame from each of the 10 CARLA test sequences
 *          (static/data/test_scenes.js) + method + rho + (S, B) -> photons at the measured pixels -> s = 4 value-index
 *          pairs (recon-worker.js) -> sparseSPADnet in the browser (onnxruntime-web, WebGPU with a CPU fallback).
 *          One released network per rho in {0.125, 0.25, 0.5, 1.0}: static/models/sparc_rho*_w16.onnx (see README there).
 *
 * Masks (drawn in the browser, same rules as generate_mask.py):
 *   uniform        SPARC.uniformMask
 *   texture-aware  same algorithm as SPARC.textureMask on the grayscale reflectance, I_tex cached per scene
 *   object-aware   _build_object_mask: K_roi = round(K * clip(2.5 a, 0.30, 0.75)) on a Halton sequence clipped to
 *                  the YOLOv11n boxes (conf 0.70, precomputed; centre crop when nothing is detected), the rest
 *                  uniformly at random outside the boxes.
 * Scene data ships as data: URIs (static/data/sampling_scenes.js for the lab, static/data/test_scenes.js for the session)
 * so the masks also work from file://.
 */
(function () {
  'use strict';
  if (!document.getElementById('sdemo') && !document.getElementById('sgen')) return;

  var SCALE = 2;                          // mask canvas drawn at 2x so each sample is a crisp 2x2 dot
  var BOX = '#00e640';
  var DEPTH_MAX = 6;                      // network output is depth / 6 m
  var FLUX = { '10,4': [10, 4], '20,20': [20, 20], '15,150': [15, 150], '10,1000': [10, 1000] };
  var scenes = [], testScenes = [], cache = {};

  // ---------------------------------------------------------------- masks
  function halton(i, b) { var f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; }
  function haltonFill(m, K, H, W, rnd) {             // texture mode: space-filling remainder (generate_mask.py)
    var N = H * W, ngen = Math.min(K * 6, N * 2), seen = new Uint8Array(N), added = 0, i;
    for (i = 1; i <= ngen && added < K; i++) {
      var lin = Math.min(Math.floor(halton(i, 3) * H), H - 1) * W + Math.min(Math.floor(halton(i, 2) * W), W - 1);
      if (seen[lin]) continue; seen[lin] = 1;
      if (m[lin]) continue;
      m[lin] = 1; added++;
    }
    if (added < K) {
      var avail = []; for (i = 0; i < N; i++) if (!m[i]) avail.push(i);
      for (i = 0; i < K - added && avail.length; i++) { var j = Math.floor(rnd() * avail.length); m[avail[j]] = 1; avail[j] = avail[avail.length - 1]; avail.pop(); }
    }
  }
  function pickRandom(m, pool, K, rnd) {               // K distinct entries of pool, uniformly at random
    var a = Int32Array.from(pool), n = Math.min(K, a.length), i;
    for (i = 0; i < n; i++) { var j = i + Math.floor(rnd() * (a.length - i)); var t = a[i]; a[i] = a[j]; a[j] = t; m[a[i]] = 1; }
  }
  function budget(N, rho) { return Math.max(1, Math.round(rho * N)); }

  function textureMask(sc, rho, rnd) {               // == SPARC.textureMask with cached importance
    var H = sc.H, W = sc.W, N = H * W, K = budget(N, rho), Wt = sc.imp, tot = sc.impTot, i;
    var impRatio = Math.min(Math.max(sc.nimp / K, 0.30), 0.75);
    var Kimp = Math.floor(K * impRatio), keys = new Float64Array(N), order = new Int32Array(N);
    for (i = 0; i < N; i++) { keys[i] = Math.log(rnd() || 1e-300) / (Wt[i] / tot); order[i] = i; }
    order.sort(function (a, b) { return keys[b] - keys[a]; });
    var m = new Uint8Array(N);
    for (i = 0; i < Kimp; i++) m[order[i]] = 1;
    haltonFill(m, K - Kimp, H, W, rnd);
    return m;
  }
  function objectMask(sc, rho, rnd) {                // == generate_mask._build_object_mask
    var H = sc.H, W = sc.W, N = H * W, K = budget(N, rho), inBox = sc.inBox, i;
    var frac = Math.min(Math.max(2.5 * sc.inside.length / N, 0.30), 0.75);
    var Kroi = Math.round(K * frac), Kbg = K - Kroi, m = new Uint8Array(N);
    if (Kroi > 0 && sc.inside.length) {
      var want = Math.min(Kroi, sc.inside.length), ngen = Math.min(want * 8, N * 4), seen = new Uint8Array(N), got = 0;
      for (i = 1; i <= ngen && got < want; i++) {
        var lin = Math.min(Math.floor(halton(i, 3) * H), H - 1) * W + Math.min(Math.floor(halton(i, 2) * W), W - 1);
        if (seen[lin]) continue; seen[lin] = 1;
        if (!inBox[lin]) continue;
        m[lin] = 1; got++;
      }
      if (got < want) { var rest = []; for (i = 0; i < sc.inside.length; i++) if (!m[sc.inside[i]]) rest.push(sc.inside[i]); pickRandom(m, rest, want - got, rnd); }
    }
    if (Kbg > 0) pickRandom(m, sc.outside, Kbg, rnd);
    return m;
  }
  function makeMask(sc, method, rho, seed) {
    if (rho >= 1) return new Uint8Array(sc.H * sc.W).fill(1);   // full budget: every pixel, whatever the method
    var rnd = SPARC.makeRng(1 + sc.idx * 7919 + seed * 104729 + Math.round(rho * 1e4));
    return method === 'texture' ? textureMask(sc, rho, rnd)
         : method === 'object' ? objectMask(sc, rho, rnd)
         : SPARC.uniformMask(sc.H, sc.W, rho, rnd);
  }

  // ---------------------------------------------------------------- scene prep (shared)
  function loadImage(src) {
    return new Promise(function (res, rej) { var im = new Image(); im.onload = function () { res(im); }; im.onerror = rej; im.src = src; });
  }
  function grayPixels(im, W, H) {
    var c = document.createElement('canvas'); c.width = W; c.height = H;
    var g = c.getContext('2d'); g.drawImage(im, 0, 0, W, H);
    var px = g.getImageData(0, 0, W, H).data, out = new Uint8Array(W * H);
    for (var k = 0; k < out.length; k++) out[k] = px[4 * k];
    return out;
  }
  function prepScene(i, list) {
    list = list || scenes;
    var key = (list === scenes ? 's' : 't') + i;
    if (cache[key]) return cache[key];
    var d = list[i];
    return (cache[key] = Promise.all([loadImage(d.rgb), loadImage(d.refl), loadImage(d.depth)]).then(function (ims) {
      var W = d.W, H = d.H, N = W * H, k;
      var r8 = grayPixels(ims[1], W, H), d8 = grayPixels(ims[2], W, H);
      var refl = new Float32Array(N), depth = new Float32Array(N), L = new Float64Array(N);
      for (k = 0; k < N; k++) { refl[k] = r8[k] / 255; L[k] = refl[k]; depth[k] = 1.2 + (d8[k] / 255) * (4.8 - 1.2); }
      var imp = SPARC.textureImportance(L, H, W), tot = 0;
      for (k = 0; k < N; k++) tot += imp[k];
      var sorted = Float64Array.from(imp).sort().reverse(), cum = 0, nimp = 0;
      for (k = 0; k < N; k++) { cum += sorted[k] / tot; if (cum >= 0.5) { nimp = k; break; } }
      var inBox = new Uint8Array(N), inside = [], outside = [];
      var boxes = d.boxes.length ? d.boxes                // no detection -> centre crop, as _build_object_mask does
        : [[Math.floor(W / 4), Math.floor(H / 4), Math.floor(3 * W / 4), Math.floor(3 * H / 4), 'centre crop']];
      boxes.forEach(function (b) {                    // int(clip(.)), [y1:y2, x1:x2) as in _build_object_mask
        var x1 = Math.trunc(Math.min(Math.max(b[0], 0), W - 1)), y1 = Math.trunc(Math.min(Math.max(b[1], 0), H - 1));
        var x2 = Math.trunc(Math.min(Math.max(b[2], 0), W - 1)), y2 = Math.trunc(Math.min(Math.max(b[3], 0), H - 1));
        for (var y = y1; y < y2; y++) for (var x = x1; x < x2; x++) inBox[y * W + x] = 1;
      });
      for (k = 0; k < N; k++) (inBox[k] ? inside : outside).push(k);
      var lo = Infinity, hi = -Infinity;
      for (k = 0; k < N; k++) { if (imp[k] < lo) lo = imp[k]; if (imp[k] > hi) hi = imp[k]; }
      return { idx: i, img: ims[0], W: W, H: H, imp: imp, impTot: tot, impLo: lo, impHi: hi, nimp: Math.max(nimp + 1, 1),
               inBox: inBox, inside: inside, outside: outside, boxes: boxes, name: d.name, refl: refl, depth: depth };
    }));
  }

  // ---------------------------------------------------------------- shared UI helpers
  function segs(root, st, id, key, cast, onChange) {
    var g = root.querySelector(id);
    function sync() { g.querySelectorAll('.seg').forEach(function (b) { var on = cast(b.dataset.v) === st[key]; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on); }); }
    g.addEventListener('click', function (e) { var b = e.target.closest('.seg'); if (!b) return; st[key] = cast(b.dataset.v); sync(); onChange(); });
    sync();
  }
  function scenePicker(root, id, st, onChange, only, list) {   // only: optional list of scene ids to offer
    var bar = root.querySelector(id);
    (list || scenes).forEach(function (s, i) {
      if (only && only.indexOf(s.id) < 0) return;
      var b = document.createElement('button'); b.dataset.i = i; b.type = 'button'; b.className = 'td-scene'; b.title = s.name; b.setAttribute('aria-label', s.name);
      var im = document.createElement('img'); im.src = s.rgb; im.alt = ''; b.appendChild(im);
      b.addEventListener('click', function () { st.scene = i; bar.querySelectorAll('.td-scene').forEach(function (x, j) { var on = +x.dataset.i === i; x.classList.toggle('is-on', on); x.setAttribute('aria-pressed', on); }); onChange(); });
      if (i === st.scene) { b.classList.add('is-on'); b.setAttribute('aria-pressed', 'true'); }
      bar.appendChild(b);
    });
  }

  // ---------------------------------------------------------------- sampling lab (Method section)
  function initLab(root) {
    var st = { scene: 0, method: 'texture', rho: 0.125, view: 'rgb', seed: 0 }, pending = false;
    var $ = function (s) { return root.querySelector(s); };
    var cvL = $('#sd-left'), cvM = $('#sd-mask'), stats = $('#sd-status');

    function drawLeft(sc) {
      var W = sc.W, H = sc.H, g = cvL.getContext('2d');
      cvL.width = W * SCALE; cvL.height = H * SCALE;
      if (st.view === 'rgb') {
        g.imageSmoothingQuality = 'high'; g.drawImage(sc.img, 0, 0, cvL.width, cvL.height);
      } else {
        var c = document.createElement('canvas'); c.width = W; c.height = H;
        var cg = c.getContext('2d'), id = cg.createImageData(W, H), N = W * H, vals = new Float32Array(N), k;
        if (st.method === 'texture') for (k = 0; k < N; k++) vals[k] = Math.sqrt((sc.imp[k] - sc.impLo) / (sc.impHi - sc.impLo || 1));  // sqrt stretch for display only
        else if (st.method === 'object') for (k = 0; k < N; k++) vals[k] = sc.inBox[k];
        else for (k = 0; k < N; k++) vals[k] = 0.5;
        SPARC.colorize(vals, N, 'magma', 0, 1, id);
        cg.putImageData(id, 0, 0);
        g.imageSmoothingEnabled = false; g.drawImage(c, 0, 0, cvL.width, cvL.height);
      }
      if (st.method === 'object') {
        g.lineWidth = 2 * SCALE; g.strokeStyle = BOX;
        sc.boxes.forEach(function (b) { g.strokeRect(b[0] * SCALE, b[1] * SCALE, (b[2] - b[0]) * SCALE, (b[3] - b[1]) * SCALE); });
      }
      cvL.setAttribute('aria-label', (st.view === 'rgb' ? 'RGB guide' : 'Importance map') + ', ' + sc.name);
    }
    function drawMask(sc, m) {
      var W = sc.W, H = sc.H, g = cvM.getContext('2d');
      cvM.width = W * SCALE; cvM.height = H * SCALE;
      var id = g.createImageData(cvM.width, cvM.height), d = id.data, CW = cvM.width, x, y, k, v, dy, dx;
      for (k = 0; k < d.length; k += 4) { d[k] = d[k + 1] = d[k + 2] = 18; d[k + 3] = 255; }
      for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
        if (!m[y * W + x]) continue;
        for (dy = 0; dy < SCALE; dy++) for (dx = 0; dx < SCALE; dx++) { v = 4 * ((y * SCALE + dy) * CW + x * SCALE + dx); d[v] = d[v + 1] = d[v + 2] = 255; }
      }
      g.putImageData(id, 0, 0);
      cvM.setAttribute('aria-label', 'Sampling mask, ' + st.method + ', rho ' + st.rho.toFixed(3));
    }
    function render() {
      pending = false;
      prepScene(st.scene).then(function (sc) {
        drawLeft(sc); drawMask(sc, makeMask(sc, st.method, st.rho, st.seed)); stats.hidden = true;
      }).catch(function (e) { stats.hidden = false; stats.textContent = 'Could not draw the mask: ' + e; });
    }
    function request() { if (!pending) { pending = true; requestAnimationFrame(render); } }

    // Sampling lab: five different EventScape test scenes (the Results generator keeps all 15 frames).
    var LAB = ['01_055_0150', '01_212_0020', '02_050_0030', '03_091_0210', '03_231_0035'];
    st.scene = Math.max(0, scenes.map(function (s) { return s.id; }).indexOf(LAB[0]));
    scenePicker(root, '#sd-scenes', st, request, LAB);
    segs(root, st, '#sd-method', 'method', String, request);
    segs(root, st, '#sd-view', 'view', String, request);
    segs(root, st, '#sd-rho', 'rho', Number, request);
    $('#sd-resample').addEventListener('click', function () { st.seed++; request(); });
    request();
    return { state: st };
  }

  // ---------------------------------------------------------------- live generator (Explorer section)
  function initGen(root) {
    var st = { scene: 0, method: 'texture', rho: 0.25, S: 20, B: 20, noise: 0, out: 'sparc', on: false };
    var $ = function (s) { return root.querySelector(s); };
    var BASE = new URL('./static/', document.baseURI).href;
    var ort = null, worker = null, sessions = {}, backend = null, ready = null;
    var latest = 0, busy = false, queued = null, last = null, doneId = 0;
    var cvD = $('#sg-depth'), cvR = $('#sg-refl'), info = $('#sg-info'), metrics = $('#sg-metrics');

    function say(t) { info.hidden = !t; info.textContent = t || ''; }
    var MODEL = { 0.125: '0125', 0.25: '025', 0.5: '05', 1: '1' };   // one released network per rho
    function modelKey(rho) { return MODEL[rho]; }
    function rhoText(key) { for (var r in MODEL) if (MODEL[r] === key) return String(r); return key; }

    function loadRuntime() {
      if (ready) return ready;
      ready = (async function () {
        say('Loading the ONNX runtime…');
        ort = await import(BASE + 'vendor/ort/ort.webgpu.bundle.min.js');
        ort.env.wasm.numThreads = 1;
        // without WebGPU the CPU backend runs ~20 s: keep it off the main thread so the page stays responsive
        var forced = new URLSearchParams(location.search).get('sdep');
        if (forced === 'wasm' || (!forced && !navigator.gpu)) ort.env.wasm.proxy = true;
        ort.env.wasm.wasmPaths = { mjs: BASE + 'vendor/ort/ort-wasm-simd-threaded.asyncify.js', wasm: BASE + 'vendor/ort/ort-wasm-simd-threaded.asyncify.wasm' };
        var W = await (await fetch(BASE + 'data/stc_W_eff_79x1024.f32')).arrayBuffer();
        worker = new Worker(BASE + 'js/recon-worker.js');
        await new Promise(function (res, rej) {
          worker.onmessage = function (e) { if (e.data.type === 'ready') res(); };
          worker.onerror = function (e) { rej(new Error(e.message || 'worker failed')); };
          worker.postMessage({ type: 'init', W: W }, [W]);
        });
      })();
      ready.catch(function () { ready = null; });
      return ready;
    }
    async function session(key) {
      if (sessions[key]) return sessions[key];
      say('Downloading sparseSPADnet (ρ = ' + rhoText(key) + ' network, 8 MB)…');
      var bytes = await (await fetch(BASE + 'models/sparc_rho' + key + '_w16.onnx')).arrayBuffer();
      var force = new URLSearchParams(location.search).get('sdep');
      var eps = force ? [force] : (navigator.gpu ? ['webgpu', 'wasm'] : ['wasm']), err = null;
      for (var i = 0; i < eps.length; i++) {
        try { sessions[key] = await ort.InferenceSession.create(bytes, { executionProviders: [eps[i]] }); backend = eps[i]; return sessions[key]; }
        catch (e) { err = e; }
      }
      throw err;
    }
    function simulate(job) {
      return new Promise(function (res, rej) {
        worker.onmessage = function (e) { if (e.data.id !== job.id) return; if (e.data.type === 'error') rej(new Error(e.data.message)); else res(e.data); };
        worker.postMessage({ type: 'run', id: job.id, H: job.sc.H, W: job.sc.W, mask: job.m, depth: job.sc.depth, refl: job.sc.refl,
                             S: job.S, eta: job.eta, seed: job.seed });
      });
    }
    async function run(job) {
      busy = true;
      try {
        await loadRuntime();
        var sc = job.sc = await prepScene(job.scene, testScenes);
        job.m = makeMask(sc, job.method, job.rho, 0);
        var key = modelKey(job.rho), sess = await session(key);
        if (job.id !== latest) return;
        say('Simulating photons and compressing each measured pixel to s = 4 value–index pairs…');
        var enc = await simulate(job);
        if (job.id !== latest) return;
        say(backend === 'webgpu' ? 'Running sparseSPADnet on the GPU…' : 'Running sparseSPADnet on the CPU (no WebGPU in this browser): about 20 s…');
        await new Promise(function (r) { setTimeout(r, 30); });
        var H = sc.H, W = sc.W, n = 4 * H * W, idx64 = new BigInt64Array(n);
        for (var i = 0; i < n; i++) idx64[i] = BigInt(enc.idx[i]);
        var t0 = performance.now();
        var out = await sess.run({ atom_vals: new ort.Tensor('float32', enc.vals, [1, 4, H, W]), atom_idx: new ort.Tensor('int64', idx64, [1, 4, H, W]) });
        var ms = performance.now() - t0;
        last = { sc: sc, depth: out.depth.data, refl: out.refl.data, key: key, ms: ms, ph: enc.photonsPerPixel,
                 mask: job.m, method: job.method, rho: job.rho, S: job.S, B: job.eta };
        if (job.id === latest) { doneId = job.id; say(''); draw(); }
      } catch (e) {
        say('sparseSPADnet could not run here: ' + (e && e.message || e));
      } finally {
        busy = false;
        if (queued) { var q = queued; queued = null; run(q); }
      }
    }
    function generate() {
      var job = { id: ++latest, scene: st.scene, method: st.method, rho: st.rho, S: st.S, eta: st.B,
                  seed: 1000 + st.scene * 31 + st.noise * 7919 };
      if (busy) queued = job; else run(job);
    }
    function paint(cv, vals, W, H, cmap, vmax, mask) {
      cv.width = W; cv.height = H;
      var g = cv.getContext('2d'), id = g.createImageData(W, H), d = id.data;
      SPARC.colorize(vals, W * H, cmap, 0, vmax, id);
      if (mask) for (var k = 0; k < W * H; k++) if (!mask[k]) { d[4 * k] = d[4 * k + 1] = d[4 * k + 2] = 18; }
      g.putImageData(id, 0, 0);
    }
    var LABEL = { sparc: 'Reconstructed', meas: 'Measured pixels only, ground-truth', gt: 'Ground-truth' };
    function draw() {
      if (!last) return;
      var sc = last.sc, W = sc.W, H = sc.H, N = W * H, k, se = 0, sr = 0, dm = new Float32Array(N), rf = new Float32Array(N);
      for (k = 0; k < N; k++) {
        dm[k] = last.depth[k] * DEPTH_MAX; rf[k] = Math.min(Math.max(last.refl[k], 0), 1);
        se += (dm[k] - sc.depth[k]) * (dm[k] - sc.depth[k]); sr += (rf[k] - sc.refl[k]) * (rf[k] - sc.refl[k]);
      }
      var o = st.out, mk = o === 'meas' ? last.mask : null;
      paint(cvD, o === 'sparc' ? dm : sc.depth, W, H, 'viridis', DEPTH_MAX, mk);
      paint(cvR, o === 'sparc' ? rf : sc.refl, W, H, 'gray', 1, mk);
      cvD.setAttribute('aria-label', LABEL[o] + ' depth, ' + sc.name);
      cvR.setAttribute('aria-label', LABEL[o] + ' reflectivity, ' + sc.name);
      metrics.innerHTML = '<span>Depth RMSE <b>' + Math.sqrt(se / N).toFixed(3) + '&nbsp;m</b></span>' +
        '<span>Reflectivity PSNR <b>' + (10 * Math.log10(1 / (sr / N))).toFixed(1) + '&nbsp;dB</b></span>' +
        '<span>' + last.method + ', ρ&nbsp;=&nbsp;' + last.rho + ', (S,&nbsp;B)&nbsp;=&nbsp;(' + last.S + ',&nbsp;' + last.B + ')</span>' +
        '<span>' + sc.name + ' &middot; ρ&nbsp;=&nbsp;' + rhoText(last.key) + ' network &middot; ' +
        (backend === 'webgpu' ? 'WebGPU' : 'CPU') + ' &middot; ' + (last.ms / 1000).toFixed(2) + '&nbsp;s</span>';
      root.classList.add('has-out');
    }
    function start() {
      if (location.protocol === 'file:') {
        say('The network needs the page served over http (browsers block loading it from a file). In the site folder run ' +
            '"python -m http.server 8000" and open http://localhost:8000.');
        return;
      }
      if (st.on && last) st.noise++;                  // pressing Generate again draws new photons
      st.on = true; root.classList.add('is-on');
      generate();
    }
    function changed() {                              // live update when it is fast (WebGPU), else ask for Generate
      if (!st.on) return;
      if (backend === 'webgpu' && last) generate(); else if (!busy) say('Settings changed: press Generate output to update.');
    }

    scenePicker(root, '#sg-scenes', st, changed, null, testScenes);
    segs(root, st, '#sg-method', 'method', String, changed);
    segs(root, st, '#sg-rho', 'rho', Number, changed);
    var sS = $('#sg-S'), sB = $('#sg-B'), oS = $('#sg-S-out'), oB = $('#sg-B-out'), fx = $('#sg-flux');
    function bFrom(v) { var b = Math.pow(10, v); return b < 10 ? Math.round(b * 10) / 10 : Math.round(b); }
    function syncFlux() {
      var v = parseFloat(sB.value);
      st.S = parseFloat(sS.value); st.B = bFrom(v);
      for (var key in FLUX) if (Math.abs(Math.log10(FLUX[key][1]) - v) < 0.006) st.B = FLUX[key][1];   // slider step 0.01: 10^2.18 = 151, not 150
      oS.textContent = st.S; oB.textContent = st.B;
      fx.querySelectorAll('.seg').forEach(function (b) {
        var f = FLUX[b.dataset.v], on = f[0] === st.S && f[1] === st.B; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on);
      });
    }
    sS.addEventListener('input', function () { syncFlux(); changed(); });
    sB.addEventListener('input', function () { syncFlux(); changed(); });
    fx.addEventListener('click', function (e) {
      var b = e.target.closest('.seg'); if (!b) return; var f = FLUX[b.dataset.v];
      sS.value = f[0]; sB.value = Math.log10(f[1]); syncFlux(); changed();
    });
    syncFlux();
    segs(root, st, '#sg-out', 'out', String, draw);
    $('#sg-run').addEventListener('click', start);
    return { state: st, recon: { state: function () { return { backend: backend, last: last, busy: busy, latest: latest, doneId: doneId }; } } };
  }

  // ---------------------------------------------------------------- boot
  function fail(msg) {
    var s = document.getElementById('sd-status'); if (s) { s.hidden = false; s.textContent = msg; }
    var i = document.getElementById('sg-info'); if (i) { i.hidden = false; i.textContent = msg; }
  }
  function init() {
    scenes = window.SPARC_SAMPLING_SCENES || [];
    testScenes = window.SPARC_TEST_SCENES || [];
    if (!window.SPARC) return fail('Scene data did not load.');
    var lab = document.getElementById('sdemo'), gen = document.getElementById('sgen');
    window.SPARCSpatialDemo = {};
    if (lab && scenes.length) window.SPARCSpatialDemo.lab = initLab(lab);
    if (gen && testScenes.length) { var g = initGen(gen); window.SPARCSpatialDemo.gen = g; window.SPARCSpatialDemo.recon = g.recon; }
    if ((lab && !scenes.length) || (gen && !testScenes.length)) fail('Scene data did not load.');
  }
  // data files are injected with <script> tags so they also work from file://
  function load(src, ready) {
    if (ready()) return Promise.resolve();
    return new Promise(function (res) {
      var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = res;   // init() reports what is missing
      document.head.appendChild(s);
    });
  }
  function boot() {
    Promise.all([
      document.getElementById('sdemo') ? load('./static/data/sampling_scenes.js', function () { return window.SPARC_SAMPLING_SCENES; }) : null,
      document.getElementById('sgen') ? load('./static/data/test_scenes.js', function () { return window.SPARC_TEST_SCENES; }) : null
    ]).then(init);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
