// evsiu Media for LG webOS: the launcher (plain ES5, runs on webOS 4 and newer).
//
// First run: ask for the home server and check it like the other TV apps do (GET /api/config: live mode, not through the
// Cloudflare tunnel). After that every start goes straight to the server's own web app, shown full screen in #app with
// ?layout=tv&shell=webos. The TV therefore runs whatever build the NAS serves: an update is a NAS deploy, never a reinstall.
//
// The web app talks back with postMessage (web/src/native/webos.ts): {evsiu:'exit'} closes the app (LG: window.close()),
// {evsiu:'change-server'} comes back to the server screen. Back on the launcher's own screens closes the app.
(function () {
  'use strict';
  var KEY = 'evsiu.server';
  var BACK = 461;
  var $ = function (id) { return document.getElementById(id); };
  var frame = $('app'), screen = $('screen'), form = $('form'), url = $('url'), go = $('go'), retry = $('retry'), msg = $('msg'), busy = $('busy');
  var base = null;
  var loadTimer = 0;
  var backTimer = 0;

  function saved() {
    try { return localStorage.getItem(KEY); } catch (e) { return null; }
  }
  function save(v) {
    try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch (e) { /* asked again next time */ }
  }

  /** the ports the installers give the app (deploy/home/compose.yml, deploy/compose.yml), then the address as it was typed */
  var PORTS = [':8095', ':8473', ''];

  /** "192.168.1.20:8095" → "http://192.168.1.20:8095"; trailing slashes off */
  function normalize(v) {
    v = (v || '').replace(/^\s+|\s+$/g, '').replace(/\/+$/, '');
    if (v && !/^https?:\/\//i.test(v)) v = 'http://' + v;
    return v;
  }

  /** an address typed without its port ("192.168.1.20") is looked for on the app's own ports first; a saved one worked as it is */
  function find(b, saved, done) {
    var bare = /^http:\/\/([^\/:\[\]]+|\[[^\]\/]+\])$/i.test(b);
    if (!bare || saved) return check(b, function (ok, why) { done(ok, why, b); });
    var said = '';
    (function next(i) {
      var at = b + PORTS[i];
      check(at, function (ok, why) {
        if (ok) return done(true, '', at);
        if (why !== none(at)) said = said || why;   // something answered there: that says more than "no answer"
        if (i + 1 < PORTS.length) return next(i + 1);
        done(false, said || none(b), b);
      });
    })(0);
  }
  function none(b) {
    return 'No evsiu Media server answered at ' + b + '. Check that the address is the one the installer printed, with its port, and that the TV is on the same network as the server.';
  }

  function check(b, done) {
    var x = new XMLHttpRequest();
    var finished = false;
    var end = function (ok, why) { if (!finished) { finished = true; done(ok, why); } };
    try {
      x.open('GET', b + '/api/config', true);
      x.timeout = 6000;
      x.setRequestHeader('Accept', 'application/json');
    } catch (e) {
      return end(false, 'That is not a server address.');
    }
    x.onload = function () {
      if (x.status !== 200) return end(false, 'The server answered ' + x.status + '.');
      var cfg;
      try { cfg = JSON.parse(x.responseText); } catch (e) { return end(false, 'That address is not an evsiu Media server.'); }
      if (cfg.mode !== 'live') return end(false, 'That server runs in demo mode.');
      if (cfg.via === 'tunnel' || cfg.streaming === false) return end(false, 'This address goes through the Cloudflare tunnel, so video can’t stream. Use the home-network address.');
      end(true);
    };
    x.onerror = x.ontimeout = function () { end(false, none(b)); };
    x.send();
  }

  function setBusy(on) { busy.hidden = !on; }

  // ---------------------------------------------------------------- screens
  // the saved server is away (every update restarts it for some seconds): look for it and open the app as soon as it answers. An address
  // that is being typed is left alone, and so is a server that answers but was refused.
  function waitForServer(b, tries) {
    clearTimeout(backTimer);
    backTimer = setTimeout(function () {
      if (screen.hidden) return;
      if (document.activeElement === url || url.value !== b) return waitForServer(b, tries);
      check(b, function (ok) {
        if (screen.hidden || document.activeElement === url || url.value !== b) return waitForServer(b, tries);
        if (ok) open(b); else waitForServer(b, tries + 1);
      });
    }, tries < 40 ? 3000 : 10000);
  }

  function showSetup(value, error, canRetry) {
    clearTimeout(loadTimer);
    clearTimeout(backTimer);
    frame.hidden = true;
    frame.removeAttribute('src');
    setBusy(false);
    screen.hidden = false;
    $('title').textContent = canRetry ? 'Can’t reach your evsiu Media server' : 'Connect to your evsiu Media server';
    url.value = value || '';
    msg.textContent = error || '';
    retry.hidden = !canRetry;
    (canRetry ? retry : url).focus();
    if (canRetry && value) waitForServer(value, 0);
  }

  function open(b) {
    clearTimeout(backTimer);
    base = b;
    screen.hidden = true;
    setBusy(true);
    frame.hidden = false;
    frame.onload = function () {
      clearTimeout(loadTimer);
      setBusy(false);
      focusApp();
    };
    // the server answered /api/config a moment ago; a page that still hasn't loaded after this long is not coming
    clearTimeout(loadTimer);
    loadTimer = setTimeout(function () { showSetup(b, 'The server stopped answering.', true); }, 30000);
    frame.src = b + '/?layout=tv&shell=webos';
  }

  function connect(b, fromSaved) {
    if (!b) return showSetup('', 'Type the server address first.');
    clearTimeout(backTimer);
    msg.textContent = '';
    screen.hidden = true;
    setBusy(true);
    find(b, b === saved(), function (ok, why, at) {
      if (!ok) return showSetup(b, why, fromSaved);
      save(at);
      open(at);
    });
  }

  function focusApp() {
    if (frame.hidden) return;
    try { frame.focus(); frame.contentWindow.focus(); } catch (e) { /* cross-origin focus still moves the key target */ }
  }

  // ---------------------------------------------------------------- input
  form.onsubmit = function (e) {
    e.preventDefault();
    connect(normalize(url.value), false);
  };
  retry.onclick = function () { connect(normalize(url.value) || base, true); };

  // D-pad on the launcher's own screen: Up / Down between the field and the buttons, Left / Right between the buttons
  document.addEventListener('keydown', function (e) {
    if (!frame.hidden) {
      // a key the parent got while the app is showing (the pointer clicked outside it): hand the focus back
      if (e.keyCode === BACK) e.preventDefault();
      focusApp();
      return;
    }
    if (e.keyCode === BACK) {
      e.preventDefault();
      window.close();
      return;
    }
    var order = [url, go].concat(retry.hidden ? [] : [retry]);
    var i = order.indexOf(document.activeElement);
    var to = null;
    if (e.keyCode === 40) to = i <= 0 ? go : null; // Down
    else if (e.keyCode === 38) to = url; // Up
    else if (e.keyCode === 39 && i >= 1 && i < order.length - 1) to = order[i + 1]; // Right
    else if (e.keyCode === 37 && i > 1) to = order[i - 1]; // Left
    if (to) {
      e.preventDefault();
      to.focus();
    }
  }, true);

  // ---------------------------------------------------------------- the web app's messages
  window.addEventListener('message', function (e) {
    if (frame.hidden || e.source !== frame.contentWindow || !e.data || typeof e.data !== 'object') return;
    if (e.data.evsiu === 'exit') window.close();
    else if (e.data.evsiu === 'change-server') showSetup(base || '', '', false);
  });

  // back from the TV's Home: the frame keeps the keys
  document.addEventListener('webOSRelaunch', focusApp, true);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) focusApp(); });

  // ---------------------------------------------------------------- start
  var s = saved();
  if (s) connect(s, true);
  else showSetup('', '', false);
})();
