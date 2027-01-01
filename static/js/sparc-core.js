/*
 * SPARC project page -- numerical core (no DOM).  Loaded by the page and by the playground worker.
 *
 * Ports of the paper's evaluation code (simulation, fixed temporal codes, learned sparse transform
 * coding, decoders, texture-aware sampling).  Constants follow the paper's simulation setup:
 * 1024 bins over a 6 m unambiguous range (25 MHz), Gaussian pulse sigma = 0.27 ns.
 */
(function (root) {
  'use strict';

  var NBINS = 1024;
  var DEPTH_MAX = 6.0;
  var C_LIGHT = 3e8;
  var BIN_S = 2 * DEPTH_MAX / C_LIGHT / NBINS;          // 39.0625 ps
  var BIN_M = BIN_S * C_LIGHT / 2;                      // 5.859375 mm per bin
  var SIGP_NS = 0.27;
  var PSF_SIGMA_BINS = SIGP_NS / (BIN_S * 1e9);         // 6.912 bins
  var PSF_LEN = Math.ceil(6 * PSF_SIGMA_BINS);          // 42
  var IRF_R = 30;                                       // IRF support used for correlations (|m| <= 30 bins)
  var K_FIXED = 8;                                      // fixed-basis scalar budget K_s = 2s
  var S_SPARSE = 4;                                     // retained value-index pairs

  // ------------------------------------------------------------------------------------------
  // Random numbers: sfc32 seeded through splitmix32 (reproducible per seed)
  // ------------------------------------------------------------------------------------------
  function makeRng(seed) {
    var s = (seed >>> 0) || 1;
    function sm() {
      s = (s + 0x9e3779b9) >>> 0;
      var z = s;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
      return (z ^ (z >>> 16)) >>> 0;
    }
    var a = sm(), b = sm(), c = sm(), d = sm();
    return function () {
      a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
      var t = (a + b) | 0;
      a = b ^ (b >>> 9);
      b = (c + (c << 3)) | 0;
      c = (c << 21) | (c >>> 11);
      d = (d + 1) | 0;
      t = (t + d) | 0;
      c = (c + t) | 0;
      return (t >>> 0) / 4294967296;
    };
  }

  function lgamma(x) {
    // Lanczos approximation (g = 7, n = 9)
    var g = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
      -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
      1.5056327351493116e-7];
    if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
    x -= 1;
    var a = g[0], t = x + 7.5;
    for (var i = 1; i < 9; i++) a += g[i] / (x + i);
    return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
  }

  // Exact Poisson sampler: multiplication method for small lambda, PTRS (Hormann 1993) otherwise
  function poisson(lam, rnd) {
    if (!(lam > 0)) return 0;
    if (lam < 10) {
      var L = Math.exp(-lam), k = 0, p = 1;
      do { k++; p *= rnd(); } while (p > L);
      return k - 1;
    }
    var slam = Math.sqrt(lam), loglam = Math.log(lam);
    var b = 0.931 + 2.53 * slam, a = -0.059 + 0.02483 * b;
    var invalpha = 1.1239 + 1.1328 / (b - 3.4), vr = 0.9277 - 3.6224 / (b - 2);
    for (;;) {
      var U = rnd() - 0.5, V = rnd(), us = 0.5 - Math.abs(U);
      var kk = Math.floor((2 * a / us + b) * U + lam + 0.43);
      if (us >= 0.07 && V <= vr) return kk;
      if (kk < 0 || (us < 0.013 && V > us)) continue;
      if (Math.log(V) + Math.log(invalpha) - Math.log(a / (us * us) + b) <= -lam + kk * loglam - lgamma(kk + 1)) return kk;
    }
  }

  // ------------------------------------------------------------------------------------------
  // Pulse models
  // ------------------------------------------------------------------------------------------
  // Simulation PSF (ramnet_compressed_dataloader._make_gaussian_psf): psf_len samples, centred
  var SIM_PSF = (function () {
    var p = new Float64Array(PSF_LEN), mu = (PSF_LEN - 1) / 2, s = 0;
    for (var t = 0; t < PSF_LEN; t++) { p[t] = Math.exp(-0.5 * Math.pow((t - mu) / PSF_SIGMA_BINS, 2)); s += p[t]; }
    for (t = 0; t < PSF_LEN; t++) p[t] /= s;
    return p;
  })();
  var SIM_PSF_PEAK = (function () { var m = 0; for (var i = 1; i < PSF_LEN; i++) if (SIM_PSF[i] > SIM_PSF[m]) m = i; return m; })();
  var SIM_PSF_CDF = (function () { var c = new Float64Array(PSF_LEN), s = 0; for (var i = 0; i < PSF_LEN; i++) { s += SIM_PSF[i]; c[i] = s; } c[PSF_LEN - 1] = 1; return c; })();

  // Decoder IRF (compression_lib.gaussian_pulse_circular, mu = 0): wrapped exp(-(t/sigma)^2), unit sum
  var IRF = (function () {
    var h = new Float64Array(NBINS), s = 0;
    for (var n = 0; n < NBINS; n++) {
      var v = 0;
      for (var w = -1; w <= 1; w++) { var x = (n + w * NBINS) / PSF_SIGMA_BINS; v += Math.exp(-x * x); }
      h[n] = v; s += v;
    }
    for (n = 0; n < NBINS; n++) h[n] /= s;
    return h;
  })();
  function irfAt(m) { return IRF[((m % NBINS) + NBINS) % NBINS]; }

  // ------------------------------------------------------------------------------------------
  // Forward model (simulate_spad_gpu): per-pixel signal / background photon levels
  // ------------------------------------------------------------------------------------------
  function fluxMaps(refl, n, S, eta) {
    var sig = new Float32Array(n), bg = new Float32Array(n);
    var ma = 0, mr = 0, i;
    if (refl) {
      for (i = 0; i < n; i++) { ma += Math.max(refl[i], 1e-3); mr += refl[i]; }
      ma /= n; mr /= n;
    }
    for (i = 0; i < n; i++) {
      if (!refl) { sig[i] = S; bg[i] = eta; continue; }
      sig[i] = Math.max(refl[i], 1e-3) / (ma + 1e-9) * S;
      bg[i] = mr > 1e-9 ? eta * refl[i] / mr : eta;
    }
    return { sig: sig, bg: bg };
  }

  // Draw one pixel's photon-count histogram. counts: Uint16Array(NBINS) zeroed by caller;
  // nz: Int32Array(NBINS) receives the indices of non-zero bins. Returns number of non-zero bins.
  function simulatePixel(depth, sig, bg, rnd, counts, nz) {
    var rb = Math.round(depth / BIN_M);
    if (rb < 1) rb = 1; if (rb > NBINS) rb = NBINS;
    var circ = (((rb - 1) - SIM_PSF_PEAK) % NBINS + NBINS) % NBINS;
    var nnz = 0, b, k, j;
    var ns = poisson(sig, rnd);
    for (j = 0; j < ns; j++) {
      var u = rnd();
      k = 0; while (k < PSF_LEN - 1 && SIM_PSF_CDF[k] < u) k++;
      b = (k + circ) % NBINS;
      if (counts[b]++ === 0) nz[nnz++] = b;
    }
    var nb = poisson(bg, rnd);
    for (j = 0; j < nb; j++) {
      b = Math.floor(rnd() * NBINS);
      if (counts[b]++ === 0) nz[nnz++] = b;
    }
    return nnz;
  }

  // Expected (noise-free) rate for plotting: returns Float64Array(NBINS)
  function expectedRate(depth, sig, bg) {
    var r = new Float64Array(NBINS), rb = Math.round(depth / BIN_M);
    if (rb < 1) rb = 1; if (rb > NBINS) rb = NBINS;
    var circ = (((rb - 1) - SIM_PSF_PEAK) % NBINS + NBINS) % NBINS;
    for (var n = 0; n < NBINS; n++) r[n] = bg / NBINS;
    for (var k = 0; k < PSF_LEN; k++) r[(k + circ) % NBINS] += SIM_PSF[k] * sig;
    return r;
  }

  // ------------------------------------------------------------------------------------------
  // Fixed temporal codes (compression_lib): truncated Fourier (TFC) and coarse histogram (CH)
  // ------------------------------------------------------------------------------------------
  function tfcBasis(K) {
    var rows = [], f = 1, n;
    while (rows.length < K) {
      var c = new Float64Array(NBINS), s = new Float64Array(NBINS);
      for (n = 0; n < NBINS; n++) { c[n] = Math.cos(2 * Math.PI * f * n / NBINS); s[n] = Math.sin(2 * Math.PI * f * n / NBINS); }
      rows.push(c); if (rows.length < K) rows.push(s); f++;
    }
    rows.forEach(function (r) {
      var m = 0, q = 0, i;
      for (i = 0; i < NBINS; i++) m += r[i]; m /= NBINS;
      for (i = 0; i < NBINS; i++) { r[i] -= m; q += r[i] * r[i]; }
      q = Math.sqrt(q) + 1e-12;
      for (i = 0; i < NBINS; i++) r[i] /= q;
    });
    return rows;
  }
  function chBasis(K) {
    var rows = [];
    for (var k = 0; k < K; k++) {
      var a = Math.round(k * NBINS / K), b = Math.round((k + 1) * NBINS / K), r = new Float64Array(NBINS);
      for (var i = a; i < b; i++) r[i] = 1;
      rows.push(r);
    }
    return rows;
  }

  // circular correlation of the IRF with a code row: out[i] = sum_j h[j] row[(j+i) mod N]
  function irfCorrRow(row) {
    var out = new Float64Array(NBINS);
    for (var i = 0; i < NBINS; i++) {
      var s = 0;
      for (var m = -IRF_R; m <= IRF_R; m++) s += irfAt(m) * row[(i + m + NBINS) % NBINS];
      out[i] = s;
    }
    return out;
  }

  // Precomputed fixed code: B = C y, ZNCC templates zn_K(C^h[:, i])  (Gutierrez-Barragan et al., Eq. 6)
  function makeFixedCode(rows) {
    var K = rows.length, CT = new Float64Array(NBINS * K), Z = new Float64Array(NBINS * K), i, k;
    var Ch = rows.map(irfCorrRow);
    for (i = 0; i < NBINS; i++) {
      var m = 0, q = 0;
      for (k = 0; k < K; k++) { CT[i * K + k] = rows[k][i]; m += Ch[k][i]; }
      m /= K;
      for (k = 0; k < K; k++) { var v = Ch[k][i] - m; Z[i * K + k] = v; q += v * v; }
      q = Math.sqrt(q) + 1e-8;
      for (k = 0; k < K; k++) Z[i * K + k] /= q;
    }
    return { K: K, rows: rows, CT: CT, Z: Z };
  }
  function encodeFixed(code, counts, nz, nnz, out) {
    var K = code.K, CT = code.CT, k;
    for (k = 0; k < K; k++) out[k] = 0;
    for (var t = 0; t < nnz; t++) { var b = nz[t], c = counts[b], o = b * K; for (k = 0; k < K; k++) out[k] += c * CT[o + k]; }
    return out;
  }
  function decodeFixedZNCC(code, B) {
    var K = code.K, Z = code.Z, m = 0, q = 0, k, bz = new Float64Array(K);
    for (k = 0; k < K; k++) m += B[k]; m /= K;
    for (k = 0; k < K; k++) { bz[k] = B[k] - m; q += bz[k] * bz[k]; }
    q = Math.sqrt(q) + 1e-8;
    for (k = 0; k < K; k++) bz[k] /= q;
    var best = -Infinity, arg = 0;
    for (var i = 0; i < NBINS; i++) {
      var s = 0, o = i * K;
      for (k = 0; k < K; k++) s += Z[o + k] * bz[k];
      if (s > best) { best = s; arg = i; }
    }
    return arg;
  }

  // Full-resolution histogram + circular matched filter (compression_lib.matched_filter_peak_circular)
  // corr[i] = sum_m h[m] d[(i-1-m) mod N]
  function decodeFRH_MF(counts, nz, nnz, corr) {
    corr.fill(0);
    for (var t = 0; t < nnz; t++) {
      var b = nz[t], c = counts[b];
      for (var m = -IRF_R; m <= IRF_R; m++) corr[(b + 1 + m + NBINS) % NBINS] += c * irfAt(m);
    }
    var best = -Infinity, arg = 0;
    for (var i = 0; i < NBINS; i++) if (corr[i] > best) { best = corr[i]; arg = i; }
    return arg;
  }

  // ------------------------------------------------------------------------------------------
  // Learned sparse transform coding (STC): W_eff (n_atoms x 1024), top-s hard thresholding
  // ------------------------------------------------------------------------------------------
  var STC = null;
  function invertSym(G, n) {          // Gauss-Jordan with partial pivoting, returns Float64Array n*n
    var A = new Float64Array(n * 2 * n), i, j, k;
    for (i = 0; i < n; i++) { for (j = 0; j < n; j++) A[i * 2 * n + j] = G[i * n + j]; A[i * 2 * n + n + i] = 1; }
    for (k = 0; k < n; k++) {
      var p = k, best = Math.abs(A[k * 2 * n + k]);
      for (i = k + 1; i < n; i++) if (Math.abs(A[i * 2 * n + k]) > best) { best = Math.abs(A[i * 2 * n + k]); p = i; }
      if (p !== k) for (j = 0; j < 2 * n; j++) { var t = A[k * 2 * n + j]; A[k * 2 * n + j] = A[p * 2 * n + j]; A[p * 2 * n + j] = t; }
      var d = A[k * 2 * n + k];
      for (j = 0; j < 2 * n; j++) A[k * 2 * n + j] /= d;
      for (i = 0; i < n; i++) if (i !== k) {
        var f = A[i * 2 * n + k];
        if (f !== 0) for (j = 0; j < 2 * n; j++) A[i * 2 * n + j] -= f * A[k * 2 * n + j];
      }
    }
    var out = new Float64Array(n * n);
    for (i = 0; i < n; i++) for (j = 0; j < n; j++) out[i * n + j] = A[i * 2 * n + n + j];
    return out;
  }

  function initSTC(Wf32, nAtoms) {
    var A = nAtoms || (Wf32.length / NBINS), i, j, k;
    var W = Wf32;
    var WT = new Float64Array(NBINS * A);                 // bin-major for photon accumulation
    for (k = 0; k < A; k++) for (j = 0; j < NBINS; j++) WT[j * A + k] = W[k * NBINS + j];
    // pseudoinverse  W^+ = W^T (W W^T)^{-1}   (NBINS x A)
    var G = new Float64Array(A * A);
    for (i = 0; i < A; i++) for (k = i; k < A; k++) {
      var s = 0; for (j = 0; j < NBINS; j++) s += W[i * NBINS + j] * W[k * NBINS + j];
      G[i * A + k] = s; G[k * A + i] = s;
    }
    var Gi = invertSym(G, A);
    var Wp = new Float64Array(NBINS * A);
    for (j = 0; j < NBINS; j++) for (k = 0; k < A; k++) {
      var t = 0; for (i = 0; i < A; i++) t += W[i * NBINS + j] * Gi[i * A + k];
      Wp[j * A + k] = t;
    }
    // MF score tables: R[k][i] = sum_m h[m] Wp[(i-1-m) mod N][k]
    var R = new Float64Array(A * NBINS), Ah = new Float64Array(A * NBINS), col = new Float64Array(NBINS), row = new Float64Array(NBINS);
    for (k = 0; k < A; k++) {
      for (j = 0; j < NBINS; j++) { col[j] = Wp[j * A + k]; row[j] = W[k * NBINS + j]; }
      for (i = 0; i < NBINS; i++) {
        var s1 = 0, s2 = 0;
        for (var m = -IRF_R; m <= IRF_R; m++) {
          var h = irfAt(m);
          s1 += h * col[((i - 1 - m) % NBINS + NBINS) % NBINS];
          s2 += h * row[(i + m + NBINS) % NBINS];       // atoms_h (IRF-correlated atom) for NCC
        }
        R[k * NBINS + i] = s1; Ah[k * NBINS + i] = s2;
      }
    }
    STC = { A: A, W: W, WT: WT, Wp: Wp, R: R, Ah: Ah };
    return STC;
  }

  // x = W y ; keep the s largest |x|; returns {idx: Int32Array(s) ascending, val: Float64Array(s), x}
  function encodeSTC(counts, nz, nnz, s, x) {
    var A = STC.A, WT = STC.WT, k;
    x = x || new Float64Array(A);
    for (k = 0; k < A; k++) x[k] = 0;
    for (var t = 0; t < nnz; t++) { var b = nz[t], c = counts[b], o = b * A; for (k = 0; k < A; k++) x[k] += c * WT[o + k]; }
    s = s || S_SPARSE;
    var idx = new Int32Array(s), used = new Uint8Array(A);
    for (var r = 0; r < s; r++) {
      var best = -1, bi = 0;
      for (k = 0; k < A; k++) if (!used[k] && Math.abs(x[k]) > best) { best = Math.abs(x[k]); bi = k; }
      used[bi] = 1; idx[r] = bi;
    }
    idx.sort();
    var val = new Float64Array(s);
    for (r = 0; r < s; r++) val[r] = x[idx[r]];
    return { idx: idx, val: val, x: x };
  }
  // Matched filter on the pseudoinverse reconstruction  y^ = W^+ x_s
  function decodeSTC_MF(code) {
    var R = STC.R, best = -Infinity, arg = 0, s = code.idx.length;
    for (var i = 0; i < NBINS; i++) {
      var v = 0;
      for (var r = 0; r < s; r++) v += code.val[r] * R[code.idx[r] * NBINS + i];
      if (v > best) { best = v; arg = i; }
    }
    return arg;
  }
  // Eq. 6 generalised to the per-pixel atom subset: normalized cross-correlation over the s retained
  // atoms (L2-normalized, no mean removal -- the "Ours_NCC" variant of the evaluation code)
  function decodeSTC_NCC(code) {
    var Ah = STC.Ah, s = code.idx.length, r, vz = new Float64Array(s), q = 0;
    for (r = 0; r < s; r++) { vz[r] = code.val[r]; q += vz[r] * vz[r]; }
    q = Math.sqrt(q) + 1e-8;
    for (r = 0; r < s; r++) vz[r] /= q;
    var best = -Infinity, arg = 0;
    for (var i = 0; i < NBINS; i++) {
      var aq = 0, sc = 0;
      for (r = 0; r < s; r++) { var a = Ah[code.idx[r] * NBINS + i]; aq += a * a; sc += a * vz[r]; }
      sc /= Math.sqrt(aq) + 1e-8;
      if (sc > best) { best = sc; arg = i; }
    }
    return arg;
  }
  function reconSTC(code) {
    var A = STC.A, Wp = STC.Wp, y = new Float64Array(NBINS);
    for (var j = 0; j < NBINS; j++) { var v = 0; for (var r = 0; r < code.idx.length; r++) v += code.val[r] * Wp[j * A + code.idx[r]]; y[j] = v; }
    return y;
  }
  function reconFixed(code, B) {        // C^+ B for display (rows of TFC are orthonormal; CH: box averages)
    var y = new Float64Array(NBINS), k, j;
    for (k = 0; k < code.K; k++) {
      var row = code.rows[k], nrm = 0;
      for (j = 0; j < NBINS; j++) nrm += row[j] * row[j];
      for (j = 0; j < NBINS; j++) y[j] += B[k] * row[j] / nrm;
    }
    return y;
  }

  // ------------------------------------------------------------------------------------------
  // Spatial sampling masks (generate_mask.py)
  // ------------------------------------------------------------------------------------------
  function halton(i, base) { var f = 1, r = 0; while (i > 0) { f /= base; r += f * (i % base); i = Math.floor(i / base); } return r; }
  function uniformMask(H, W, ratio, rnd) {
    var N = H * W, K = Math.max(1, Math.round(ratio * N)), perm = new Int32Array(N), m = new Uint8Array(N), i;
    for (i = 0; i < N; i++) perm[i] = i;
    for (i = 0; i < K; i++) { var j = i + Math.floor(rnd() * (N - i)); var t = perm[i]; perm[i] = perm[j]; perm[j] = t; m[perm[i]] = 1; }
    return m;
  }
  function reflect101(i, n) { if (n === 1) return 0; while (i < 0 || i >= n) { if (i < 0) i = -i; if (i >= n) i = 2 * n - 2 - i; } return i; }
  function gaussBlur(L, H, W, sigma) {  // OpenCV GaussianBlur(ksize=(0,0)) for float images
    var ks = (Math.round(sigma * 4 * 2 + 1)) | 1, r = (ks - 1) / 2, k = new Float64Array(ks), s = 0, i, x, y;
    for (i = 0; i < ks; i++) { k[i] = Math.exp(-0.5 * Math.pow((i - r) / sigma, 2)); s += k[i]; }
    for (i = 0; i < ks; i++) k[i] /= s;
    var tmp = new Float64Array(H * W), out = new Float64Array(H * W);
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) { var v = 0; for (i = 0; i < ks; i++) v += k[i] * L[y * W + reflect101(x + i - r, W)]; tmp[y * W + x] = v; }
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) { var v2 = 0; for (i = 0; i < ks; i++) v2 += k[i] * tmp[reflect101(y + i - r, H) * W + x]; out[y * W + x] = v2; }
    return out;
  }
  function norm01(a) {
    var lo = Infinity, hi = -Infinity, i, n = a.length;
    for (i = 0; i < n; i++) { if (a[i] < lo) lo = a[i]; if (a[i] > hi) hi = a[i]; }
    var o = new Float64Array(n);
    if (hi === lo) return o;
    for (i = 0; i < n; i++) o[i] = (a[i] - lo) / (hi - lo);
    return o;
  }
  // texture-aware importance map I_tex (deterministic part)
  function textureImportance(L, H, W) {
    var Ls = gaussBlur(L, H, W, 1.0), n = H * W, g = new Float64Array(n), mu = new Float64Array(n), mu2 = new Float64Array(n), x, y, dx, dy;
    function at(a, yy, xx) { return a[reflect101(yy, H) * W + reflect101(xx, W)]; }
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
      var gx = (at(Ls, y - 1, x + 1) + 2 * at(Ls, y, x + 1) + at(Ls, y + 1, x + 1)) - (at(Ls, y - 1, x - 1) + 2 * at(Ls, y, x - 1) + at(Ls, y + 1, x - 1));
      var gy = (at(Ls, y + 1, x - 1) + 2 * at(Ls, y + 1, x) + at(Ls, y + 1, x + 1)) - (at(Ls, y - 1, x - 1) + 2 * at(Ls, y - 1, x) + at(Ls, y - 1, x + 1));
      g[y * W + x] = Math.sqrt(gx * gx + gy * gy);
      var s1 = 0, s2 = 0;
      for (dy = -2; dy <= 2; dy++) for (dx = -2; dx <= 2; dx++) { var v = at(L, y + dy, x + dx); s1 += v; s2 += v * v; }
      mu[y * W + x] = s1 / 25; mu2[y * W + x] = s2 / 25;
    }
    var gm = norm01(g), vr = new Float64Array(n), db = new Float64Array(n), i;
    for (i = 0; i < n; i++) { vr[i] = Math.max(mu2[i] - mu[i] * mu[i], 0); db[i] = Math.exp(-5 * L[i]); }
    vr = norm01(vr); db = norm01(db);
    var Wt = new Float64Array(n);
    for (i = 0; i < n; i++) Wt[i] = Math.max(0.80 * gm[i] + 0.13 * vr[i] + 0.07 * db[i], 1e-8);
    return Wt;
  }
  function textureMask(L, H, W, ratio, rnd) {
    var N = H * W, K = Math.max(1, Math.round(ratio * N)), Wt = textureImportance(L, H, W), i, tot = 0;
    for (i = 0; i < N; i++) tot += Wt[i];
    var sorted = Float64Array.from(Wt).sort().reverse(), cum = 0, nimp = 0;
    for (i = 0; i < N; i++) { cum += sorted[i] / tot; if (cum >= 0.5) { nimp = i; break; } }
    nimp = Math.max(nimp + 1, 1);
    var impRatio = Math.min(Math.max(nimp / K, 0.30), 0.75);
    var Kimp = Math.floor(K * impRatio), Kuni = K - Kimp;
    // weighted sampling without replacement (Efraimidis-Spirakis keys) == sequential p-proportional draws
    var keys = new Float64Array(N), order = new Int32Array(N);
    for (i = 0; i < N; i++) { keys[i] = Math.log(rnd() || 1e-300) / (Wt[i] / tot); order[i] = i; }
    order.sort(function (a, b) { return keys[b] - keys[a]; });
    var m = new Uint8Array(N);
    for (i = 0; i < Kimp; i++) m[order[i]] = 1;
    var ngen = Math.min(Kuni * 6, N * 2), seen = new Uint8Array(N), added = 0;
    for (i = 1; i <= ngen && added < Kuni; i++) {
      var c = Math.min(Math.floor(halton(i, 2) * W), W - 1), r = Math.min(Math.floor(halton(i, 3) * H), H - 1), lin = r * W + c;
      if (seen[lin]) continue; seen[lin] = 1;
      if (m[lin]) continue;
      m[lin] = 1; added++;
    }
    if (added < Kuni) {
      var avail = []; for (i = 0; i < N; i++) if (!m[i]) avail.push(i);
      for (i = 0; i < Kuni - added && avail.length; i++) { var j = Math.floor(rnd() * avail.length); m[avail[j]] = 1; avail[j] = avail[avail.length - 1]; avail.pop(); }
    }
    return m;
  }

  // Nearest-sample fill (multi-source BFS, 4-connected) -- a simple stand-in for spatial completion
  function nnFill(vals, mask, H, W) {
    var N = H * W, out = new Float32Array(N), q = new Int32Array(N), head = 0, tail = 0, done = new Uint8Array(N), i;
    for (i = 0; i < N; i++) if (mask[i]) { out[i] = vals[i]; done[i] = 1; q[tail++] = i; }
    if (!tail) return out.fill(NaN);
    while (head < tail) {
      var p = q[head++], y = (p / W) | 0, x = p - y * W, v = out[p];
      if (x > 0 && !done[p - 1]) { done[p - 1] = 1; out[p - 1] = v; q[tail++] = p - 1; }
      if (x < W - 1 && !done[p + 1]) { done[p + 1] = 1; out[p + 1] = v; q[tail++] = p + 1; }
      if (y > 0 && !done[p - W]) { done[p - W] = 1; out[p - W] = v; q[tail++] = p - W; }
      if (y < H - 1 && !done[p + W]) { done[p + W] = 1; out[p + W] = v; q[tail++] = p + W; }
    }
    return out;
  }

  // ------------------------------------------------------------------------------------------
  // Compact data bundles (.sprc): optional gzip, b'SPRC', u32 header length, JSON header, blocks
  // ------------------------------------------------------------------------------------------
  function parseBundle(buf) {
    if (buf[0] !== 0x53 || buf[1] !== 0x50 || buf[2] !== 0x52 || buf[3] !== 0x43) throw new Error('not an SPRC bundle');
    var hlen = new DataView(buf.buffer, buf.byteOffset + 4, 4).getUint32(0, true);
    var head = JSON.parse(new TextDecoder().decode(buf.subarray(8, 8 + hlen)));
    var base = 8 + hlen, out = { meta: head.meta, arrays: {} };
    head.arrays.forEach(function (a) {
      var d = buf.subarray(base + a.offset, base + a.offset + a.length), n = a.shape[0] * a.shape[1], v, i;
      if (a.kind === 'u16s') {
        v = new Float32Array(n);
        for (i = 0; i < n; i++) { var q = d[i] | (d[n + i] << 8); v[i] = q ? q * a.scale : NaN; }
      } else if (a.kind === 'u8') {
        v = new Float32Array(n);
        for (i = 0; i < n; i++) v[i] = d[i] * a.scale;
      } else if (a.kind === 'bits') {
        v = new Uint8Array(n);
        for (i = 0; i < n; i++) v[i] = (d[i >> 3] >> (7 - (i & 7))) & 1;
      }
      out.arrays[a.name] = { data: v, H: a.shape[0], W: a.shape[1], kind: a.kind };
    });
    return out;
  }
  function gunzipIfNeeded(u8) {
    if (u8[0] === 0x1f && u8[1] === 0x8b) {
      if (typeof DecompressionStream === 'undefined') return Promise.reject(new Error('This browser lacks DecompressionStream; please use a current browser.'));
      var stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Response(stream).arrayBuffer().then(function (b) { return new Uint8Array(b); });
    }
    return Promise.resolve(u8);
  }
  function loadBundle(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + url);
      return r.arrayBuffer();
    }).then(function (b) { return gunzipIfNeeded(new Uint8Array(b)); }).then(parseBundle);
  }

  // ------------------------------------------------------------------------------------------
  // Colour maps
  // ------------------------------------------------------------------------------------------
  var LUTS = {};
  function lut(name) {
    if (LUTS[name]) return LUTS[name];
    var a = new Uint8Array(768);
    if (name === 'gray') { for (var g = 0; g < 256; g++) a[3 * g] = a[3 * g + 1] = a[3 * g + 2] = g; }
    else {
      var hex = root.SPARC_CMAPS[name];
      for (var i = 0; i < 768; i++) a[i] = parseInt(hex.substr(2 * i, 2), 16);
    }
    return (LUTS[name] = a);
  }
  function colorize(vals, n, cmap, vmin, vmax, img, nanRGB) {
    var L = lut(cmap), d = img.data, sc = 255 / (vmax - vmin), nan = nanRGB || [222, 222, 222];
    for (var i = 0; i < n; i++) {
      var v = vals[i], o = 4 * i;
      if (v !== v) { d[o] = nan[0]; d[o + 1] = nan[1]; d[o + 2] = nan[2]; d[o + 3] = 255; continue; }
      var k = Math.round((v - vmin) * sc); if (k < 0) k = 0; if (k > 255) k = 255;
      d[o] = L[3 * k]; d[o + 1] = L[3 * k + 1]; d[o + 2] = L[3 * k + 2]; d[o + 3] = 255;
    }
    return img;
  }
  function cmapCss(name, t) { var L = lut(name), k = Math.max(0, Math.min(255, Math.round(t * 255))); return 'rgb(' + L[3 * k] + ',' + L[3 * k + 1] + ',' + L[3 * k + 2] + ')'; }

  root.SPARC = {
    NBINS: NBINS, DEPTH_MAX: DEPTH_MAX, BIN_M: BIN_M, BIN_S: BIN_S, PSF_SIGMA_BINS: PSF_SIGMA_BINS, PSF_LEN: PSF_LEN,
    K_FIXED: K_FIXED, S_SPARSE: S_SPARSE, IRF: IRF, SIM_PSF: SIM_PSF,
    makeRng: makeRng, poisson: poisson, fluxMaps: fluxMaps, simulatePixel: simulatePixel, expectedRate: expectedRate,
    tfcBasis: tfcBasis, chBasis: chBasis, makeFixedCode: makeFixedCode, encodeFixed: encodeFixed,
    decodeFixedZNCC: decodeFixedZNCC, decodeFRH_MF: decodeFRH_MF, reconFixed: reconFixed,
    initSTC: initSTC, encodeSTC: encodeSTC, decodeSTC_MF: decodeSTC_MF, decodeSTC_NCC: decodeSTC_NCC, reconSTC: reconSTC,
    stc: function () { return STC; },
    uniformMask: uniformMask, textureMask: textureMask, textureImportance: textureImportance, nnFill: nnFill,
    parseBundle: parseBundle, loadBundle: loadBundle, gunzipIfNeeded: gunzipIfNeeded,
    lut: lut, colorize: colorize, cmapCss: cmapCss
  };
})(typeof self !== 'undefined' ? self : this);
