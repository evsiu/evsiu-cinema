// First script of the packaged Samsung app (plain ES5): run the version the home server has, or the packaged one when there is no
// server yet, it doesn't answer, or it is too old to have one. See scripts/build-tizen.mjs.
(function () {
  'use strict';
  var WAIT_MS = 6000;
  var server = null;
  try { server = localStorage.getItem('evsiu.server'); } catch (e) { /* asked again on the setup screen */ }
  function load(src, failed) {
    var s = document.createElement('script');
    s.src = src;
    s.onerror = failed || null;
    document.head.appendChild(s);
  }
  // window.__evsiuStart is set by the first start.js that runs: a late answer from the server never starts a second app
  function packaged() {
    if (!window.__evsiuStart) load('./start.js');
  }
  window.__evsiuPackaged = packaged;
  if (!server || !/^https?:\/\//i.test(server)) return packaged();
  load(server.replace(/\/+$/, '') + '/tv/samsung/start.js', packaged);
  setTimeout(packaged, WAIT_MS);
})();
