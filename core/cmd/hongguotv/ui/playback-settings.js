(function (root) {
  'use strict';
  function create(options) {
    var bridge = options.bridge, mode = '', supported = false, message = '';
    function text(key, fallback, params) {
      return root.HongguoI18n && typeof root.HongguoI18n.t === 'function' ? root.HongguoI18n.t(key, params, fallback) : fallback;
    }
    function read() {
      if (!bridge || typeof bridge.engine !== 'function' || bridge.engine() !== 'mpv' ||
          typeof bridge.decoderMode !== 'function' || typeof bridge.setDecoderMode !== 'function') return false;
      var value = bridge.decoderMode();
      if (value !== 'mpv_auto' && value !== 'mpv_software') return false;
      mode = value; return true;
    }
    function render() { options.render({ supported: supported, mode: mode, message: message }); }
    try { supported = read(); } catch (ignored) { supported = false; }
    render();
    return { choose: function (value) {
      if (!supported || value !== 'mpv_auto' && value !== 'mpv_software') return false;
      try {
        bridge.setDecoderMode(value);
        if (!read() || mode !== value) throw new Error('Preference not saved');
        message = text('settings.decoderApplied', '已选择{mode}，下次播放或切集时生效。', { mode: mode === 'mpv_auto' ? text('settings.autoDecode', '自动解码') : text('settings.softwareDecode', '软件解码') });
        render(); return true;
      } catch (ignoredSave) {
        message = text('settings.saveFailed', '设置未能保存，请重试。'); render(); return false;
      }
    } };
  }
  function createHardwareHevc(options) {
    var bridge = options.bridge, supported = false, hardware = false, message = '';
    function text(key, fallback, params) {
      return root.HongguoI18n && typeof root.HongguoI18n.t === 'function' ? root.HongguoI18n.t(key, params, fallback) : fallback;
    }
    function read() {
      if (!bridge || typeof bridge.engine !== 'function' || bridge.engine() !== 'webview_media3' ||
          typeof bridge.supportsHardwareHevcPreference !== 'function' || !bridge.supportsHardwareHevcPreference() ||
          typeof bridge.hardwareHevcPreferred !== 'function' || typeof bridge.setHardwareHevcPreferred !== 'function') return false;
      var value = bridge.hardwareHevcPreferred();
      if (typeof value !== 'boolean') return false;
      hardware = value; return true;
    }
    function render() { options.render({ supported: supported, mode: hardware ? 'hardware' : 'standard', message: message }); }
    try { supported = read(); } catch (ignored) { supported = false; }
    render();
    return { choose: function (value) {
      if (!supported || value !== 'standard' && value !== 'hardware') return false;
      try {
        bridge.setHardwareHevcPreferred(value === 'hardware');
        if (!read() || hardware !== (value === 'hardware')) throw new Error('Preference not saved');
        message = text('settings.decoderApplied', '已选择{mode}，下次播放或切集时生效。', {
          mode: hardware ? text('settings.hardwareDecodePriority', '硬件解码优先') : text('settings.autoDecodeDefault', '自动（默认）')
        });
        render(); return true;
      } catch (ignoredSave) {
        message = text('settings.saveFailed', '设置未能保存，请重试。'); render(); return false;
      }
    } };
  }
  function createPlaybackRoute(options) {
    var bridge = options.bridge, supported = false, mode = 'auto', defaultMode = 'auto', message = '';
    function text(key, fallback, params) {
      if (root.HongguoI18n && typeof root.HongguoI18n.t === 'function') return root.HongguoI18n.t(key, params, fallback);
      return params ? String(fallback).replace(/\{([A-Za-z0-9_]+)\}/g, function (token, name) { return params[name] === undefined ? token : params[name]; }) : fallback;
    }
    function read() {
      if (!bridge || typeof bridge.engine !== 'function' || bridge.engine() !== 'webview_media3' ||
          typeof bridge.supportsPlaybackMode !== 'function' || !bridge.supportsPlaybackMode() ||
          typeof bridge.playbackMode !== 'function' || typeof bridge.setPlaybackMode !== 'function') return false;
      var value = bridge.playbackMode();
      if (value !== 'auto' && value !== 'media3') return false;
      mode = value;
      try { defaultMode = typeof bridge.defaultPlaybackMode === 'function' && bridge.defaultPlaybackMode() === 'media3' ? 'media3' : 'auto'; }
      catch (ignoredDefault) { defaultMode = 'auto'; }
      return true;
    }
    function render() { options.render({ supported: supported, mode: mode, defaultMode: defaultMode, message: message }); }
    try { supported = read(); } catch (ignored) { supported = false; }
    render();
    return { choose: function (value) {
      if (!supported || value !== 'auto' && value !== 'media3') return false;
      try {
        bridge.setPlaybackMode(value);
        if (!read() || mode !== value) throw new Error('Preference not saved');
        message = text('settings.playbackRouteApplied', '已选择{mode}，下次播放或切集时生效。', {
          mode: mode === 'media3' ? text('settings.nativePlaybackPriority', '原生播放器优先') : defaultMode === 'media3' ? text('settings.html5PlaybackPriority', 'HTML5 优先') : text('settings.autoDecodeDefault', '自动（默认）')
        });
        render(); return true;
      } catch (ignoredSave) {
        message = text('settings.saveFailed', '设置未能保存，请重试。'); render(); return false;
      }
    } };
  }
  var api = { create: create, createHardwareHevc: createHardwareHevc, createPlaybackRoute: createPlaybackRoute };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HongguoPlaybackSettings = api;
}(this));
