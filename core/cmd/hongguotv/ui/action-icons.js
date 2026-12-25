(function (root) {
  'use strict';

  var svgNS = 'http://www.w3.org/2000/svg';
  var xlinkNS = 'http://www.w3.org/1999/xlink';

  // The button owns its existing focus/click handlers. Create or update only
  // an inner icon+label, never replacing the button or a non-action control.
  function set(button, text, icon, key) {
    if (!button) return;
    var label = button.querySelector && button.querySelector('.action-button-label');
    if (!label) {
      var doc = button.ownerDocument;
      if (!icon || !doc || !doc.createElementNS) { button.textContent = text; return; }
      // Already-decorated controls have their own layout. Only an explicitly
      // mapped text-only action should be converted here.
      if (button.querySelector('svg, img')) return;
      button.textContent = '';
      var content = doc.createElement('span'); content.className = 'action-button-content';
      var svg = doc.createElementNS(svgNS, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
      var use = doc.createElementNS(svgNS, 'use'); svg.appendChild(use);
      label = doc.createElement('span'); label.className = 'action-button-label';
      content.appendChild(svg); content.appendChild(label); button.appendChild(content);
      button.removeAttribute('data-i18n');
    }
    button.setAttribute('data-action-icon', 'true');
    if (label.textContent !== text) label.textContent = text;
    // Static localized labels retain their key. Runtime strings with embedded
    // data/state must not be overwritten by a later generic i18n.apply().
    if (key) label.setAttribute('data-i18n', key);
    else label.removeAttribute('data-i18n');
    if (icon) {
      var ref = '#' + icon;
      var glyph = button.querySelector('use');
      if (glyph && glyph.getAttribute('href') !== ref) {
        glyph.setAttribute('href', ref);
        glyph.setAttributeNS(xlinkNS, 'xlink:href', ref);
      }
    }
  }

  var api = { set: set };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HongguoActionIcons = api;
}(typeof window !== 'undefined' ? window : this));
