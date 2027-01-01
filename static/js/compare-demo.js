// Comparison section: full frames and zoomed crops of ground truth, DFT, uniform and SPARC. Images from tools/make_compare_images.py.
(function () {
  'use strict';
  var DIR = './static/images/compare/', W = 512, H = 256, ZW = 128, ZH = 80;
  var SCENES = [187, 253, 230, 120, 93, 36];
  var ZOOM = { 187: [88, 84], 253: [224, 36], 230: [196, 84], 120: [128, 66], 93: [150, 72], 36: [184, 40] };
  // depth RMSE in m: [mean over the six scenes, then the shown frame of each scene in SCENES order]
  var RMSE = {"dft_125_2":[0.163,0.109,0.195,0.199,0.184,0.13,0.169],"dft_125_4":[0.159,0.109,0.191,0.194,0.173,0.123,0.168],"dft_125_9":[0.201,0.15,0.237,0.251,0.216,0.152,0.214],"dft_125_10":[0.326,0.324,0.302,0.367,0.28,0.228,0.32],"uniform_125_2":[0.152,0.104,0.202,0.174,0.156,0.125,0.144],"uniform_125_4":[0.148,0.101,0.193,0.169,0.154,0.119,0.131],"uniform_125_9":[0.153,0.107,0.201,0.187,0.162,0.121,0.147],"uniform_125_10":[0.205,0.15,0.243,0.253,0.242,0.16,0.228],"sparc_125_2":[0.121,0.081,0.154,0.132,0.135,0.1,0.109],"sparc_125_4":[0.118,0.079,0.152,0.13,0.131,0.099,0.109],"sparc_125_9":[0.124,0.082,0.16,0.14,0.137,0.098,0.116],"sparc_125_10":[0.172,0.134,0.208,0.202,0.222,0.136,0.156],"dft_250_2":[0.152,0.1,0.178,0.186,0.182,0.107,0.16],"dft_250_4":[0.148,0.1,0.173,0.179,0.173,0.108,0.155],"dft_250_9":[0.191,0.146,0.205,0.222,0.232,0.143,0.213],"dft_250_10":[0.307,0.24,0.268,0.423,0.278,0.22,0.353],"sparc_250_2":[0.099,0.065,0.133,0.105,0.117,0.071,0.094],"sparc_250_4":[0.096,0.064,0.13,0.104,0.113,0.071,0.092],"sparc_250_9":[0.104,0.068,0.14,0.115,0.12,0.076,0.101],"sparc_250_10":[0.15,0.104,0.175,0.193,0.184,0.12,0.145],"dft_500_2":[0.133,0.083,0.161,0.16,0.159,0.084,0.157],"dft_500_4":[0.129,0.081,0.155,0.159,0.151,0.079,0.147],"dft_500_9":[0.167,0.123,0.192,0.2,0.188,0.121,0.178],"dft_500_10":[0.277,0.248,0.246,0.36,0.28,0.182,0.32],"sparc_500_2":[0.076,0.046,0.101,0.081,0.093,0.049,0.082],"sparc_500_4":[0.073,0.044,0.098,0.08,0.092,0.048,0.071],"sparc_500_9":[0.083,0.048,0.115,0.088,0.1,0.054,0.086],"sparc_500_10":[0.136,0.093,0.161,0.166,0.153,0.099,0.142],"dft_1000_2":[0.103,0.055,0.12,0.124,0.139,0.05,0.14],"dft_1000_4":[0.098,0.051,0.113,0.127,0.127,0.048,0.141],"dft_1000_9":[0.15,0.1,0.169,0.183,0.182,0.094,0.177],"dft_1000_10":[0.228,0.175,0.237,0.263,0.23,0.156,0.31],"sparc_1000_2":[0.033,0.012,0.054,0.033,0.044,0.012,0.045],"sparc_1000_4":[0.028,0.011,0.049,0.025,0.038,0.01,0.031],"sparc_1000_9":[0.05,0.019,0.079,0.052,0.062,0.026,0.063],"sparc_1000_10":[0.118,0.077,0.149,0.153,0.142,0.078,0.121]};
  // reflectivity PSNR in dB (data range 1), same layout
  var PSNR = {"dft_125_2":[23.4,24.9,23.6,22.6,25.6,25.3,23.4],"dft_125_4":[25.8,26.3,25.9,23.9,26.8,26.0,27.4],"dft_125_9":[25.7,28.2,23.6,21.1,26.5,28.3,26.8],"dft_125_10":[25.9,25.9,24.5,22.3,25.5,29.7,27.6],"uniform_125_2":[21.3,23.3,17.4,19.7,24.5,18.8,19.7],"uniform_125_4":[22.4,23.7,19.9,21.3,24.3,24.0,21.4],"uniform_125_9":[25.0,27.0,22.6,21.9,26.7,25.7,26.1],"uniform_125_10":[24.4,27.3,20.9,21.6,25.1,28.1,27.0],"sparc_125_2":[24.1,26.1,23.1,21.2,27.9,28.0,21.5],"sparc_125_4":[25.5,25.9,25.2,24.2,27.4,27.1,24.6],"sparc_125_9":[26.4,27.0,24.4,23.1,26.9,29.1,27.2],"sparc_125_10":[27.0,28.1,24.5,23.4,26.1,30.5,28.7],"dft_250_2":[22.9,24.9,23.7,17.6,25.5,22.2,21.8],"dft_250_4":[26.2,27.1,23.3,23.6,25.9,28.5,25.7],"dft_250_9":[24.3,26.5,21.6,19.8,24.8,27.0,26.0],"dft_250_10":[23.8,24.1,21.4,19.8,24.8,27.1,25.6],"sparc_250_2":[22.3,25.7,20.4,19.1,24.9,24.5,20.4],"sparc_250_4":[24.3,27.5,21.7,21.7,24.5,27.8,23.0],"sparc_250_9":[26.7,29.2,24.2,22.3,27.2,30.2,26.9],"sparc_250_10":[25.6,26.8,22.7,21.3,26.3,29.8,26.1],"dft_500_2":[21.7,24.7,18.8,16.6,21.1,21.3,20.0],"dft_500_4":[25.3,28.5,21.5,22.7,24.7,27.6,25.8],"dft_500_9":[23.9,27.1,21.9,20.7,24.5,26.6,25.9],"dft_500_10":[24.8,25.1,22.4,20.4,25.3,28.5,27.5],"sparc_500_2":[23.8,27.4,23.8,17.5,22.7,25.6,22.2],"sparc_500_4":[24.8,28.1,23.7,21.9,25.8,28.5,23.8],"sparc_500_9":[28.7,29.6,27.2,26.5,30.0,30.9,30.8],"sparc_500_10":[27.5,30.2,24.6,22.8,28.2,32.7,27.1],"dft_1000_2":[23.2,26.7,21.0,18.4,23.9,24.0,21.7],"dft_1000_4":[26.4,27.9,23.5,21.5,27.6,27.0,28.2],"dft_1000_9":[27.2,29.9,25.0,23.0,29.8,31.3,29.9],"dft_1000_10":[28.3,27.6,25.4,24.5,30.7,30.7,32.0],"sparc_1000_2":[24.6,24.6,24.8,19.4,24.4,26.7,22.7],"sparc_1000_4":[26.3,26.1,24.2,26.3,28.4,27.7,26.1],"sparc_1000_9":[28.7,27.9,26.9,25.9,31.1,29.1,30.6],"sparc_1000_10":[29.4,31.3,25.4,24.2,30.3,33.8,32.4]};
  var NAME = { gt: 'Ground truth', dft: 'DFT coding', uniform: 'Uniform spatial sampling', sparc: 'SPARC' };
  var NOTE = { dft: '(with same texture-aware sampling)', uniform: '(with same STC codes)' };
  document.addEventListener('DOMContentLoaded', function () {
    var root = document.getElementById('cmp'); if (!root) return;
    var st = { scene: '187', rho: '125', flux: '9', view: 'depth' };
    function key(m) { return m === 'gt' ? 'gt' : m + '_' + st.rho + '_' + st.flux; }
    function val(m, i) { return st.view === 'depth' ? RMSE[key(m)][i].toFixed(3) + ' m' : PSNR[key(m)][i].toFixed(1) + ' dB'; }
    function draw() {
      var z = ZOOM[st.scene], n = SCENES.indexOf(+st.scene) + 1;
      root.querySelectorAll('.cmp-cell').forEach(function (c) {
        var m = c.dataset.m, d = st.view === 'depth', has = m === 'gt' || !!RMSE[key(m)], im = c.querySelector('img'), na = c.querySelector('.cmp-na'), b = c.querySelector('.cmp-box');
        im.hidden = b.hidden = !has; na.hidden = has;
        if (has) { im.src = DIR + 's' + st.scene + '_' + key(m) + (d ? '_d' : '_r') + '.webp'; im.alt = NAME[m] + (d ? ', depth' : ', reflectivity'); }
        else na.textContent = st.rho === '1000' ? 'Every pixel is measured at \u03c1 = 1, so there is no sampling to compare.' : 'The uniform-sampling network was trained only at \u03c1 = 0.125.';
        b.style.cssText = 'left:' + z[0] / W * 100 + '%;top:' + z[1] / H * 100 + '%;width:' + ZW / W * 100 + '%;height:' + ZH / H * 100 + '%';
        c.querySelector('.cmp-tag').innerHTML = NAME[m] + (NOTE[m] ? ' <small>' + NOTE[m] + '</small>' : '') + (has && m !== 'gt' ? ' \u00b7 ' + (d ? 'RMSE ' : 'PSNR ') + val(m, n) : '');
      });
      root.querySelectorAll('.cmp-zc').forEach(function (c) {
        var m = c.dataset.m, d = st.view === 'depth', has = m === 'gt' || !!RMSE[key(m)], e = c.querySelector('.cmp-zi');
        e.setAttribute('aria-label', NAME[m] + (d ? ', zoomed depth' : ', zoomed reflectivity') + (has ? '' : ', not available'));
        e.classList.toggle('is-na', !has);
        e.style.backgroundImage = has ? 'url(' + DIR + 's' + st.scene + '_' + key(m) + (d ? '_z' : '_r') + '.webp)' : 'none';
        e.style.backgroundSize = d ? '100% 100%' : W / ZW * 100 + '% ' + H / ZH * 100 + '%';
        e.style.backgroundPosition = d ? '0 0' : z[0] / (W - ZW) * 100 + '% ' + z[1] / (H - ZH) * 100 + '%';
      });
      root.querySelector('#cmp-mean').innerHTML = (st.view === 'depth' ? 'Mean depth RMSE' : 'Mean reflectivity PSNR (higher is better)') + ' over the six scenes at this setting: ' + ['sparc', 'uniform', 'dft'].filter(function (m) { return RMSE[key(m)]; })
        .map(function (m) { return (m === 'sparc' ? '<b>SPARC ' : NAME[m] + ' ') + val(m, 0).replace(' ', '&nbsp;') + (m === 'sparc' ? '</b>' : ''); }).join(', ') + '.';
    }
    function group(id, k) {
      var g = root.querySelector(id);
      function mark() { g.querySelectorAll('button').forEach(function (b) { var on = b.dataset.v === st[k]; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on); }); }
      g.addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; st[k] = b.dataset.v; mark(); draw(); }); mark();
    }
    group('#cmp-scenes', 'scene'); group('#cmp-rho', 'rho'); group('#cmp-flux', 'flux'); group('#cmp-view', 'view');
    if (!('IntersectionObserver' in window)) return draw();
    var io = new IntersectionObserver(function (es) { if (es.some(function (e) { return e.isIntersecting; })) { io.disconnect(); draw(); } }, { rootMargin: '700px' }); io.observe(root);
  });
})();
