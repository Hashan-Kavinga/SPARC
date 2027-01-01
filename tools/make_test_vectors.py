#!/usr/bin/env python3
"""Reference outputs for checking the in-browser port (static/js/sparc-core.js) against numpy.

Re-implements, with numpy, the functions of the paper's evaluation code that the page ports
(compression_lib.truncated_fourier_real_basis / coarse_histogram_matrix / gaussian_pulse_circular /
circular_corr / matched_filter_peak_circular, the Eq. 6 ZNCC decoders, top-s sparse encoding with
W_eff, generate_mask._build_texture_aware_mask importance map) and writes tools/test_vectors.json.
Run tools/run_checks.py afterwards (headless browser) to compare.
"""
import json
from pathlib import Path
import numpy as np
import cv2

HERE = Path(__file__).resolve().parent
DATA = HERE.parent / 'static/data'
N = 1024
DEPTH_MAX = 6.0
C = 3e8
BIN_S = 2 * DEPTH_MAX / C / N
SIG_B = 0.27 / (BIN_S * 1e9)
PSF_LEN = int(np.ceil(6 * SIG_B))


def gaussian_pulse_circular(t_domain, mu, sigma):
    dt = t_domain[1] - t_domain[0]
    n = len(t_domain)
    tau = t_domain[-1] + dt
    ext = np.arange(-tau, 2 * tau, dt)
    p = np.exp(-np.square((ext - mu) / sigma))
    pulse = p[0:n] + p[n:2 * n] + p[2 * n:3 * n]
    return pulse / pulse.sum()


def circular_corr(v1, v2, axis=-1):
    return np.fft.ifft(np.fft.fft(v1, axis=axis).conj() * np.fft.fft(v2, axis=axis), axis=axis).real


def tfc(K):
    n = np.arange(N, dtype=np.float32); rows = []; f = 1
    while len(rows) < K:
        rows.append(np.cos(2 * np.pi * f * n / N))
        if len(rows) >= K: break
        rows.append(np.sin(2 * np.pi * f * n / N)); f += 1
    W = np.vstack(rows[:K]).astype(np.float32)
    W = W - W.mean(axis=1, keepdims=True)
    return W / (np.linalg.norm(W, axis=1, keepdims=True) + 1e-12)


def ch(K):
    e = np.round(np.linspace(0, N, K + 1)).astype(int); W = np.zeros((K, N), np.float32)
    for k in range(K): W[k, e[k]:e[k + 1]] = 1
    return W


def zn(v, axis=0):
    v = v - v.mean(axis=axis, keepdims=True)
    return v / (np.linalg.norm(v, axis=axis, keepdims=True) + 1e-8)


def zncc_fixed(y, Wb, h):
    B = Wb.astype(np.float64) @ y
    Ch = circular_corr(h[:, None], Wb.T, axis=0).T
    return int(np.argmax(zn(Ch).T @ zn(B[:, None])[:, 0]))


def mf_peak(y, h):
    h = h / np.max(np.abs(h))
    corr = np.fft.ifft(np.fft.fft(y) * np.conj(np.fft.fft(np.flip(h)))).real
    return int(np.argmax(corr))


def stc_encode(W, y, s=4):
    x = W @ y
    top = np.argsort(np.abs(x))[-s:]
    idx = np.sort(top)
    return idx, x[idx], x


def stc_ncc(W, idx, val, h):
    """zncc_depth_eq6_sparse_atoms(..., zero_mean=False): the plain-NCC ("Ours_NCC") variant."""
    atoms = W[idx]                                                   # (s, N)
    ah = np.fft.ifft(np.conj(np.fft.fft(h))[None] * np.fft.fft(atoms, axis=-1), axis=-1).real
    ah = ah / (np.linalg.norm(ah, axis=0, keepdims=True) + 1e-8)
    v = val[:, None] / (np.linalg.norm(val) + 1e-8)
    return int(np.argmax((ah * v).sum(axis=0)))


def main():
    W = np.fromfile(DATA / 'stc_W_eff_79x1024.f32', dtype='<f4').reshape(79, N).astype(np.float64)
    Wp = W.T @ np.linalg.inv(W @ W.T)
    t = np.arange(N) * BIN_S
    h = gaussian_pulse_circular(t, 0.0, SIG_B * BIN_S)
    T, Cb = tfc(8), ch(8)
    # simulation PSF exactly as the paper's simulator
    tt = np.arange(PSF_LEN, dtype=np.float32); mu = (PSF_LEN - 1) / 2
    psf = np.exp(-0.5 * ((tt - mu) / SIG_B) ** 2); psf /= psf.sum(); peak = int(np.argmax(psf))
    rng = np.random.default_rng(7)
    cases = []
    for c in range(48):
        S, eta = [(10, 4), (20, 20), (15, 150), (10, 1000)][c % 4]
        depth = float(rng.uniform(1.2, 4.8))
        rb = int(np.clip(np.round(depth * 2 / C / BIN_S), 1, N))
        rate = np.zeros(N); rate[:PSF_LEN] = psf * S; rate += eta / N
        rate = np.roll(rate, ((rb - 1) - peak) % N)
        y = rng.poisson(rate).astype(np.float64)
        idx, val, x = stc_encode(W, y)
        xs = np.zeros(79); xs[idx] = val
        cases.append(dict(
            depth=depth, S=S, eta=eta, y=[int(v) for v in y], rb=rb,
            frh_mf=mf_peak(y, h), tfc=zncc_fixed(y, T, h), ch=zncc_fixed(y, Cb, h),
            stc_idx=[int(i) for i in idx], stc_val=[float(v) for v in val],
            stc_mf=mf_peak(Wp @ xs, h), stc_ncc=stc_ncc(W, idx, val, h),
            B_tfc=[float(v) for v in T.astype(np.float64) @ y]))
    # texture-aware importance map on a real scene crop
    import scipy.io as sio
    from build_data import ES, FRAME
    L = sio.loadmat(ES / f'learned_compressive250_ours/results_idx2/sequence_1/gt_refl/{FRAME}_gt_refl.mat')['gt_refl']
    L = L[64:128, 128:256].astype(np.float32)

    def n01(x):
        lo, hi = x.min(), x.max(); return np.zeros_like(x) if hi == lo else (x - lo) / (hi - lo)
    Ls = cv2.GaussianBlur(L, (0, 0), 1.0)
    gm = n01(np.sqrt(cv2.Sobel(Ls, cv2.CV_32F, 1, 0, ksize=3) ** 2 + cv2.Sobel(Ls, cv2.CV_32F, 0, 1, ksize=3) ** 2))
    f = np.ones((5, 5), np.float32) / 25
    m1 = cv2.filter2D(L, -1, f); m2 = cv2.filter2D(L ** 2, -1, f)
    Wt = np.maximum(0.8 * gm + 0.13 * n01(np.maximum(m2 - m1 ** 2, 0)) + 0.07 * n01(np.exp(-5 * L)), 1e-8)
    out = dict(cases=cases, irf_head=[float(v) for v in h[:5]], tex=dict(H=64, W=128, L=[float(v) for v in L.ravel()],
                                                                       Wt=[float(v) for v in Wt.ravel()]))
    (HERE / 'test_vectors.json').write_text(json.dumps(out))
    print('wrote', len(cases), 'cases')


if __name__ == '__main__':
    main()
