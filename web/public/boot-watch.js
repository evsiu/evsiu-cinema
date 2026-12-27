// Loaded as a classic script from index.html (the CSP allows no inline script).
/* boot watchdog: if the app has not drawn its first screen 12 s after this page opened (the server was restarting during a
   deploy, a shell from the service worker pointed at assets that are gone, a script failed to load), wait for the server to
   answer and reload, at most 4 times in a row; React drawing its first screen (no #boot) ends it. If one reload did not help, the copy of the
   app's code kept on this device may be bad: it is fetched anew before the next (saved downloads are not touched). Plain ES5: runs anywhere. */
(function () {
  var K = 'evsiu.bootTries', tries = 0, done = false;
  // the app's root is where this script lives (a deep link like /title/123 must still ask <root>/healthz)
  var root = (document.currentScript && document.currentScript.src || location.href).replace(/[^/]*([?#].*)?$/, '');
  try { tries = +(sessionStorage.getItem(K) || 0); } catch (e) {}
  function up() { return !document.getElementById('boot'); }
  // the app's files again from the server: out of the worker's store first, then past the browser's own cache
  function anew(next) {
    var gone = false, end = function () { if (!gone) { gone = true; next(); } };
    setTimeout(end, 8000);
    var ask = function () {
      var n = document.querySelectorAll('script[src],link[rel=stylesheet]'), left = n.length, one = function () { if (--left <= 0) end(); };
      if (!left || !window.fetch) return end();
      for (var i = 0; i < n.length; i++) fetch(n[i].src || n[i].href, { cache: 'reload' }).then(function (r) { return r.text(); }).then(one, one);
    };
    if (!window.caches) return ask();
    caches.keys().then(function (names) {
      return Promise.all(names.filter(function (k) { return k !== 'evsiu-dl-v1'; }).map(function (k) {
        return caches.open(k).then(function (c) {
          return c.keys().then(function (all) { return Promise.all(all.filter(function (q) { return q.url.indexOf('/assets/') > 0; }).map(function (q) { return c['delete'](q); })); });
        });
      }));
    }).then(ask, ask);
  }
  function check() {
    if (done) return;
    if (up()) { done = true; try { sessionStorage.removeItem(K); } catch (e) {} return; }
    var h = document.documentElement; if ((' ' + h.className + ' ').indexOf(' boot-wait ') < 0) h.className += ' boot-wait';
    var x = new XMLHttpRequest();
    x.open('GET', root + 'healthz?b=' + Date.now());
    x.timeout = 4000;
    x.onload = function () {
      if (x.status === 200 && tries < 4) { done = true; try { sessionStorage.setItem(K, String(tries + 1)); } catch (e) {} if (tries) anew(function () { location.reload(); }); else location.reload(); }
      else setTimeout(check, 3000);
    };
    x.onerror = x.ontimeout = function () { setTimeout(check, 3000); };
    x.send();
  }
  var t = setTimeout(check, 12000);
  // a script or stylesheet of the app failed to load: no point waiting the full 12 s
  window.addEventListener('error', function (e) { var n = e.target && e.target.tagName; if (n === 'SCRIPT' || n === 'LINK') { clearTimeout(t); t = setTimeout(check, 1500); } }, true);
  setTimeout(function () { if (up()) { done = true; try { sessionStorage.removeItem(K); } catch (e) {} } }, 30000);
})();
