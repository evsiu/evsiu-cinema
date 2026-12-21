// window.evsiuNative for the evsiu Media page inside GeckoView (clients/android-tv GeckoPage.kt). GeckoView can't put a
// synchronous object into the page the way a WebView JavaScript interface does, so this keeps a copy of every answer:
// calls go to the app through the port, getters answer from the copy the app pushes on connect and after each call.
// Only the chosen server's pages are loaded (the app refuses other origins and ignores their port).
'use strict';
(function () {
  const port = browser.runtime.connectNative('evsiu');
  const copy = Object.create(null);
  let ready = false;
  // what a call returns before (or instead of) the app's own answer
  const SNAPSHOT = ['capabilities', 'version', 'features', 'soundOutput', 'dlStorage', 'pvMax'];
  const OPTIMISTIC = { play: true, pvPlay: true, dlPlay: true, dlStart: '' };
  const METHODS = ['capabilities', 'play', 'version', 'features', 'closePlayer', 'party', 'liveUpdate', 'changeServer', 'soundOutput', 'setSoundOutput',
    'checkForUpdates', 'dlStart', 'dlState', 'dlPause', 'dlRemove', 'dlUpdate', 'dlStorage', 'dlPlay', 'pvMax', 'pvPlay', 'pvVolume', 'pvStop', 'exitApp', 'setDebugProbe', 'setSession', 'shell', 'key'];
  const plain = (x) => (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean' ? x : String(x));

  const api = new window.wrappedJSObject.Object();
  for (const m of METHODS) {
    exportFunction(function (...args) {
      const a = args.map(plain);
      port.postMessage({ t: 'call', m, a });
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

  port.onMessage.addListener((msg) => {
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
        v = window.wrappedJSObject.eval(msg.js);
        v = v === undefined ? null : JSON.parse(JSON.stringify(v));
      } catch (e) {
        v = null;
      }
      port.postMessage({ t: 'evalr', id: msg.id, v: v === null ? 'null' : JSON.stringify(v) });
    }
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
