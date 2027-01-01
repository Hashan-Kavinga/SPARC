#!/usr/bin/env python3
"""Headless-browser checks for the project page.

  python tools/make_test_vectors.py     # once
  python tools/run_checks.py            # serves the repo on a local port, then:
     1. runs tools/check_core.html (JS port vs numpy reference vectors)
     2. loads index.html, exercises the interactive widgets, records console errors / failed requests,
        and saves screenshots (desktop + mobile width) to tools/_shots/

Uses the system Chrome (or Edge) through Playwright, so no browser download is needed.
"""
import functools, http.server, json, socketserver, sys, threading
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / 'tools/_shots'


def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    h.log_message = lambda *a, **k: None
    httpd = socketserver.ThreadingTCPServer(('127.0.0.1', 0), h)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, httpd.server_address[1]


def launch(p):
    for ch in ('chrome', 'msedge'):
        try:
            return p.chromium.launch(channel=ch, headless=True)
        except Exception as e:  # noqa
            last = e
    raise last


def main():
    SHOTS.mkdir(exist_ok=True)
    httpd, port = serve()
    base = f'http://127.0.0.1:{port}'
    fails = []
    with sync_playwright() as p:
        br = launch(p)
        # ---- 1. numerical checks
        pg = br.new_page()
        pg.goto(base + '/tools/check_core.html')
        pg.wait_for_function('window.__results !== undefined', timeout=120000)
        r = pg.evaluate('window.__results')
        print(json.dumps({k: v for k, v in r.items()}, indent=1)[:3000])
        if not r.get('ok'):
            fails.append('core checks crashed')
        else:
            mm = r['mismatches']
            # CH templates are flat inside each coarse box, so argmax ties are broken by FFT round-off in
            # numpy; only require the same coarse box (1024 / 8 = 128 bins)
            bad_ch = [m for m in mm.pop('ch') if m[1] // 128 != m[2] // 128]
            if bad_ch: fails.append(f'CH box mismatches {bad_ch}')
            for k, v in mm.items():
                if v:
                    print(f'  {k}: {len(v)} mismatches of {r["n_cases"]}', v[:5])
            if sum(len(v) for v in mm.values()) > 2:
                fails.append('decoder mismatches')
            if r['tex_max_abs_diff'] > 1e-3: fails.append('texture map differs')
            if r['sim_peak_bin'] != r['expected_peak_bin']: fails.append('sim peak')
            if abs(r['sim_mean_photons'] - 14) > 0.15: fails.append('sim mean')
            if abs(r['bundle_rmse_js'] - r['bundle_rmse_file']) > 2e-4: fails.append('bundle rmse')
        pg.close()

        # ---- 2. page smoke test
        for name, vp in (('desktop', dict(width=1280, height=900)), ('mobile', dict(width=390, height=844))):
            ctx = br.new_context(viewport=vp, device_scale_factor=1)
            pg = ctx.new_page()
            errors, failed = [], []
            pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
            pg.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
            pg.on('requestfailed', lambda q: failed.append(q.url))
            pg.on('response', lambda q: failed.append(f'{q.status} {q.url}') if q.status >= 400 else None)
            pg.goto(base + '/index.html', wait_until='networkidle')
            pg.wait_for_function('window.__sparcReady === true', timeout=60000)
            # explorer: switch settings, probe a pixel
            pg.click('#ex-rho button[data-v="0.125"]')
            pg.click('#ex-flux button[data-v="(10,1000)"]')
            pg.wait_for_timeout(300)
            pg.locator('#ex-stage').scroll_into_view_if_needed()
            box = pg.locator('#ex-stage').bounding_box()
            pg.mouse.click(box['x'] + box['width'] * 0.3, box['y'] + box['height'] * 0.6)
            pg.wait_for_timeout(500)
            probe = pg.inner_text('#probe-values')
            if 'SPARC' not in probe: fails.append(f'{name}: probe empty')
            pg.click('#ex-dataset button[data-v="real"]')
            pg.wait_for_timeout(800)
            pg.locator('#ex-stage').scroll_into_view_if_needed()
            box = pg.locator('#ex-stage').bounding_box()
            pg.mouse.click(box['x'] + box['width'] * 0.7, box['y'] + box['height'] * 0.5)
            pg.wait_for_timeout(300)
            pg.click('#ex-dataset button[data-v="eventscape"]')
            pg.wait_for_timeout(500)
            # RD plot hover
            pg.locator('#rd-svg').scroll_into_view_if_needed()
            rd = pg.locator('#rd-svg').bounding_box()
            pg.mouse.move(rd['x'] + rd['width'] * 0.5, rd['y'] + rd['height'] * 0.5)
            pg.wait_for_timeout(200)
            # playground: run default sample
            pg.click('#pg-run')
            pg.wait_for_function("document.querySelector('#pg-status').dataset.state === 'done'", timeout=120000)
            res = pg.inner_text('#pg-results')
            if 'RMSE' not in res: fails.append(f'{name}: playground produced no table')
            pg.screenshot(path=str(SHOTS / f'{name}_full.png'), full_page=True)
            for sec in ('explorer', 'rd', 'playground'):
                pg.locator('#' + sec).screenshot(path=str(SHOTS / f'{name}_{sec}.png'))
            print(f'[{name}] console errors: {errors}')
            print(f'[{name}] failed requests: {failed}')
            print(f'[{name}] playground results:\n{res}')
            if errors: fails.append(f'{name}: console errors')
            if failed: fails.append(f'{name}: failed requests')
            ctx.close()
        br.close()
    httpd.shutdown()
    print('FAIL: ' + '; '.join(fails) if fails else 'ALL CHECKS PASSED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
