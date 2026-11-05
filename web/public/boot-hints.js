/* Batch 9 launch hint (classic script, async, ~0.4 KB; the SPA's CSP allows no inline script).
   Before the 230 KB app bundle has even parsed, ask for the Home hero picture the last visit ended up showing: art.tsx stores the exact
   sized /api/img URL it requested for the first hero slide under evsiu.cinema.hero.<profile id>. Same URL => the <img> later reuses this fetch.
   Only on "/", only for the signed-in profile, only for same-origin proxied art. */
try {
  if (location.pathname === '/') {
    var p = JSON.parse(localStorage.getItem('evsiu.cinema.live.profile') || 'null');
    var h = p && localStorage.getItem('evsiu.cinema.hero.' + p.id);
    if (h && h.indexOf('/api/img?') === 0) {
      var l = document.createElement('link');
      l.rel = 'preload';
      l.as = 'image';
      l.href = h;
      document.head.appendChild(l);
    }
  }
} catch (e) {}
