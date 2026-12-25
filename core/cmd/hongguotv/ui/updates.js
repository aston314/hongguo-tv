(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HongguoAppUpdates = api;
}(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  function t(key, fallback, params) {
    var i18n = typeof window !== 'undefined' && window.HongguoI18n;
    return i18n && i18n.t ? i18n.t(key, params, fallback) : fallback;
  }
  function create(options) {
    var lastAllowed = null;
    var last = '';
    var lastData = null;
    var lastAuto = null, wasForeground = false;
    var now = options.now || Date.now;
    function refresh() {
      var bridge = options.bridge;
      if (!bridge) { options.render({ supported: false, state: 'browser', message: t('content.browserUpdateOnly', '请在 Android 正式版中检查更新') }); return; }
      try {
        var text = bridge.getStatus();
        lastData = JSON.parse(text);
        var foreground = options.foreground ? !!options.foreground() : false;
        var time = now();
        if (foreground && lastData.supported && typeof bridge.automatic === 'function' &&
            (!wasForeground || lastAuto === null || time < lastAuto || time - lastAuto >= 60000)) {
          lastAuto = time;
          bridge.automatic();
        }
        wasForeground = foreground;
        var allowed = !!options.canPrompt();
        var promptChanged = allowed !== lastAllowed;
        if (promptChanged) { lastAllowed = allowed; bridge.setPromptAllowed(allowed); }
        if (text !== last || promptChanged) { last = text; options.render(lastData); }
      } catch (error) { lastData = null; options.render({ supported: false, state: 'error', message: t('content.updateUnavailable', '更新功能暂时不可用') }); }
    }
    function check() { if (options.bridge) { refresh(); options.bridge.check(); } }
    function activate() {
      if (!options.bridge) return;
      refresh();
      if (lastData && !lastData.desktop && lastData.state === 'ready' && typeof options.bridge.install === 'function') options.bridge.install();
      else options.bridge.check();
    }
    return { refresh: refresh, check: check, activate: activate };
  }
  return { create: create };
}));
