/* Playground worker: simulate SP-LiDAR histograms, compress with each temporal code, decode, fill. */
/* global SPARC */
importScripts('sparc-core.js');

var codes = null;

self.onmessage = function (e) {
  var msg = e.data;
  if (msg.type === 'init') {
    SPARC.initSTC(new Float32Array(msg.W), 79);
    codes = { tfc: SPARC.makeFixedCode(SPARC.tfcBasis(SPARC.K_FIXED)), ch: SPARC.makeFixedCode(SPARC.chBasis(SPARC.K_FIXED)) };
    self.postMessage({ type: 'ready' });
    return;
  }
  if (msg.type === 'run') {
    try { run(msg.p); } catch (err) { self.postMessage({ type: 'error', message: String(err && err.message || err) }); }
  }
};

function run(p) {
  var t0 = Date.now(), H = p.H, W = p.W, N = H * W, i;
  var rnd = SPARC.makeRng(p.seed);
  var depth = p.depth, refl = p.refl;
  var fl = SPARC.fluxMaps(refl, N, p.S, p.eta);
  var mask = p.rho >= 1 ? new Uint8Array(N).fill(1)
    : (p.sampling === 'texture' ? SPARC.textureMask(p.guide, H, W, p.rho, rnd) : SPARC.uniformMask(H, W, p.rho, rnd));
  var keys = ['frh', 'stc_mf', 'stc_ncc', 'tfc', 'ch'], raw = {};
  keys.forEach(function (k) { raw[k] = new Float32Array(N).fill(NaN); });
  var counts = new Uint16Array(SPARC.NBINS), nz = new Int32Array(SPARC.NBINS), corr = new Float64Array(SPARC.NBINS);
  var Bt = new Float64Array(SPARC.K_FIXED), Bc = new Float64Array(SPARC.K_FIXED), x = new Float64Array(79);
  var nSamp = 0, photons = 0, step = Math.max(1, Math.floor(N / 40));
  for (i = 0; i < N; i++) {
    if (i % step === 0) self.postMessage({ type: 'progress', f: i / N });
    if (!mask[i]) continue;
    nSamp++;
    var d = depth[i];
    if (!(d > 0)) d = 0;                                   // invalid pixel: return pulse at bin 1
    for (var t = 0; t < SPARC.NBINS; t++) counts[t] = 0;
    var nnz = SPARC.simulatePixel(d, fl.sig[i], fl.bg[i], rnd, counts, nz);
    for (t = 0; t < nnz; t++) photons += counts[nz[t]];
    raw.frh[i] = SPARC.decodeFRH_MF(counts, nz, nnz, corr) * SPARC.BIN_M;
    var code = SPARC.encodeSTC(counts, nz, nnz, SPARC.S_SPARSE, x);
    raw.stc_mf[i] = SPARC.decodeSTC_MF(code) * SPARC.BIN_M;
    raw.stc_ncc[i] = SPARC.decodeSTC_NCC(code) * SPARC.BIN_M;
    raw.tfc[i] = SPARC.decodeFixedZNCC(codes.tfc, SPARC.encodeFixed(codes.tfc, counts, nz, nnz, Bt)) * SPARC.BIN_M;
    raw.ch[i] = SPARC.decodeFixedZNCC(codes.ch, SPARC.encodeFixed(codes.ch, counts, nz, nnz, Bc)) * SPARC.BIN_M;
  }
  var out = {}, transfer = [];
  keys.forEach(function (k) {
    var f = p.rho >= 1 ? raw[k] : SPARC.nnFill(raw[k], mask, H, W);
    var se = 0, ae = 0, n = 0, err = new Float32Array(N);
    for (var j = 0; j < N; j++) {
      var g = depth[j];
      if (!(g > 0)) { err[j] = NaN; continue; }
      var e = f[j] - g; err[j] = Math.abs(e); se += e * e; ae += Math.abs(e); n++;
    }
    out[k] = { depth: f, err: err, rmse: Math.sqrt(se / Math.max(n, 1)), mae: ae / Math.max(n, 1) };
    transfer.push(f.buffer, err.buffer);
  });
  transfer.push(mask.buffer);
  self.postMessage({ type: 'done', H: H, W: W, mask: mask, methods: out, nSampled: nSamp,
    meanPhotons: photons / Math.max(nSamp, 1), ms: Date.now() - t0 }, transfer);
}
