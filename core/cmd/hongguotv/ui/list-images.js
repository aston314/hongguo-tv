(function (root) {
  'use strict';
  // Old WebViews can ignore native lazy loading. Keep only viewport-near
  // artwork attached, independently of the logical rows and pagination.
  function create(options) {
    var active = [], timer = 0;
    function unload(image) {
      if (!image || !image.getAttribute('src')) return;
      image.__coverGeneration = (image.__coverGeneration || 0) + 1;
      image.onload = image.onerror = null;
      image.removeAttribute('src');
      image.classList.add('is-cover-pending');
    }
    function clear() {
      if (timer) options.cancel(timer); timer = 0;
      active.forEach(unload); active = [];
    }
    function register(image, source) {
      if (image.getAttribute('data-list-cover') !== source) {
        unload(image);
        image.setAttribute('data-list-cover', source);
        image.__listCoverFailed = false;
      }
      schedule();
    }
    function visibleImages(container) {
      if (!container || !container.getClientRects().length) return [];
      var bounds = options.bounds(container), top = bounds.top, bottom = bounds.bottom;
      if (!(bottom > top)) return [];
      var images = container.querySelectorAll('img[data-list-cover]');
      var margin = Math.max(250, (bottom - top) * .85);
      // Rows are rendered in document/visual order. Seek to the first nearby
      // image with O(log n) geometry reads, and scan only the visible window.
      var low = 0, high = images.length;
      while (low < high) {
        var middle = (low + high) >> 1;
        if (images[middle].getBoundingClientRect().top < top - margin * 2) low = middle + 1;
        else high = middle;
      }
      var result = [];
      for (var i = Math.max(0, low - 1); i < images.length; i++) {
        var image = images[i], rect = image.getBoundingClientRect();
        if (rect.top > bottom + margin) break;
        if (rect.bottom >= top - margin && rect.width > 0 && rect.height > 0) result.push(image);
      }
      return result;
    }
    function refresh() {
      timer = 0;
      var desired = [];
      options.containers().forEach(function (container) { desired = desired.concat(visibleImages(container)); });
      active.forEach(function (image) { if (desired.indexOf(image) < 0) unload(image); });
      desired.forEach(function (image) {
        var source = image.getAttribute('data-list-cover');
        if (source && !image.__listCoverFailed && image.getAttribute('src') !== source) options.load(image, source);
      });
      active = desired;
    }
    function schedule() { if (!timer) timer = options.defer(refresh); }
    return { register: register, schedule: schedule, clear: clear, refresh: refresh };
  }
  var api = { create: create };
  root.HongguoListImages = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
