(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HongguoPlaybackBuffer = api;
}(typeof window === 'undefined' ? this : window, function () {
  'use strict';
  function finite(value) { return typeof value === 'number' && isFinite(value); }
  function contiguousEnd(ranges, position, duration) {
    if (!ranges || !finite(position) || !finite(duration) || duration <= 0 || position < 0 || position >= duration) return null;
    try {
      for (var i = 0; i < Math.min(ranges.length, 128); i++) {
        var start = ranges.start(i), end = ranges.end(i);
        if (finite(start) && finite(end) && start <= position && end > position) return Math.min(end, duration);
      }
    } catch (ignored) {}
    return null;
  }
  function geometry(video, overrides) {
    if (!video || video.seeking || video.ended || !finite(video.duration) || video.duration <= 0 ||
        !finite(video.currentTime) || video.currentTime < 0 || video.currentTime >= video.duration) return null;
    try {
      if (overrides && overrides.unsupported) return null;
      var end = overrides && typeof overrides.end === 'function' ? overrides.end() : contiguousEnd(video.buffered, video.currentTime, video.duration);
      if (!finite(end) || end <= video.currentTime) return null;
      var left = Math.min(100, video.currentTime / video.duration * 100);
      var width = Math.max(0, Math.min(100 - left, (Math.min(end, video.duration) - video.currentTime) / video.duration * 100));
      return width > 0 ? {left: left + '%', width: width + '%'} : null;
    } catch (ignored) { return null; }
  }
  function render(element, video, overrides) {
    if (!element) return;
    var value = geometry(video, overrides), left = value ? value.left : '0%', width = value ? value.width : '0%';
    if (element.style.left !== left) element.style.left = left;
    if (element.style.width !== width) element.style.width = width;
  }
  return {contiguousEnd: contiguousEnd, geometry: geometry, render: render};
}));
