// Starts one build of the Samsung app from the place this file came from (the home server or the package). Names filled in by
// scripts/build-tizen.mjs.
(function () {
  'use strict';
  if (window.__evsiuStart) return;
  var me = document.currentScript.src;
  var base = me.replace(/[^\/]*$/, '');
  window.__evsiuStart = me;
  var css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = base + '__CSS__';
  // the styles first: the app draws at once when it runs
  css.onload = css.onerror = function () {
    css.onload = css.onerror = null;
    var app = document.createElement('script');
    app.src = base + '__APP__';
    app.onerror = function () {
      // the server went away between the two files: the packaged copy
      if (!/^https?:/i.test(me)) return;
      window.__evsiuStart = null;
      css.parentNode.removeChild(css);
      window.__evsiuPackaged();
    };
    document.head.appendChild(app);
  };
  document.head.appendChild(css);
})();
