/* Launch hints (classic script, async, tiny; the SPA's CSP allows no inline script). They run before the ~730 KB app bundle has even parsed:
   1) Batch 9: ask for the Home hero picture the last visit ended up showing. art.tsx stores the exact sized /api/img URL it requested for the
      first hero slide under evsiu.cinema.hero.<profile id>. Same URL => the <img> later reuses this fetch. Only on "/", only for the signed-in
      profile, only for same-origin proxied art.
   2) Speed pass (13 Dec): start the two requests every launch waits on, /api/config (which mode the server runs, app/boot.ts) and, on "/",
      the signed-in profile's /api/home. The app takes these answers instead of asking again (app/early.ts): on a Fire Stick the bundle takes
      ~250 ms to parse, so Home's data is back before React starts instead of ~300 ms after it. Same headers as the app would send; a guest
      device (invite key) is left alone.
   3) 31 Dec: the picture and the logo are decoded here too, so the page they belong to is not held back for them (web/src/art/reveal.ts).
   The build serves this file under a name of its own (web/vite.config.ts), so after the first launch it is there without asking the server. */
try {
  var base = ((document.currentScript && document.currentScript.src) || '').replace(/(assets\/)?boot-hints[^/]*$/, '') || '/';
  base = base.replace(/^https?:\/\/[^/]+/, '');
  var early = (window.__evsiuEarly = window.__evsiuEarly || {});
  var at = Date.now();
  // the app hears of a failure through its own await; until it takes the answer (it may never: the page reloads, the server restarts) a
  // failed request is not a page error
  var ask = function (u, o) { var p = fetch(u, o); p.catch(function () {}); return p; };
  // async scripts run in no fixed order: when the app's bundle ran first it has asked for these itself (app/early.ts)
  var booted = !!window.__evsiuBooted;
  if (!booted && window.fetch && location.protocol !== 'file:') {
    early[base + 'api/config'] = { at: at, s: '', p: ask(base + 'api/config', { cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' } }) };
  }
  var p = JSON.parse(localStorage.getItem('evsiu.cinema.live.profile') || 'null');
  var sess = JSON.parse(localStorage.getItem('evsiu.cinema.live.session') || 'null');
  var guest = localStorage.getItem('evsiu.cinema.live.guestKey');
  if (!booted && location.pathname === base && p && typeof sess === 'string' && sess && !guest && window.fetch) {
    // Home's own rows, then the two answers its brand and holiday shelves wait for
    ['api/home', 'api/brands', 'api/seasonal-filled'].forEach(function (u) {
      early[base + u] = { at: at, s: sess, p: ask(base + u, { credentials: 'same-origin', headers: { accept: 'application/json', 'x-evsiu-session': sess } }) };
    });
  }
  if (location.pathname === base && p) {
    var h = localStorage.getItem('evsiu.cinema.hero.' + p.id);
    var started = false;
    var pictures = function () {
      if (started) return;
      started = true;
      if (h && h.indexOf('/api/img?') === 0) {
        var l = document.createElement('link');
        l.rel = 'preload';
        l.as = 'image';
        l.href = h;
        document.head.appendChild(l);
      }
      window.__evsiuArt = [h, localStorage.getItem('evsiu.cinema.herologo.' + p.id)].filter(function (u) { return u && u.indexOf('/api/img?') === 0; }).map(function (u) {
        var a = { url: u, im: new Image() };
        a.im.src = u;
        if (a.im.decode) a.im.decode().then(function () { a.ok = true; }, function () {});
        return a;
      });
    };
    // once the app's own code is in: nothing shows without it, and on a slow line that has to fetch it (a first start, a new version) the pictures
    // made it 0.1 s later. Kept on the device, which is the usual start, it is there at once
    try {
      new PerformanceObserver(function (list, me) {
        if (!list.getEntries().some(function (e) { return /\/assets\/index-[\w-]+\.js/.test(e.name); })) return;
        me.disconnect();
        pictures();
      }).observe({ type: 'resource', buffered: true });
      setTimeout(pictures, 2000);
    } catch (e) {
      pictures();
    }
  }
} catch (e) {}
