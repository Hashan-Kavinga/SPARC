// Sidebar table of contents: highlight the section in view and slide the dot to it. Plus BibTeX copy.
(function () {
  document.addEventListener('DOMContentLoaded', () => {
    const toc = document.getElementById('toc'); if (!toc) return;
    const dot = toc.querySelector('.dot');
    const links = [...toc.querySelectorAll('a[href^="#"]')];
    const targets = links.map(a => document.getElementById(a.getAttribute('href').slice(1))).filter(Boolean);
    let cur = null;
    function spy() {
      const y = window.innerHeight * 0.3; let best = targets[0];
      for (const t of targets) if (t.getBoundingClientRect().top <= y) best = t;
      if ((window.innerHeight + window.scrollY) >= document.body.scrollHeight - 4) best = targets[targets.length - 1];
      if (best === cur) return; cur = best;
      links.forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + best.id));
      const on = links.find(a => a.classList.contains('on'));
      if (on && dot) dot.style.top = (on.offsetTop + on.offsetHeight / 2 - 3) + 'px';
      const nav = toc.parentElement;   // mobile: keep the active pill visible in the horizontal bar without moving the page
      if (on && window.innerWidth <= 900) nav.scrollTo({ left: on.offsetLeft - nav.clientWidth / 2 + on.offsetWidth / 2, behavior: 'smooth' });
    }
    window.addEventListener('scroll', spy, { passive: true }); window.addEventListener('resize', () => { cur = null; spy(); });
    spy();

    const cb = document.getElementById('copyBib'), bt = document.getElementById('bibText');
    if (cb && bt) cb.onclick = () => navigator.clipboard.writeText(bt.textContent).then(() => {
      const h = cb.innerHTML; cb.textContent = 'Copied'; setTimeout(() => { cb.innerHTML = h; }, 1400);
    });
  });
})();

// Muted animations: load and play only while on screen (left paused for visitors who prefer reduced motion).
document.addEventListener('DOMContentLoaded', () => {
  if (!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const io = new IntersectionObserver(es => es.forEach(e => {
    if (e.isIntersecting) e.target.play().catch(() => {}); else e.target.pause();
  }), { threshold: 0.35 });
  document.querySelectorAll('video.inview').forEach(v => io.observe(v));
});
