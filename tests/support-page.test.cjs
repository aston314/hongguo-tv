const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const index = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/index.html'), 'utf8');
const start = index.indexOf('<section id="support-page"');
const end = index.indexOf('<div id="support-modal"', start);
assert.notEqual(start, -1);
assert.notEqual(end, -1);
const supportPage = index.slice(start, end);

test('support page exposes both donation cards with the cleaned QR assets', () => {
  assert.equal((supportPage.match(/class="support-card"/g) || []).length, 2);
  assert.match(supportPage, /data-focus="support-wechat"/);
  assert.match(supportPage, /data-focus="support-alipay"/);
  assert.match(supportPage, /src="\/images\/support-wechat\.png"/);
  assert.match(supportPage, /src="\/images\/support-alipay\.png"/);
});

test('support heading does not reserve a redundant top thank-you row', () => {
  assert.doesNotMatch(supportPage, /support-kicker|data-i18n="support.thanks"/);
  assert.match(supportPage, /id="support-title"/);
});

test('sidebar and diagnostic donation entry use the same coffee SVG with a theme-aware stroke', () => {
  assert.match(index, /<symbol id="icon-coffee" viewBox="0 0 24 24"><path d="M4 8h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM17 9h2a3 3 0 0 1 0 6h-2M3 22h17M8 2v3M13 2v3" fill="none" stroke="currentColor"/);
  assert.match(index, /data-focus="sidebar-support"[^>]*><svg class="side-icon"><use href="#icon-coffee" xlink:href="#icon-coffee"/);
  assert.match(index, /class="diagnostic-support-icon"[^>]*><svg><use href="#icon-coffee" xlink:href="#icon-coffee"/);
  assert.equal((index.match(/href="#icon-coffee" xlink:href="#icon-coffee"/g)||[]).length,3);
  assert.match(index, /<symbol id="icon-favorite"/);
});
