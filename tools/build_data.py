#!/usr/bin/env python3
"""Build the compact data files used by the interactive project page.

Not needed to *serve* the page -- the outputs are committed under static/data/.
Kept here so the data can be regenerated / audited.

Inputs (local copies; nothing is written outside OUT):
  PAPER   camera-ready LaTeX sources (tables are parsed straight from the .tex)
  ES      per-frame SPARC (STC + sparseSPADnet) outputs on the EventScape test set,
          copied read-only from Gilbreth compression_results/learned_compressive{125,250}_ours/
          results_idx{2,4,9,10}/sequence_*/{gt_depth,gt_refl,mask,pred_depth,pred_refl}/0010_*.mat
  SUMM    the matching summary.mat files (used to cross-check per-frame RMSE)
  REAL    real SP-LiDAR outputs (results_new/real_wacv{1,2}_250[_csph1d])
  WEFF    learned pruned sparsifying transform W_pruned.mat (79 x 1024)

Usage:  python tools/build_data.py
"""
import gzip, io, json, os, re, struct, sys
from pathlib import Path

import numpy as np
import scipy.io as sio
from PIL import Image

HOME = Path(os.environ.get('SPARC_HOME', str(Path.home())))  # override with SPARC_HOME
PAPER = HOME / 'OneDrive/Desktop/WACV_Compression_Resubmission/SPARC_CameraReady_Clean'
TMP = HOME / 'sparc_web_tmp'
ES = TMP / 'es'
BL = TMP / 'bl'      # classical baselines: depot .../logs/baselines/baseline_eval_K8_{125,250}p_{idx}idx/
BIN_M = 6.0 / 1024   # one histogram bin (5.86 mm)
SUMM = TMP / 'gil'
REAL = HOME / 'OneDrive/Desktop/results_new'
WEFF = TMP / 'gil/W_pruned.mat'
OUT = Path(__file__).resolve().parent.parent / 'static/data'

DEPTH_SCALE = 1e-4          # uint16 step = 0.1 mm
FLUX = [(2, '(10,4)', 10, 4), (4, '(20,20)', 20, 20), (9, '(15,150)', 15, 150), (10, '(10,1000)', 10, 1000)]
RHOS = [(125, 0.125), (250, 0.25)]
SEQS = ['1', '100', '120', '132', '230', '93']   # six visually different test sequences, frame 0010
FRAME = '0010'


# ----------------------------------------------------------------------------------------------
# Binary bundle: b'SPRC' | u32 header length | JSON header | (pad to 4) | blocks, whole thing gzip'd
# ----------------------------------------------------------------------------------------------
class Bundle:
    def __init__(self):
        self.arrays, self.blobs, self.off = [], [], 0

    def _add(self, name, kind, shape, raw, **extra):
        pad = (-self.off) % 4
        if pad:
            self.blobs.append(b'\0' * pad); self.off += pad
        self.arrays.append(dict(name=name, kind=kind, shape=list(shape), offset=self.off, length=len(raw), **extra))
        self.blobs.append(raw); self.off += len(raw)

    def depth(self, name, d, scale=DEPTH_SCALE):
        d = np.asarray(d, np.float64)
        q = np.where(np.isfinite(d) & (d > 0), np.round(d / scale), 0).clip(0, 65535).astype('<u2')
        # byte-shuffled: all low bytes, then all high bytes (gzip-friendlier); JS re-interleaves
        raw = np.ascontiguousarray(q).ravel().view(np.uint8).reshape(-1, 2).T.copy().tobytes()
        self._add(name, 'u16s', d.shape, raw, scale=scale, unit='m')
        return q.astype(np.float64) * scale

    def u8(self, name, a, scale=1 / 255):
        q = np.round(np.asarray(a, np.float64) / scale).clip(0, 255).astype(np.uint8)
        self._add(name, 'u8', a.shape, q.tobytes(), scale=scale)
        return q * scale

    def bits(self, name, m):
        m = np.asarray(m).astype(bool)
        self._add(name, 'bits', m.shape, np.packbits(m.ravel()).tobytes())

    def write(self, path, meta):
        head = json.dumps(dict(meta=meta, arrays=self.arrays), separators=(',', ':')).encode()
        pad = (-(8 + len(head))) % 4
        head += b' ' * pad
        body = b'SPRC' + struct.pack('<I', len(head)) + head + b''.join(self.blobs)
        # mtime=0 -> reproducible bytes
        with open(path, 'wb') as f:
            with gzip.GzipFile(fileobj=f, mode='wb', compresslevel=9, mtime=0) as g:
                g.write(body)
        return os.path.getsize(path)


