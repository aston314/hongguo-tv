'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const css = fs.readFileSync(path.join(__dirname, '../core/cmd/hongguotv/ui/app.css'), 'utf8');
function rule(start) {
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  const r = rules.find(([, selector]) => selector.trim() === start) ||
    rules.find(([, selector]) => selector.trim().endsWith(start));
  assert.ok(r, start);
  return r[2];
}
test('ordinary page tabs share typography, underline and independent focus ring', () => {
  assert.match(css, /\.rank-tabs, \.new-tabs, \.library-tabs, \.follow-tabs \{[^}]*gap: 28px;/);
  const base = rule('.rank-tab, .new-tab, .library-tab, .follow-tab');
  assert.match(base, /align-items: center;[^}]*min-height: 43px;[^}]*border-bottom: 3px solid transparent;[^}]*font-size: 20px;/);
  assert.match(rule('.rank-tab.is-active, .new-tab.is-active, .library-tab.is-active, .follow-tab.is-active'), /border-color: #f35d7b;/);
  const focus = rule('.follow-tab:focus:not(.pointer-focus-muted)');
  assert.match(focus, /box-shadow: 0 0 0 3px #fff;/);
  assert.doesNotMatch(focus, /border-color|background:/);
});
test('compact filters stay compact with centered labels and a white focus ring', () => {
  for (const [name, height] of [['search-filter', 32], ['radar-filter', 36]]) {
    assert.match(rule('.' + name), new RegExp('align-items: center;[^}]*min-height: ' + height + 'px;'));
    const focus = rule('.' + name + ':focus:not(.pointer-focus-muted)');
    assert.match(focus, /box-shadow: 0 0 0 3px #fff;/);
    assert.doesNotMatch(focus, /background:/);
  }
});
test('selected navigation remains pink when the remote focus moves onto it', () => {
  for (const name of ['side-item', 'rank-subtab', 'settings-category']) {
    assert.match(rule('.' + name + ':focus:not(.pointer-focus-muted)'), /box-shadow: 0 0 0 3px #fff;/);
    assert.match(rule('.' + name + '.is-active:focus:not(.pointer-focus-muted)'), /background: rgba\(243,93,123,/);
  }
});
