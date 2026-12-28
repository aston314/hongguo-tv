(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HongguoDesktopPlaybackAwake = api;
}(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  function wanted(playbackActive, documentHidden, desktopBackground) {
    return !!playbackActive && !documentHidden && !desktopBackground;
  }

  function create(options) {
    options = options || {};
    var win = options.window || { setInterval: setInterval, clearInterval: clearInterval, addEventListener: function () {} };
    var doc = options.document || { hidden: false, addEventListener: function () {} };
    var heartbeatMs = Number(options.heartbeatMs) > 0 ? Number(options.heartbeatMs) : 5000;
    var sent = false, timer = null, stopped = false;

    function report(active) {
      try {
        var result = options.report(active);
        if (result && typeof result.catch === 'function') result.catch(function () {});
      } catch (ignored) {}
    }

    function stopTimer() {
      if (timer === null) return;
      win.clearInterval(timer);
      timer = null;
    }

    function desired() {
      var desktop = win.HongguoDesktop;
      return wanted(options.playbackActive && options.playbackActive(), doc.hidden, !!(desktop && desktop.background));
    }

    function sync() {
      if (stopped) return;
      if (desired()) {
        sent = true;
        report(true);
        if (timer === null) timer = win.setInterval(sync, heartbeatMs);
        return;
      }
      stopTimer();
      if (sent) {
        sent = false;
        report(false);
      }
    }

    function stop() {
      stopped = true;
      stopTimer();
      if (sent) {
        sent = false;
        report(false);
      }
    }

    doc.addEventListener('visibilitychange', sync);
    win.addEventListener('focus', sync);
    win.addEventListener('pagehide', stop);
    return { sync: sync, stop: stop, active: function () { return sent; }, desired: desired };
  }

  return { create: create, wanted: wanted };
}));