def loadmat(p):
    return {k: v for k, v in sio.loadmat(p).items() if not k.startswith('__')}


# ----------------------------------------------------------------------------------------------
# Paper tables, parsed from the .tex (so the page numbers are the paper's numbers verbatim)
# ----------------------------------------------------------------------------------------------
def tex_table_rows(tex, label):
    """Return list of (cells, bold_flags) for data rows of the tabular containing \\label{label}."""
    i = tex.index('\\label{%s}' % label)
    s = tex.rfind('\\begin{tabular}', 0, i)
    e = tex.index('\\end{tabular}', s)
    body = tex[s:e]
    body = body[body.index('\\midrule'):]
    rows = []
    for line in re.split(r'\\\\', body):
        line = re.sub(r'\\(midrule|bottomrule|hline|cline\{[^}]*\}|toprule)', '', line)
        line = re.sub(r'\\multirow\{[^}]*\}\{[^}]*\}\{\\rotatebox\{90\}\{\\textit\{\\small\{(\w+)\}[^}]*\}\}\}', r'\1', line)
        line = re.sub(r'\\multirow\{[^}]*\}\{[^}]*\}\{(\w+)\}', r'\1', line)
        line = line.replace('\n', ' ').strip()
        if not line or '&' not in line:
            continue
        cells, bold = [], []
        for c in line.split('&'):
            c = c.strip()
            b = ('\\textbf' in c) or ('\\mathbf' in c)
            c = re.sub(r'\\(textbf|mathbf)\{([^}]*)\}', r'\2', c).replace('$', '').strip()
            cells.append(c); bold.append(b)
        rows.append((cells, bold))
    return rows


def num(c):
    return float(c)


