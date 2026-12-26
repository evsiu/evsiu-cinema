// window.evsiuNative for the evsiu Media page inside GeckoView (clients/android-tv GeckoPage.kt). GeckoView can't put a
// synchronous object into the page the way a WebView JavaScript interface does, so this keeps a copy of every answer:
// calls go to the app through the port, getters answer from the copy the app pushes on connect and after each call.
// Only the chosen server's pages are loaded (the app refuses other origins and ignores their port).
'use strict';
(function () {
  let port = null;
  /** this document is the one on screen (a page kept in memory for Back loses its port, and must get a new one when it is shown again) */
  let shown = true;
  let tries = 0;
  const copy = Object.create(null);
  let ready = false;
  // what a call returns before (or instead of) the app's own answer
  const SNAPSHOT = ['capabilities', 'version', 'features', 'soundOutput', 'dlStorage', 'pvMax'];
  const OPTIMISTIC = { play: true, pvPlay: true, dlPlay: true, dlStart: '' };
  const METHODS = ['capabilities', 'play', 'version', 'features', 'closePlayer', 'party', 'liveUpdate', 'changeServer', 'soundOutput', 'setSoundOutput',
    'checkForUpdates', 'updateInBar', 'dlStart', 'dlState', 'dlPause', 'dlRemove', 'dlUpdate', 'dlStorage', 'dlPlay', 'pvMax', 'pvPlay', 'pvVolume', 'pvStop', 'exitApp', 'setDebugProbe', 'setSession', 'shell', 'key'];
  const plain = (x) => (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean' ? x : String(x));

  const api = new window.wrappedJSObject.Object();
  for (const m of METHODS) {
    exportFunction(function (...args) {
      const a = args.map(plain);
      post({ t: 'call', m, a });
      if (SNAPSHOT.includes(m)) return copy[m] == null ? '' : copy[m];
      if (m === 'dlState') {
        const v = copy['dlState|' + a[0]];
        return v == null ? '{"state":"queued","progress":0,"bytes":0}' : v;
      }
      if (m in OPTIMISTIC) return OPTIMISTIC[m];
      return undefined;
    }, api, { defineAs: m });
  }
  // bridge.ts waits for this before the first capabilities() (the app pushes its answers right after the page connects)
  exportFunction(() => ready, api, { defineAs: 'ready' });
  window.wrappedJSObject.evsiuNative = api;

  // The app's scripts run HERE, in the extension's own scope, never through the page's eval(): the server's Content-Security-Policy
  // refuses eval in the page, so every one of them was dropped without a word (Back, "the player closed", the watched position) and
  // the app took each page for an empty one and reloaded it (22 Dec 2026). `window` is the page's own, so window.__evsiu... is found;
  // `document` and the event classes are this scope's, which act on the same page.
  const run = (js) => new Function('window', 'return eval(arguments[1])')(window.wrappedJSObject, js);

  const onMessage = (msg) => {
    tries = 0;
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'snap') {
      for (const k of Object.keys(msg.v || {})) copy[k] = msg.v[k];
      if (!ready) {
        ready = true;
        window.dispatchEvent(new window.CustomEvent('evsiu-native-ready'));
      }
    } else if (msg.t === 'ret') {
      copy[msg.k] = msg.v;
    } else if (msg.t === 'eval') {
      let v = null;
      try {
        v = run(msg.js);
        v = v === undefined ? null : JSON.parse(JSON.stringify(v));
      } catch (e) {
        v = null;
      }
      post({ t: 'evalr', id: msg.id, v: v === null ? 'null' : JSON.stringify(v) });
    }
  };

  // The port is this page's only way to hear the app: Back, the player's events. Without it the page looks frozen (Back did nothing on
  // The Odyssey's loading screen until the box was switched off, 21 Dec 2026), so a lost port is opened again at once.
  function connect() {
    if (port || !shown) return;
    let p;
    try {
      p = browser.runtime.connectNative('evsiu');
    } catch (e) {
      return retry();
    }
    port = p;
    p.onMessage.addListener(onMessage);
    p.onDisconnect.addListener(() => {
      if (port === p) port = null;
      retry();
    });
  }
  function retry() {
    if (shown && !port) setTimeout(connect, Math.min(5000, 100 * 2 ** tries++));
  }
  function post(m) {
    connect();
    try {
      port.postMessage(m);
    } catch (e) {
      port = null;
      connect();
      try {
        port.postMessage(m);
      } catch (e2) {
        /* the retry above keeps trying */
      }
    }
  }
  connect();
  window.addEventListener('pagehide', () => { shown = false; });
  window.addEventListener('pageshow', (e) => {
    shown = true;
    if (e.persisted && port) {
      // kept in memory: the app may already have dropped this port on its side
      try { port.disconnect(); } catch (x) { /* gone */ }
      port = null;
    }
    connect();
  });

  // the 10-foot layout at 1920 CSS px (PageScripts.VIEWPORT_JS does the same once the page has loaded)
  const viewport = () => {
    if (!document.head) return;
    let m = document.querySelector('meta[name=viewport]');
    if (!m) {
      m = document.createElement('meta');
      m.name = 'viewport';
      document.head.appendChild(m);
    }
    if (m.content !== 'width=1920, user-scalable=no') m.content = 'width=1920, user-scalable=no';
    document.documentElement.classList.add('native-tv');
  };
  document.addEventListener('DOMContentLoaded', viewport, { once: true });
})();
