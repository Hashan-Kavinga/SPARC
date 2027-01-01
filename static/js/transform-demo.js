/*
 * SPARC project page -- "Temporal compression via a learned sparsifying transform", pixel lab.
 *
 * Pick a pixel in an EventScape scene: its depth sets the time of flight and its reflectivity the signal and
 * background. The pixel is simulated photon by photon under three detector regimes (low-flux, free-running dead
 * time T_d, synchronous pile-up), coded with each regime's learned W_eff (top-s) and with top-s Fourier/Hadamard.
 *
 * Physics follows the paper's transform-learning code (signal_generator.py, draw_figures.py):
 *   T_r = 40 ns, 1024 bins of 39.0625 ps, Gaussian pulse sigma = 0.27 ns, T_d = 22 ns,
 *   lambda(t) = S N(t; tau, sigma) + B / T_r.
 * Ground truth: low-flux = lambda normalised; dead time = stationary distribution of the T_d
 * transition matrix (power iteration, O(N) per step, matches scipy eigs to 1e-12); pile-up = row
 * (nTr-1-nTd) of that matrix.  Reconstruction y^ = max(W^+ T_s(W y), 0) as in the paper's figures.
 */
(function () {
  'use strict';

  var N = 1024, TR = 40, TBIN = TR / N, SIGP = 0.27, TD = 22;
  var NTD = Math.floor((TD % TR) / TBIN);
  var MM_PER_NS = 149.896229;                        // c / 2 in mm per ns
  var SIG_B = SIGP / TBIN, MF_R = 30;
  var COL = { gt: '#D4761C', ours: '#2F62B8', fourier: '#2A9D8F', hadamard: '#9A5BC0',
              hist: '#BDB5AA', rest: '#D9D2C7', grid: '#EEE8DF', axis: '#8A837A', text: '#4B4640' };
  var DICT = {
    lowflux:  { 4: 'eff_79' },
    deadtime: { 4: 'deadtime_s4_97' },
    pileup:   { 4: 'pileup_s4_87' }
  };
  var cache = {};

  // ---------------------------------------------------------------- numerics
  function gaussRng(rnd) {
    var spare = null;
    return function () {
      if (spare !== null) { var v = spare; spare = null; return v; }
      var u = 0, w = 0;
      while (u === 0) u = rnd();
      w = rnd();
      var r = Math.sqrt(-2 * Math.log(u));
      spare = r * Math.sin(2 * Math.PI * w);
      return r * Math.cos(2 * Math.PI * w);
    };
  }

  function lambdaOf(S, B, tau) {
    var lam = new Float64Array(N), a = S / (Math.sqrt(2 * Math.PI) * SIGP);
    for (var j = 0; j < N; j++) { var z = ((j + 0.5) * TBIN - tau) / SIGP; lam[j] = a * Math.exp(-0.5 * z * z) + B / TR; }
    return lam;
  }

  // Ground-truth detection PDF over bins (sums to 1)
  function groundTruth(regime, lam) {
    var p = new Float64Array(N), j, s = 0;
    if (regime === 'lowflux') {
      for (j = 0; j < N; j++) s += lam[j];
      for (j = 0; j < N; j++) p[j] = lam[j] / s;
      return p;
    }
    var I = new Float64Array(N), a = new Float64Array(N), acc = 0;
    for (j = 0; j < N; j++) { acc += lam[j] * TBIN; I[j] = acc; }
    var L = acc, eL = Math.exp(-L);
    for (j = 0; j < N; j++) a[j] = lam[j] * Math.exp(-I[j]);
    if (regime === 'pileup') {                       // row nTr-1-nTd: lambda_j exp(-Lambda(ref -> j)), ref = last bin
      for (j = 0; j < N - 1; j++) { p[j] = a[j]; s += p[j]; }
      p[N - 1] = a[N - 1] * eL; s += p[N - 1];
      for (j = 0; j < N; j++) p[j] /= s;
      return p;
    }
    // dead time: T[i,j] = a_j g_ij / D_i, g = e^-L if j <= c_i else 1, c_i = (i + nTd) mod N
    var P = new Float64Array(N); acc = 0;
    for (j = 0; j < N; j++) { acc += a[j]; P[j] = acc; }
    var Pt = acc, D = new Float64Array(N), c = new Int32Array(N), q = new Float64Array(N), f = new Float64Array(N), fn = new Float64Array(N);
    for (var i = 0; i < N; i++) { c[i] = (i + NTD) % N; D[i] = eL * P[c[i]] + Pt - P[c[i]]; f[i] = 1 / N; }
    for (var it = 0; it < 600; it++) {
      q.fill(0);
      for (i = 0; i < N; i++) q[c[i]] += f[i] / D[i];
      var suf = 0; for (j = 0; j < N; j++) suf += q[j];   // sum over c >= j
      var pre = 0, tot = 0;
      for (j = 0; j < N; j++) { fn[j] = a[j] * (eL * suf + pre); tot += fn[j]; suf -= q[j]; pre += q[j]; }
      var diff = 0;
      for (j = 0; j < N; j++) { fn[j] /= tot; diff += Math.abs(fn[j] - f[j]); }
      var t = f; f = fn; fn = t;
      if (diff < 1e-12) break;
    }
    return f;
  }

  // Event-level Monte Carlo (draw_figures.gen_DE_Dets / gen_pileup_td_timestamps)
  function simulate(regime, S, B, tau, nr, seed) {
    var rnd = SPARC.makeRng(seed), gauss = gaussRng(rnd), poisson = SPARC.poisson;
    var counts = new Float64Array(N), ndet = 0;
    var warm = regime === 'lowflux' ? 0 : 300;
    var pr = regime === 'lowflux' ? Math.min(0.05 / (S + B), 1) : 1;
    var ready = -Infinity, buf = [];
    for (var cyc = 0; cyc < nr + warm; cyc++) {
      var t0 = cyc * TR, ns = poisson(S, rnd), nb = poisson(B, rnd), k;
      buf.length = 0;
      for (k = 0; k < ns; k++) { var ph = tau + SIGP * gauss(); ph -= TR * Math.floor(ph / TR); buf.push(ph); }
      for (k = 0; k < nb; k++) buf.push(TR * rnd());
      if (buf.length > 1) buf.sort(function (x, y) { return x - y; });
      for (k = 0; k < buf.length; k++) {
        if (pr < 1 && rnd() >= pr) continue;
        var t = t0 + buf[k];
        if (!(t > ready)) continue;
        if (cyc >= warm) { var b = Math.min(N - 1, Math.floor(buf[k] / TBIN)); counts[b]++; ndet++; }
        ready = regime === 'pileup' ? (Math.floor((t + TD) / TR) + 1) * TR - 1e-9 : t + TD;
      }
    }
    return { counts: counts, ndet: ndet };
  }

  // W^+ columns via Cholesky of W W^T:  Z = (W W^T)^-1 W, so W^+[:, k] = Z[k, :]
  function prepareW(W) {
    var A = W.length / N, G = new Float64Array(A * A), i, k, j;
    for (i = 0; i < A; i++) for (k = 0; k <= i; k++) {
      var s = 0, oi = i * N, ok = k * N;
      for (j = 0; j < N; j++) s += W[oi + j] * W[ok + j];
      G[i * A + k] = s; G[k * A + i] = s;
    }
    var Lc = new Float64Array(A * A);
    for (i = 0; i < A; i++) for (k = 0; k <= i; k++) {
      var v = G[i * A + k];
      for (j = 0; j < k; j++) v -= Lc[i * A + j] * Lc[k * A + j];
      Lc[i * A + k] = i === k ? Math.sqrt(v) : v / Lc[k * A + k];
    }
    var Z = new Float64Array(A * N), col = new Float64Array(A);
    for (j = 0; j < N; j++) {
      for (i = 0; i < A; i++) { var u = W[i * N + j]; for (k = 0; k < i; k++) u -= Lc[i * A + k] * col[k]; col[i] = u / Lc[i * A + i]; }
      for (i = A - 1; i >= 0; i--) { var w = col[i]; for (k = i + 1; k < A; k++) w -= Lc[k * A + i] * col[k]; col[i] = w / Lc[i * A + i]; }
      for (i = 0; i < A; i++) Z[i * N + j] = col[i];
    }
    return { A: A, W: W, Z: Z };
  }

  function loadDict(key) {
    if (cache[key]) return cache[key];
    // Loaded as a <script> (base64 float32) rather than fetch(), so the demo also works when
    // index.html is opened straight from disk (file://), where browsers block fetch().
    cache[key] = new Promise(function (resolve, reject) {
      var store = window.SPARC_W || {};
      if (store[key]) return resolve(store[key]);
      var sc = document.createElement('script');
      sc.src = './static/data/stc_W_' + key + '.js';
      sc.onload = function () { var v = (window.SPARC_W || {})[key]; v ? resolve(v) : reject(new Error('empty ' + key)); };
      sc.onerror = function () { reject(new Error('missing ' + sc.src)); };
      document.head.appendChild(sc);
    }).then(function (b64) {
      var bin = atob(b64), u8 = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      if (window.SPARC_W) delete window.SPARC_W[key];
      return prepareW(new Float32Array(u8.buffer));
    });
    cache[key].catch(function () { delete cache[key]; });
    return cache[key];
  }
  function dictFor(regime) { return { key: DICT[regime][4], strain: 4 }; }

  function topS(x, s) {
    var n = x.length, idx = [], used = new Uint8Array(n);
    for (var r = 0; r < Math.min(s, n); r++) {
      var best = -1, bi = 0;
      for (var k = 0; k < n; k++) if (!used[k] && Math.abs(x[k]) > best) { best = Math.abs(x[k]); bi = k; }
      used[bi] = 1; idx.push(bi);
    }
    return idx;                                      // by decreasing |x|
  }

  function codeLearned(D, y, s) {
    var A = D.A, W = D.W, Z = D.Z, x = new Float64Array(A), k, j;
    for (j = 0; j < N; j++) if (y[j]) for (k = 0; k < A; k++) x[k] += W[k * N + j] * y[j];
    var idx = topS(x, s), rec = new Float64Array(N);
    idx.forEach(function (kk) { var o = kk * N, v = x[kk]; for (j = 0; j < N; j++) rec[j] += v * Z[o + j]; });
    for (j = 0; j < N; j++) if (rec[j] < 0) rec[j] = 0;
    return { x: x, idx: idx, rec: rec };
  }

  // radix-2 FFT (in place)
  function fft(re, im) {
    var n = re.length, i, j = 0, k, len;
    for (i = 1; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { var t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (len = 2; len <= n; len <<= 1) {
      var ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (i = 0; i < n; i += len) {
        var cr = 1, ci = 0;
        for (k = 0; k < len / 2; k++) {
          var a = i + k, b = a + len / 2;
          var xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          var nc = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nc;
        }
      }
    }
  }
  // orthonormal real Fourier basis: 0 = DC, 2k-1 = cos k, 2k = sin k (k < N/2), N-1 = Nyquist
  function fourierBasis(m, n) {
    if (m === 0) return 1 / Math.sqrt(N);
    if (m === N - 1) return (n & 1 ? -1 : 1) / Math.sqrt(N);
    var k = (m + 1) >> 1, ph = 2 * Math.PI * k * n / N;
    return Math.sqrt(2 / N) * (m & 1 ? Math.cos(ph) : Math.sin(ph));
  }
  function codeFourier(y, s) {
    var re = Float64Array.from(y), im = new Float64Array(N), x = new Float64Array(N), k;
    fft(re, im);
    x[0] = re[0] / Math.sqrt(N); x[N - 1] = re[N / 2] / Math.sqrt(N);
    for (k = 1; k < N / 2; k++) { x[2 * k - 1] = Math.sqrt(2 / N) * re[k]; x[2 * k] = -Math.sqrt(2 / N) * im[k]; }
    var idx = topS(x, s), rec = new Float64Array(N);
    idx.forEach(function (m) { for (var n = 0; n < N; n++) rec[n] += x[m] * fourierBasis(m, n); });
    for (k = 0; k < N; k++) if (rec[k] < 0) rec[k] = 0;
    return { idx: idx, rec: rec };
  }
  function parity(v) { v ^= v >> 16; v ^= v >> 8; v ^= v >> 4; v ^= v >> 2; v ^= v >> 1; return v & 1; }
  function codeHadamard(y, s) {
    var x = Float64Array.from(y), h, i, j;
    for (h = 1; h < N; h <<= 1) for (i = 0; i < N; i += 2 * h) for (j = i; j < i + h; j++) {
      var a = x[j], b = x[j + h]; x[j] = a + b; x[j + h] = a - b;
    }
    for (i = 0; i < N; i++) x[i] /= Math.sqrt(N);
    var idx = topS(x, s), rec = new Float64Array(N);
    idx.forEach(function (k) { for (var n = 0; n < N; n++) rec[n] += x[k] * (parity(k & n) ? -1 : 1) / Math.sqrt(N); });
    for (i = 0; i < N; i++) if (rec[i] < 0) rec[i] = 0;
    return { idx: idx, rec: rec };
  }

  // Gaussian matched filter -> time-of-flight estimate (bin centre, ns)
  var MF = (function () { var g = new Float64Array(2 * MF_R + 1); for (var m = -MF_R; m <= MF_R; m++) g[m + MF_R] = Math.exp(-0.5 * m * m / (SIG_B * SIG_B)); return g; })();
  function mfTau(y) {
    var best = -Infinity, arg = 0;
    for (var i = 0; i < N; i++) {
      var v = 0;
      for (var m = -MF_R; m <= MF_R; m++) v += MF[m + MF_R] * y[(i + m + N) % N];
      if (v > best) { best = v; arg = i; }
    }
    return (arg + 0.5) * TBIN;
  }
  function nrmse(a, ref) {
    var e = 0, r = 0;
    for (var j = 0; j < N; j++) { var d = a[j] - ref[j]; e += d * d; r += ref[j] * ref[j]; }
    return Math.sqrt(e / (r || 1));
  }

  // ---------------------------------------------------------------- scenes
  var SCENES = ['seq1', 'seq93', 'seq100', 'seq120', 'seq132', 'seq230'];
  var PIXELS = {                                     // suggested pixels [label, column, row]: medium brightness, so the coded depth holds at the default S = 1, B = 4 in all three regimes
    seq1: [['Car', 188, 150], ['Billboard', 214, 113], ['Building', 343, 117], ['Door', 420, 132], ['Sidewalk', 384, 222]],
    seq93: [['Car', 256, 146], ['Door', 440, 112], ['House', 393, 96], ['Left house', 15, 105], ['Sidewalk', 474, 213]],
    seq100: [['Car', 160, 149], ['Person', 112, 136], ['Wall', 42, 114], ['Tree trunk', 447, 95], ['Lamp post', 357, 186]],
    seq120: [['Stone wall', 425, 100], ['Sculpture', 211, 120], ['Car', 151, 158], ['Far wall', 87, 123], ['Road', 215, 215]],
    seq132: [['Near car', 83, 170], ['Far car', 187, 152], ['Planter', 488, 190], ['Bin', 474, 159], ['Sidewalk', 465, 240]],
    seq230: [['Fence', 374, 146], ['Building frame', 393, 87], ['Van', 250, 167], ['Far house', 141, 120], ['Sidewalk', 474, 231]]
  };
  var REGIMES = ['lowflux', 'deadtime', 'pileup'];
  var S_RANGE = [0.5, 5.0], B_RANGE = [0.5, 8.0];     // training distribution of the learned transforms
  var NAMES = { lowflux: 'Low-flux', deadtime: 'Dead-time T<sub>d</sub>', pileup: 'Pile-up' };
  var sceneCache = {}, dictReady = {};

  function injectScript(src, check) {
    return new Promise(function (resolve, reject) {
      var v = check(); if (v) return resolve(v);
      var sc = document.createElement('script'); sc.src = src;
      sc.onload = function () { var w = check(); w ? resolve(w) : reject(new Error('empty ' + src)); };
      sc.onerror = function () { reject(new Error('missing ' + src)); };
      document.head.appendChild(sc);
    });
  }
  function b64bytes(b64) { var bin = atob(b64), u8 = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; }

  function loadScene(id) {
    if (sceneCache[id]) return sceneCache[id];
    sceneCache[id] = injectScript('./static/data/scene_' + id + '.js', function () { return (window.SPARC_SCENES || {})[id]; })
      .then(function (S) {
        var gz = b64bytes(S.b64);
        if (!('DecompressionStream' in window)) throw new Error('this browser cannot unpack the scene (no DecompressionStream)');
        return new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer().then(function (buf) {
          var n = S.H * S.W, q = new Uint16Array(buf.slice(0, 2 * n)), r8 = new Uint8Array(buf, 2 * n, n);
          var depth = new Float32Array(n), refl = new Float32Array(n), ma = 0, mr = 0, i;
          for (i = 0; i < n; i++) { depth[i] = q[i] ? q[i] / 1000 : NaN; refl[i] = r8[i] / 255; ma += Math.max(refl[i], 1e-3); mr += refl[i]; }
          delete window.SPARC_SCENES[id];
          return { id: id, name: S.name, H: S.H, W: S.W, depth: depth, refl: refl, ma: ma / n, mr: mr / n };
        });
      });
    sceneCache[id].catch(function () { delete sceneCache[id]; });
    return sceneCache[id];
  }
  function defaultPixel(sc) {
    var best = -1, bu = sc.W >> 1, bv = sc.H >> 1, target = 1.4 * sc.mr;
    for (var v = Math.round(sc.H * 0.45); v < sc.H * 0.8; v += 2) for (var u = Math.round(sc.W * 0.3); u < sc.W * 0.7; u += 2) {
      var i = v * sc.W + u, z = sc.depth[i];
      if (!(z > 2 && z < 4)) continue;
      var score = -Math.abs(sc.refl[i] - target);
      if (score > best || best === -1) { best = score; bu = u; bv = v; }
    }
    return [bu, bv];
  }

  // ---------------------------------------------------------------- state + compute
  var st = { scene: 'seq1', u: -1, v: -1, Sbar: 1, Bbar: 4, s: 4, compare: 'fourier', nr: 2500, seed: 7 };
  var root, scene = null, res = null, hover = null, queued = false;

  function pixelParams() {
    var i = st.v * scene.W + st.u, z = scene.depth[i], r = scene.refl[i];
    // per-pixel flux from reflectivity (fluxMaps), clipped to the transforms' training range S ~ U(0.5, 5), B ~ U(0.5, 8)
    var S0 = st.Sbar * Math.max(r, 1e-3) / scene.ma, B0 = st.Bbar * r / (scene.mr || 1);
    var S = Math.min(S_RANGE[1], Math.max(S_RANGE[0], S0)), B = Math.min(B_RANGE[1], Math.max(B_RANGE[0], B0));
    return { z: z, rho: r, tau: z / (MM_PER_NS / 1000), S: S, B: B, clipS: S !== S0, clipB: B !== B0 };
  }

  function ensureDicts() {
    return Promise.all(REGIMES.map(function (rg) {
      var d = dictFor(rg, st.s);
      return loadDict(d.key).then(function (D) { dictReady[d.key] = D; });
    }));
  }

  function request() {
    if (queued) return; queued = true;
    requestAnimationFrame(function () {
      queued = false;
      if (!scene) return;
      var missing = REGIMES.some(function (rg) { return !dictReady[dictFor(rg, st.s).key]; });
      if (missing) { setStatus('Loading the learned transforms…'); ensureDicts().then(function () { setStatus(''); request(); }, function (e) { setStatus('Could not load the learned transforms (' + e.message + ').'); }); return; }
      compute(); draw();
    });
  }

  function compute() {
    var P = pixelParams(), out = { st: JSON.parse(JSON.stringify(st)), P: P, R: {} };
    if (!(P.z > 0)) { res = out; return; }
    var lam = lambdaOf(P.S, P.B, P.tau);
    REGIMES.forEach(function (rg) {
      var d = dictFor(rg, st.s), D = dictReady[d.key];
      var mc = simulate(rg, P.S, P.B, P.tau, st.nr, st.seed), p = groundTruth(rg, lam), gt = new Float64Array(N);
      for (var j = 0; j < N; j++) gt[j] = p[j] * mc.ndet;
      var ours = codeLearned(D, mc.counts, st.s), fou = codeFourier(mc.counts, st.s), had = codeHadamard(mc.counts, st.s);
      out.R[rg] = { D: D, strain: d.strain, mc: mc, gt: gt, ours: ours, fourier: fou, hadamard: had,
        tau: { full: mfTau(mc.counts), ours: mfTau(ours.rec), fourier: mfTau(fou.rec), hadamard: mfTau(had.rec) },
        err: { full: nrmse(mc.counts, gt), ours: nrmse(ours.rec, gt), fourier: nrmse(fou.rec, gt), hadamard: nrmse(had.rec, gt) } };
    });
    res = out;
  }
  function setStatus(t) { var el = root.querySelector('#td-status'); el.textContent = t; el.hidden = !t; }

  // ---------------------------------------------------------------- drawing helpers
  function setupCanvas(cv) {
    var dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    var ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    return { ctx: ctx, w: w, h: h };
  }
  function niceStep(span, n) { var raw = span / n, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p; return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p; }
  function fmt(v) { return Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : (v.toFixed(2).replace(/\.?0+$/, '') || '0'); }
  function mmErr(tauHat) { var e = (tauHat - res.P.tau) * MM_PER_NS; return (e >= 0 ? '+' : '−') + Math.abs(e).toFixed(0) + ' mm'; }

  // ---------------------------------------------------------------- scene image + crosshair
  var offs = {};                                     // offscreen scene renders, one per view
  function sceneLayer(view) {
    var key = scene.id + view;
    if (!offs[view] || offs[view].key !== key) {
      var c = document.createElement('canvas'); c.width = scene.W; c.height = scene.H;
      var octx = c.getContext('2d'), img = octx.createImageData(scene.W, scene.H);
      if (view === 'depth') SPARC.colorize(scene.depth, scene.W * scene.H, 'viridis', 1, 5, img);
      else SPARC.colorize(scene.refl, scene.W * scene.H, 'gray', 0, 1, img);
      octx.putImageData(img, 0, 0); offs[view] = { key: key, c: c };
    }
    return offs[view].c;
  }
  function drawImage() {
    if (!scene) return;
    root.querySelectorAll('.td-img').forEach(function (cv) {
      var S = setupCanvas(cv), ctx = S.ctx, view = cv.dataset.view;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(sceneLayer(view), 0, 0, S.w, S.h);
      (PIXELS[scene.id] || []).forEach(function (p, i) {   // numbered dots for the suggested pixels
        if (p[1] === st.u && p[2] === st.v) return;
        var px = (p[1] + 0.5) / scene.W * S.w, py = (p[2] + 0.5) / scene.H * S.h;
        ctx.beginPath(); ctx.arc(px, py, 8, 0, 7); ctx.fillStyle = 'rgba(185,119,14,.92)'; ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.4; ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = '700 10.5px "DM Sans", system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(i + 1, px, py + 0.5);
      });
      var x = (st.u + 0.5) / scene.W * S.w, y = (st.v + 0.5) / scene.H * S.h, g = 9;
      [['rgba(20,16,12,.55)', 3], ['rgba(255,255,255,.95)', 1.2]].forEach(function (p) {
        ctx.strokeStyle = p[0]; ctx.lineWidth = p[1];
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(x - g, y); ctx.moveTo(x + g, y); ctx.lineTo(S.w, y);
        ctx.moveTo(x, 0); ctx.lineTo(x, y - g); ctx.moveTo(x, y + g); ctx.lineTo(x, S.h); ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.stroke();
      });
      cv.setAttribute('aria-label', (view === 'depth' ? 'Depth' : 'Reflectivity') + ' of ' + scene.name + ', selected pixel column ' + st.u + ', row ' + st.v + '. Arrow keys move the pixel.');
    });
  }

  function drawPicks() {
    var el = root.querySelector('#td-picks'), L = PIXELS[scene.id] || [];
    if (el.dataset.scene !== scene.id) {
      el.dataset.scene = scene.id;
      el.innerHTML = L.map(function (p, i) { return '<button class="seg" type="button" data-i="' + i + '" aria-label="Pixel ' + (i + 1) + '">' + (i + 1) + '</button>'; }).join('');
    }
    el.querySelectorAll('button').forEach(function (b, i) { var on = L[i][1] === st.u && L[i][2] === st.v; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on); });
  }
  function drawReadout() {
    var el = root.querySelector('#td-pix');
    if (!res) { el.innerHTML = ''; return; }
    var P = res.P;
    if (!(P.z > 0)) { el.innerHTML = '<span>pixel (' + st.u + ', ' + st.v + ') has no return</span>'; return; }
    el.innerHTML =
      '<span>pixel <b>(' + st.u + ', ' + st.v + ')</b></span>' +
      '<span>depth <b>' + P.z.toFixed(3) + ' m</b> → τ = 2z/c = <b>' + P.tau.toFixed(2) + ' ns</b></span>' +
      '<span>reflectivity <b>' + P.rho.toFixed(2) + '</b> → S = <b>' + P.S.toFixed(2) + '</b>' + (P.clipS ? '<sup title="clipped to the training range 0.5–5">*</sup>' : '') +
        ', B = <b>' + P.B.toFixed(2) + '</b>' + (P.clipB ? '<sup title="clipped to the training range 0.5–8">*</sup>' : '') + ' photons / pulse</span>' +
        (P.clipS || P.clipB ? '<span class="td-dim">* clipped to the training range S ∈ [0.5, 5], B ∈ [0.5, 8]</span>' : '') +
      '<span>SBR <b>' + (P.S / P.B).toFixed(2) + '</b></span>';
  }

  // ---------------------------------------------------------------- mechanism plots
  var M = { l: 38, r: 16, t: 10, b: 26 };
  function curves(R) {
    var c = [{ key: 'gt', name: 'ground truth', y: R.gt, col: COL.gt, w: 1.6, dash: [] }, { key: 'ours', name: 'learned', y: R.ours.rec, col: COL.ours, w: 2, dash: [] }];
    if (st.compare !== 'none') c.push({ key: st.compare, name: st.compare, y: R[st.compare].rec, col: COL[st.compare], w: 1.8, dash: [5, 3] });
    return c;
  }
  function drawPlot(cv, R, b0, b1, title) {
    var S = setupCanvas(cv), ctx = S.ctx, w = S.w, h = S.h, pw = w - M.l - M.r, ph = h - M.t - M.b;
    var cs = curves(R), ymax = 0, j;
    for (j = b0; j <= b1; j++) { ymax = Math.max(ymax, R.mc.counts[j]); cs.forEach(function (c) { ymax = Math.max(ymax, c.y[j]); }); }
    ymax = ymax * 1.1 || 1;
    var t0 = b0 * TBIN, t1 = (b1 + 1) * TBIN;
    function X(t) { return M.l + (t - t0) / (t1 - t0) * pw; }
    function Y(v) { return M.t + ph - v / ymax * ph; }
    ctx.font = '10.5px "DM Sans", system-ui, sans-serif'; ctx.fillStyle = COL.axis; ctx.strokeStyle = COL.grid; ctx.lineWidth = 1;
    var ys = niceStep(ymax, 3); ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (var v = 0; v <= ymax + 1e-9; v += ys) { var yy = Math.round(Y(v)) + 0.5; ctx.beginPath(); ctx.moveTo(M.l, yy); ctx.lineTo(M.l + pw, yy); ctx.stroke(); ctx.fillText(fmt(v), M.l - 5, yy); }
    var xs = niceStep(t1 - t0, pw < 260 ? 3 : 5); ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (var t = Math.ceil(t0 / xs) * xs; t <= t1 + 1e-9; t += xs) ctx.fillText(fmt(t), X(t), M.t + ph + 5);
    ctx.textAlign = 'right'; ctx.fillText('ns', M.l + pw, M.t + ph + 15);
    ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillStyle = COL.text; ctx.font = '600 11px "DM Sans", system-ui, sans-serif'; ctx.fillText(title, M.l + 5, M.t + 1);
    var bw = pw / (b1 - b0 + 1); ctx.fillStyle = COL.hist;
    for (j = b0; j <= b1; j++) { var cnt = R.mc.counts[j]; if (!cnt) continue; var sw = Math.max(1, bw * 0.7), y0 = Y(cnt); ctx.fillRect(X((j + 0.5) * TBIN) - sw / 2, y0, sw, M.t + ph - y0); }
    var tau = res.P.tau;
    if (tau >= t0 && tau <= t1) {
      ctx.save(); ctx.strokeStyle = COL.text; ctx.globalAlpha = 0.45; ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(Math.round(X(tau)) + 0.5, M.t + 14); ctx.lineTo(Math.round(X(tau)) + 0.5, M.t + ph); ctx.stroke(); ctx.restore();
    }
    ctx.save(); ctx.beginPath(); ctx.rect(M.l, M.t, pw, ph); ctx.clip();
    cs.forEach(function (c) {
      [['#ffffff', c.w + 2], [c.col, c.w]].forEach(function (pass) {
        ctx.strokeStyle = pass[0]; ctx.lineWidth = pass[1]; ctx.setLineDash(c.dash); ctx.lineJoin = 'round'; ctx.beginPath();
        for (var k = b0; k <= b1; k++) { var px = X((k + 0.5) * TBIN), py = Y(c.y[k]); if (k === b0) ctx.moveTo(px, py); else ctx.lineTo(px, py); }
        ctx.stroke();
      });
    });
    ctx.restore(); ctx.setLineDash([]);
    if (hover && hover.bin >= b0 && hover.bin <= b1) {           // linked crosshair: same time in every panel
      var hx = Math.round(X((hover.bin + 0.5) * TBIN)) + 0.5;
      ctx.strokeStyle = COL.text; ctx.globalAlpha = 0.35; ctx.beginPath(); ctx.moveTo(hx, M.t); ctx.lineTo(hx, M.t + ph); ctx.stroke(); ctx.globalAlpha = 1;
      cs.forEach(function (c) { var py = Y(c.y[hover.bin]); ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(hx, py, 4.5, 0, 7); ctx.fill(); ctx.fillStyle = c.col; ctx.beginPath(); ctx.arc(hx, py, 3, 0, 7); ctx.fill(); });
    }
    cv._map = { b0: b0, b1: b1, X0: M.l, pw: pw };
  }

  function drawAtoms(box, R) {
    var idx = R.ours.idx, x = R.ours.x, W = R.D.W;
    while (box.children.length > idx.length) box.removeChild(box.lastChild);
    while (box.children.length < idx.length) { var d = document.createElement('div'); d.className = 'td-atom'; d.innerHTML = '<div class="td-badge"></div><canvas aria-hidden="true"></canvas>'; box.appendChild(d); }
    idx.forEach(function (k, r) {
      var el = box.children[r];
      el.querySelector('.td-badge').innerHTML = '<b>' + (k + 1) + '</b> ' + (x[k] >= 0 ? '+' : '−') + Math.abs(x[k]).toFixed(1);
      el.title = 'atom k = ' + (k + 1) + ', coefficient x_k = ' + x[k].toFixed(3);
      var S = setupCanvas(el.querySelector('canvas')), ctx = S.ctx, o = k * N, lo = Infinity, hi = -Infinity, j;
      for (j = 0; j < N; j++) { lo = Math.min(lo, W[o + j]); hi = Math.max(hi, W[o + j]); }
      var span = hi - lo || 1, pad = 3, yz = pad + (S.h - 2 * pad) * (hi / span);
      ctx.strokeStyle = COL.grid; ctx.beginPath(); ctx.moveTo(0, Math.round(yz) + 0.5); ctx.lineTo(S.w, Math.round(yz) + 0.5); ctx.stroke();
      ctx.strokeStyle = COL.ours; ctx.lineWidth = 1.2; ctx.beginPath();
      for (j = 0; j < N; j++) { var px = j / (N - 1) * S.w, py = pad + (S.h - 2 * pad) * (hi - W[o + j]) / span; if (j) ctx.lineTo(px, py); else ctx.moveTo(px, py); }
      ctx.stroke();
    });
  }

  function drawTable(tb, R) {
    var s = st.s, best = Math.min(R.err.ours, R.err.fourier, R.err.hadamard);
    var rows = [['ours', COL.ours, 'Learned', s + ' pairs'], ['fourier', COL.fourier, 'Fourier', s + ' pairs'], ['hadamard', COL.hadamard, 'Hadamard', s + ' pairs'], ['full', null, 'Full histogram', '1024 bins']];
    tb.innerHTML = '<thead><tr><th>Code</th><th>NRMSE</th><th>Depth error</th></tr></thead><tbody>' + rows.map(function (r) {
      var sw = r[1] ? '<i class="td-sw" style="background:' + r[1] + '"></i>' : '<i class="td-sw td-sw-hist"></i>';
      var star = r[0] !== 'full' && R.err[r[0]] === best ? ' ★' : '';
      return '<tr' + (r[0] === 'ours' ? ' class="is-ours"' : '') + '><td>' + sw + r[2] + ' <span class="td-dim">' + r[3] + '</span></td><td>' +
        R.err[r[0]].toFixed(3) + star + '</td><td>' + mmErr(R.tau[r[0]]) + '</td></tr>';
    }).join('') + '</tbody>';
  }

  function legend() {
    var items = [[COL.hist, 'Simulated photon counts', 'bar'], [COL.gt, 'Ground-truth PDF', 'line'], [COL.ours, 'Learned transform, top-' + st.s, 'line']];
    if (st.compare !== 'none') items.push([COL[st.compare], (st.compare === 'fourier' ? 'Fourier' : 'Hadamard') + ', top-' + st.s, 'dash']);
    items.push([COL.text, 'true τ of the pixel', 'tau']);
    root.querySelector('#td-legend').innerHTML = items.map(function (it) { return '<span class="td-li"><i class="td-key td-key-' + it[2] + '" style="--c:' + it[0] + '"></i>' + it[1] + '</span>'; }).join('');
  }

  function draw() {
    drawImage(); drawPicks(); drawReadout(); legend();
    var ok = res && res.P.z > 0;
    root.querySelector('.td-mechs').classList.toggle('is-empty', !ok);
    if (!ok) return;
    REGIMES.forEach(function (rg) {
      var card = root.querySelector('.td-mech[data-r="' + rg + '"]'), R = res.R[rg];
      card.querySelector('.td-mmeta').innerHTML = R.mc.ndet.toLocaleString() + ' detections · W<sub>eff</sub> ' + R.D.A + '×1024';
      drawPlot(card.querySelector('.td-full'), R, 0, N - 1, 'Full period');
      drawAtoms(card.querySelector('.td-atoms'), R);
    });
    tooltip();
  }

  function tooltip() {
    var tip = root.querySelector('#td-tip');
    if (!hover || !res || !res.R[hover.rg]) { tip.hidden = true; return; }
    var cv = hover.cv, m = cv._map, R = res.R[hover.rg], j = Math.max(m.b0, Math.min(m.b1, hover.bin));
    var rows = '<div class="td-tt-h">' + NAMES[hover.rg] + ' · t = ' + ((j + 0.5) * TBIN).toFixed(2) + ' ns</div><div><i class="td-sw td-sw-hist"></i>counts <b>' + R.mc.counts[j] + '</b></div>';
    curves(R).forEach(function (c) { rows += '<div><i class="td-sw" style="background:' + c.col + '"></i>' + c.name + ' <b>' + c.y[j].toFixed(2) + '</b></div>'; });
    tip.innerHTML = rows; tip.hidden = false;
    var wrap = root.getBoundingClientRect(), cr = cv.getBoundingClientRect();
    var px = cr.left - wrap.left + m.X0 + (j - m.b0 + 0.5) / (m.b1 - m.b0 + 1) * m.pw;
    var left = px + 14; if (left + tip.offsetWidth > wrap.width - 4) left = px - 14 - tip.offsetWidth;
    tip.style.left = Math.max(4, left) + 'px'; tip.style.top = (cr.top - wrap.top + 14) + 'px';
  }

  // ---------------------------------------------------------------- interaction
  function bindPlotHover(cv, rg) {
    function move(e) {
      var m = cv._map; if (!m) return;
      var r = cv.getBoundingClientRect(), fx = (e.clientX - r.left - m.X0) / m.pw;
      if (fx < 0 || fx > 1) { leave(); return; }
      hover = { cv: cv, rg: rg, bin: m.b0 + Math.floor(fx * (m.b1 - m.b0 + 1)) }; draw();
    }
    function leave() { if (hover) { hover = null; draw(); } }
    cv.addEventListener('pointermove', move); cv.addEventListener('pointerleave', leave);
  }
  function bindImage() {
    root.querySelectorAll('.td-img').forEach(function (cv) {
      var dragging = false;
      function pick(e, snap) {
        if (!scene) return;
        var r = cv.getBoundingClientRect();
        var u = Math.floor((e.clientX - r.left) / r.width * scene.W), v = Math.floor((e.clientY - r.top) / r.height * scene.H);
        st.u = Math.max(0, Math.min(scene.W - 1, u)); st.v = Math.max(0, Math.min(scene.H - 1, v));
        if (snap) (PIXELS[scene.id] || []).forEach(function (p) {   // a click on a numbered dot selects exactly that pixel
          if (Math.hypot((p[1] + 0.5) / scene.W * r.width - (e.clientX - r.left), (p[2] + 0.5) / scene.H * r.height - (e.clientY - r.top)) <= 9) { st.u = p[1]; st.v = p[2]; }
        });
        request();
      }
      cv.addEventListener('pointerdown', function (e) { pick(e, true); if (e.pointerType !== 'touch') { dragging = true; cv.setPointerCapture(e.pointerId); } });
      cv.addEventListener('pointermove', function (e) { if (dragging) pick(e); });
      cv.addEventListener('pointerup', function () { dragging = false; });
      cv.addEventListener('pointercancel', function () { dragging = false; });
      cv.addEventListener('keydown', function (e) {
        var d = e.shiftKey ? 10 : 1, k = e.key;
        if (k === 'ArrowLeft') st.u -= d; else if (k === 'ArrowRight') st.u += d; else if (k === 'ArrowUp') st.v -= d; else if (k === 'ArrowDown') st.v += d; else return;
        e.preventDefault(); st.u = Math.max(0, Math.min(scene.W - 1, st.u)); st.v = Math.max(0, Math.min(scene.H - 1, st.v)); request();
      });
    });
  }
  function setScene(id) {
    st.scene = id; setStatus('Loading scene…');
    loadScene(id).then(function (sc) {
      if (st.scene !== id) return;
      setStatus(''); scene = sc;
      var L = PIXELS[id], p = L ? L[0].slice(1) : defaultPixel(sc); st.u = p[0]; st.v = p[1];   // each scene opens on its first suggested pixel
      request();
    }, function (e) { setStatus('Could not load the scene (' + e.message + ').'); });
  }
  function segs(id, key, parse, after) {
    root.querySelector('#' + id).addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      st[key] = parse ? parse(b.dataset.v) : b.dataset.v; sync(); (after || request)();
    });
  }
  function sync() {
    [['td-compare', 'compare'], ['td-cycles', 'nr'], ['td-scenes', 'scene']].forEach(function (p) {
      root.querySelectorAll('#' + p[0] + ' button').forEach(function (b) { var on = String(st[p[1]]) === b.dataset.v; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on); });
    });
    outs();
  }
  function outs() {
    root.querySelector('#td-S-out').textContent = st.Sbar.toFixed(2);
    root.querySelector('#td-B-out').textContent = st.Bbar.toFixed(1);
  }

  function init() {
    root = document.getElementById('tdemo');
    if (!root || !window.SPARC) return;
    var sb = root.querySelector('#td-scenes');
    sb.innerHTML = SCENES.map(function (id, i) {
      return '<button class="td-scene" data-v="' + id + '" aria-label="Scene ' + (i + 1) + '"><img src="./static/data/eventscape/' + id + '_thumb.jpg" alt=""></button>';
    }).join('');
    sb.addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; st.scene = b.dataset.v; sync(); setScene(st.scene); });
    var cb = root.querySelector('.td-cbar .td-ramp'), stops = [];
    for (var i = 0; i <= 8; i++) stops.push(SPARC.cmapCss('viridis', i / 8) + ' ' + (i * 12.5) + '%');
    cb.style.background = 'linear-gradient(90deg,' + stops.join(',') + ')';
    segs('td-compare', 'compare', null, function () { draw(); });
    segs('td-cycles', 'nr', Number);
    [['td-S', 'Sbar'], ['td-B', 'Bbar']].forEach(function (p) {
      var el = root.querySelector('#' + p[0]);
      el.addEventListener('input', function () { st[p[1]] = parseFloat(el.value); outs(); request(); });
    });
    root.querySelector('#td-resample').addEventListener('click', function () { st.seed = (st.seed * 1103515245 + 12345) >>> 0; request(); });
    root.querySelector('#td-picks').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b || !scene) return;
      var p = PIXELS[scene.id][b.dataset.i]; st.u = p[1]; st.v = p[2]; request();
    });
    bindImage();
    REGIMES.forEach(function (rg) {
      var card = root.querySelector('.td-mech[data-r="' + rg + '"]');
      bindPlotHover(card.querySelector('.td-full'), rg);
    });
    sync();
    var started = false;
    function start() { if (!started) { started = true; setScene(st.scene); ensureDicts().catch(function () {}); } }
    if ('IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (en) { if (en.some(function (x) { return x.isIntersecting; })) { io.disconnect(); start(); } }, { rootMargin: '600px' });
      io.observe(root);
    } else start();
    if ('ResizeObserver' in window) { var rw = 0; new ResizeObserver(function (e) { var w = e[0].contentRect.width; if (w !== rw) { rw = w; if (res) draw(); } }).observe(root); }
  }
  window.SPARCTransformDemo = { groundTruth: groundTruth, simulate: simulate, lambdaOf: lambdaOf, state: function () { return st; }, result: function () { return res; } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