def parse_tables():
    main = (PAPER / 'sec/experiments_and_results.tex').read_text(encoding='utf-8')
    supp = (PAPER / 'sec/supplementary.tex').read_text(encoding='utf-8')
    flux = [f[1] for f in FLUX]
    rhos = [0.125, 0.25, 0.5, 1.0]
    T = {}

    def grid(rows, first_col_is_method=True):
        out = {}
        for cells, bold in rows:
            m = cells[0]
            vals = cells[1:]
            assert len(vals) == 16, (m, vals)
            out[m] = {}
            for j, v in enumerate(vals):
                out[m].setdefault(flux[j // 4], {})[str(rhos[j % 4])] = dict(v=num(v), s=v, best=bold[1 + j])
        return out

    T['eventscape_depth_rmse'] = dict(
        source='Main paper, Tab. 2', metric='Depth RMSE (m)', lower_better=True,
        data=grid(tex_table_rows(main, 'tab:rmse_comparison')))

    def two_metric(rows):
        out, cur = {}, None
        for cells, bold in rows:
            if cells[0] in ('PSNR', 'SSIM'):
                cur = cells[0]
            m, vals, bb = cells[1], cells[2:], bold[2:]
            assert len(vals) == 16
            for j, v in enumerate(vals):
                out.setdefault(cur, {}).setdefault(m, {}).setdefault(flux[j // 4], {})[str(rhos[j % 4])] = \
                    dict(v=num(v), s=v, best=bb[j])
        return out

    rr = two_metric(tex_table_rows(main, 'tab:refl_comparison'))
    T['eventscape_refl_psnr'] = dict(source='Main paper, Tab. 3', metric='Reflectivity PSNR (dB)',
                                     lower_better=False, data=rr['PSNR'])
    T['eventscape_refl_ssim'] = dict(source='Main paper, Tab. 3', metric='Reflectivity SSIM',
                                     lower_better=False, data=rr['SSIM'])
    T['middlebury_depth_rmse'] = dict(source='Supplement, Tab. 7', metric='Depth RMSE (m)',
                                      lower_better=True, data=grid(tex_table_rows(supp, 'tab:middlebury_rmse')))
    mr = two_metric(tex_table_rows(supp, 'tab:middlebury_refl'))
    T['middlebury_refl_psnr'] = dict(source='Supplement, Tab. 8', metric='Reflectivity PSNR (dB)',
                                     lower_better=False, data=mr['PSNR'])
    T['middlebury_refl_ssim'] = dict(source='Supplement, Tab. 8', metric='Reflectivity SSIM',
                                     lower_better=False, data=mr['SSIM'])

    # Tab. 1: representation-level comparison on Middlebury (common decoder)
    rows = tex_table_rows(main, 'tab:middlebury_rho_ablation')
    cols = [(f, s) for f in flux[:3] for s in ('WMI, \\rho=0.5', 'WMI, \\rho=1', 'No WMI, \\rho=1')]
    t1, dec = [], None
    for cells, bold in rows:
        if cells[0]:
            dec = cells[0]
        vals = cells[2:]
        assert len(vals) == 9, cells
        t1.append(dict(decode=dec, method=cells[1], cells=[dict(v=num(v), s=v, best=b) for v, b in zip(vals, bold[2:])]))
    T['middlebury_representation'] = dict(source='Main paper, Tab. 1',
                                          metric='Depth RMSE (m)', columns=[dict(flux=f, setting=s) for f, s in cols],
                                          rows=t1)

    rows = tex_table_rows(main, 'tab:texture_vs_uniform')
    tv = []
    for cells, bold in rows:
        vals = cells[1:]
        assert len(vals) == 12
        tv.append(dict(sampling=cells[0], cells=[dict(v=num(v), s=v, best=b) for v, b in zip(vals, bold[1:])]))
    T['texture_vs_uniform'] = dict(source='Main paper, Tab. 4', rho=0.125,
                                   columns=[dict(flux=f, metric=m) for f in flux for m in ('RMSE', 'PSNR', 'SSIM')],
                                   rows=tv)
    T['real_data'] = dict(source='Main paper, Sec. 5.3 and Fig. 7', rho=0.25, s=4,
                          note='RMSE against a pseudo-reference recovered from the uncompressed long-dwell scan',
                          scenes={'penguin': {'SPARC': 0.0224, 'CSPH1D': 0.0238},
                                  'box': {'SPARC': 0.0223, 'CSPH1D': 0.0254}},
                          text_mm={'SPARC': [22.4, 22.3], 'CSPH1D': [23.8, 25.4]})
    T['flux_conditions'] = [dict(label=f[1], S=f[2], eta=f[3]) for f in FLUX]
    T['rhos'] = rhos
    T['bits'] = dict(n_bins=1024, s=4, K=79, coeff_bits=16, index_bits=7, stc_bits_per_px=92,
                     fixed_bits_per_px=128, raw_bits_per_px=8192,
                     source='Supplement, Bit-exact compression accounting')
    return T


# ----------------------------------------------------------------------------------------------
def build_eventscape(log):
    os.makedirs(OUT / 'eventscape', exist_ok=True)
    summ = {(r, i): loadmat(SUMM / f'summary_{r}_idx{i}.mat') for r, _ in RHOS for i, *_ in FLUX}
    scenes = []
    for seq in SEQS:
        b = Bundle()
        base = ES / f'learned_compressive250_ours/results_idx2/sequence_{seq}'
        gt = loadmat(base / f'gt_depth/{FRAME}_gt_depth.mat')['gt_depth_m'].astype(np.float64)
        gtr = loadmat(base / f'gt_refl/{FRAME}_gt_refl.mat')['gt_refl'].astype(np.float64)
        gtq = b.depth('gt_depth', gt)
        b.u8('gt_refl', gtr)
        H, W = gt.shape
        metrics = {}
        for r, rho in RHOS:
            m0 = None
            for i, lab, S, eta in FLUX:
                d = ES / f'learned_compressive{r}_ours/results_idx{i}/sequence_{seq}'
                mk = loadmat(d / f'mask/{FRAME}_mask.mat')['sample_mask'] if (d / 'mask').exists() else None
                if mk is None:
                    mk = loadmat(ES / f'learned_compressive{r}_ours/results_idx2/sequence_{seq}/mask/{FRAME}_mask.mat')['sample_mask']
                if m0 is None:
                    m0 = mk; b.bits(f'mask_{r}', mk)
                pd = loadmat(d / f'pred_depth/{FRAME}_pred_depth.mat')
                pr = loadmat(d / f'pred_refl/{FRAME}_pred_refl.mat')['refl_out'].astype(np.float64)
                q = b.depth(f'sparc_depth_{r}_{i}', pd['depth_out_m'])
                b.u8(f'sparc_refl_{r}_{i}', pr)
                rmse_file = float(pd['rmse_m'].ravel()[0]); mae_file = float(pd['mae_m'].ravel()[0])
                # cross-check against the summary.mat written by the test script
                k = int(FRAME)
                rmse_sum = float(summ[(r, i)][f'seq_sequence_{seq}_all_rmse_m'].ravel()[k])
                rmse_q = float(np.sqrt(np.mean((q - gtq) ** 2)))
                assert abs(rmse_file - rmse_sum) < 1e-9, (seq, r, i, rmse_file, rmse_sum)
                assert abs(rmse_q - rmse_file) < 2e-4, (seq, r, i, rmse_q, rmse_file)
                metrics.setdefault(str(rho), {})[lab] = dict(rmse=round(rmse_file, 5), mae=round(mae_file, 5),
                                                             set_mean_rmse=round(float(summ[(r, i)]['mean_rmse_m'].ravel()[0]), 5))
            log.append(f'  seq {seq} rho={rho}: sampled {int(m0.sum())}/{m0.size}')
        # classical baselines decoded with the common conventional decoder (+ WMI completion), same GT and masks
        cb, classical = Bundle(), {}
        for r, rho in RHOS:
            for i, lab, S, eta in FLUX:
                d = BL / f'baseline_eval_K8_{r}p_{i}idx'
                g2 = loadmat(d / f'TFC/sequence_{seq}/gt/{FRAME}_gt.mat')['gt_depth_m']
                m2 = loadmat(d / f'TFC/sequence_{seq}/mask/{FRAME}_mask.mat')['sample_mask']
                assert np.abs(g2 - gt).max() < 1e-5, ('baseline GT differs', seq, r, i)
                m_ours = loadmat(ES / f'learned_compressive{r}_ours/results_idx2/sequence_{seq}/mask/{FRAME}_mask.mat')['sample_mask']
                # same texture-aware strategy and budget; except for sequence 1 the random draw differs
                assert int(m2.sum()) == int(m_ours.sum())
                if i == FLUX[0][0]:
                    cb.bits(f'mask_{r}', m2)
                    classical.setdefault('mask_agreement', {})[str(rho)] = round(float((m2 == m_ours).mean()), 4)
                else:
                    assert (m2 == loadmat(BL / f'baseline_eval_K8_{r}p_{FLUX[0][0]}idx/TFC/sequence_{seq}/mask/{FRAME}_mask.mat')['sample_mask']).all()
                for meth in ('TFC', 'FRH'):
                    o = loadmat(d / f'{meth}/sequence_{seq}/full_out/{FRAME}_full_out.mat')
                    q = cb.depth(f'{meth.lower()}_depth_{r}_{i}', o['depth_wmi'], scale=BIN_M)
                    rm = float(o['rmse_wmi'].ravel()[0])
                    assert abs(float(np.sqrt(np.mean((o['depth_wmi'] - gt) ** 2))) - rm) < 1e-4
                    assert abs(float(np.sqrt(np.mean((q - gtq) ** 2))) - rm) < 3e-3
                    classical.setdefault(str(rho), {}).setdefault(lab, {})[meth] = dict(
                        rmse=round(rm, 5), mae=round(float(o['mae_wmi'].ravel()[0]), 5))
        csize = cb.write(OUT / f'eventscape/seq{seq}_classical.sprc', dict(dataset='EventScape', sequence=seq, frame=FRAME,
                                                                          H=H, W=W, quantization_m=BIN_M))
        log.append(f'  wrote seq{seq}_classical.sprc  {csize/1e6:.2f} MB')
        size = b.write(OUT / f'eventscape/seq{seq}.sprc', dict(dataset='EventScape', sequence=seq, frame=FRAME,
                                                              H=H, W=W))
        # thumbnail from the GT reflectivity (grayscale RGB proxy)
        Image.fromarray((gtr.clip(0, 1) * 255).astype(np.uint8)).resize((160, 80), Image.BILINEAR) \
            .save(OUT / f'eventscape/seq{seq}_thumb.jpg', quality=80)
        scenes.append(dict(id=f'seq{seq}', name=f'Sequence {seq}, frame {FRAME}', file=f'eventscape/seq{seq}.sprc',
                           classical_file=f'eventscape/seq{seq}_classical.sprc', classical=classical,
                           thumb=f'eventscape/seq{seq}_thumb.jpg', H=H, W=W, metrics=metrics))
        log.append(f'  wrote seq{seq}.sprc  {size/1e6:.2f} MB')
    return scenes


def crop_paper_rgb():
    """The reference RGB photographs exist only inside the paper figure: crop them from it."""
    im = np.asarray(Image.open(PAPER / 'figures/real_data_results.png').convert('RGB')).astype(int)
    out = []
    # panel 2 of each row, inside its black frame; frame located by dark-pixel runs
    for (y0, y1) in [(70, 335), (335, 595)]:
        sub = im[y0:y1, 255:535]
        dark = (sub.sum(axis=2) < 120)
        rows = np.where(dark.mean(axis=1) > 0.6)[0]
        cols = np.where(dark.mean(axis=0) > 0.6)[0]
        top = rows[rows < 40].max() + 1 if (rows < 40).any() else 0
        bot = rows[rows > sub.shape[0] - 40].min() if (rows > sub.shape[0] - 40).any() else sub.shape[0]
        lef = cols[cols < 40].max() + 1 if (cols < 40).any() else 0
        rig = cols[cols > sub.shape[1] - 40].min() if (cols > sub.shape[1] - 40).any() else sub.shape[1]
        out.append(Image.fromarray(sub[top + 1:bot - 1, lef + 1:rig - 1].astype(np.uint8)))
    return out


def build_real(log):
    os.makedirs(OUT / 'real', exist_ok=True)
    rgbs = crop_paper_rgb()
    scenes = []
    for n, (key, name) in enumerate([('real_wacv1_250', 'penguin'), ('real_wacv2_250', 'box')]):
        s = loadmat(REAL / key / 'sample_000_out.mat')
        c = loadmat(REAL / (key + '_csph1d') / 'sample_000_out.mat')
        b = Bundle()
        off = float(s['depth_offset_m'].ravel()[0])
        ref = s['pseudo_depth_m'].astype(np.float64) + off      # constant timing offset removed (median)
        b.depth('ref_depth', ref)
        b.depth('sparc_depth', s['depth_out_m'])
        b.u8('sparc_refl', s['refl_out'].astype(np.float64).clip(0, 1))
        b.depth('csph1d_depth', c['depth_out_m'])
        b.bits('mask', s['samp_mask'])
        assert (s['samp_mask'] == c['samp_mask']).all()
        H, W = s['depth_out_m'].shape
        lo = float(min(s['depth_vis_min_m'].ravel()[0], c['depth_vis_min_m'].ravel()[0]))
        hi = float(max(s['depth_vis_max_m'].ravel()[0], c['depth_vis_max_m'].ravel()[0]))
        size = b.write(OUT / f'real/{name}.sprc', dict(dataset='Real SP-LiDAR', scene=name, H=H, W=W,
                                                       offset_removed_m=off))
        rgbs[n].save(OUT / f'real/{name}_rgb.jpg', quality=88)
        scenes.append(dict(id=name, name=f'Real scan: {name}', file=f'real/{name}.sprc', rgb=f'real/{name}_rgb.jpg',
                           H=H, W=W, vis=[round(lo, 3), round(hi, 3)], sampled=int(s['samp_mask'].sum())))
        log.append(f'  wrote real/{name}.sprc {size/1e6:.2f} MB  vis {lo:.3f}-{hi:.3f}  offset {off:.4f}')
    return scenes


def build_weff(log):
    W = sio.loadmat(WEFF)['W_pruned'].astype('<f4')
    assert W.shape == (79, 1024)
    W.tofile(OUT / 'stc_W_eff_79x1024.f32')
    log.append(f'  wrote W_eff {W.shape} float32 {W.nbytes/1e3:.0f} kB')


def build_figure(log):
    im = Image.open(PAPER / 'figures/results_baselines.png')
    bg = Image.new('RGB', im.size, (255, 255, 255))
    bg.paste(im, mask=im.split()[3])
    w = 1800
    bg.resize((w, round(im.size[1] * w / im.size[0])), Image.LANCZOS).save(
        OUT.parent / 'images/fig_results_baselines.jpg', quality=85)
    log.append('  wrote images/fig_results_baselines.jpg')


if __name__ == '__main__':
    log = []
    T = parse_tables()
    with open(OUT / 'paper_tables.json', 'w') as f:
        json.dump(T, f, indent=1)
    es = build_eventscape(log)
    rl = build_real(log)
    build_weff(log)
    build_figure(log)
    with open(OUT / 'scenes.json', 'w') as f:
        json.dump(dict(eventscape=es, real=rl, depth_scale=DEPTH_SCALE,
                       flux=[dict(idx=i, label=l, S=S, eta=e) for i, l, S, e in FLUX],
                       rhos=[dict(code=r, rho=v) for r, v in RHOS]), f, indent=1)
    print('\n'.join(log))
