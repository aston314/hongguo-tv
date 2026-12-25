const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const root = require('node:path').join(__dirname, '..', 'core', 'cmd', 'hongguotv', 'ui');
const html = fs.readFileSync(require('node:path').join(root, 'index.html'), 'utf8');
const app = fs.readFileSync(require('node:path').join(root, 'app.js'), 'utf8');
const ai = fs.readFileSync(require('node:path').join(root, 'ai-search.js'), 'utf8');
const css = fs.readFileSync(require('node:path').join(root, 'app.css'), 'utf8');

 test('AI search stays secondary and calls the local core endpoint', () => {
  assert.match(html, /id="search-ai"[^>]*data-action="search-ai-open"[^>]*>[^]*?class="action-button-label"[^>]*data-i18n="search\.aiLabel"/);
  assert.match(html, /id="ai-search-modal"[^>]*role="dialog"/);
  assert.match(html, /<textarea[^>]*id="ai-search-input"/);
  assert.match(html, /id="ai-search-modal-title"[^>]*data-i18n="search\.aiLabel"/);
  assert.match(html, /id="ai-search-input"[^>]*data-i18n-placeholder="search\.aiInputPlaceholder"[^>]*data-i18n-aria-label="search\.aiInputLabel"/);
  assert.match(html, /id="ai-search-submit"[^>]*>[^]*?class="action-button-label"[^>]*data-i18n="search\.aiSubmit"/);
  assert.match(html, /id="ai-search-cancel"[^>]*>[^]*?class="action-button-label"[^>]*data-i18n="common\.cancel"/);
  assert.match(html, /id="ai-search-status"[^>]*aria-live="polite"/);
  assert.match(html, /<script src="\/ai-search\.js"><\/script>/);
  assert.match(app, /window\.HongguoTVSearch\s*=\s*\{[\s\S]*?start:\s*function \(item, target\)/);
  assert.match(ai, /fetch\('\/api\/v1\/ai-search'/);
  assert.match(ai, /window\.HongguoTVSearch\.start/);
  assert.match(ai, /uiText\('search\.aiBackToNormal'/);
  assert.match(ai, /uiText\('search\.aiLabel'/);
  assert.match(ai, /uiText\('search\.aiResultCount'/);
  assert.match(ai, /open: openModal/);
  assert.match(ai, /submit: submitModal/);
  assert.doesNotMatch(ai, /searchInput\.value\s*=\s*query/);
  assert.doesNotMatch(ai, /按剧情找剧/);
  assert.match(app, /function firstSearchAiReset\(\)/);
  assert.match(app, /firstSearchAiReset\(\) \|\|/);
  assert.match(app, /function aiSearchModalOpen\(\)/);
  assert.match(app, /item\.dataset\.action === 'search-ai-open'/);
  assert.match(app, /ai-search-modal/);
  assert.doesNotMatch(ai, /界面演示|当前不发送网络请求|这是界面演示/);
  assert.match(css, /\.ai-search-status\s*\{[^}]*border:\s*1px solid rgba\(243,93,123/);
  assert.match(css, /\.ai-search-result-card::after\s*\{\s*display:\s*none/);
});

test('AI search copy exists in every supported locale', () => {
  const vm = require('node:vm');
  const localeFiles = ['zh-CN', 'zh-TW', 'ja-JP'];
  const keys = [
    'search.aiLabel', 'search.aiModalDescription', 'search.aiInputPlaceholder',
    'search.aiInputLabel', 'search.aiModalNote', 'search.aiSubmit',
    'search.aiBackToNormal', 'search.aiPlaybackUnavailable', 'search.aiMatched',
    'search.aiEpisodeCount', 'search.aiResultCount', 'search.aiNoResults',
    'search.aiEmptySummary', 'search.aiExample', 'search.aiInputRequired',
    'search.aiUnderstanding', 'search.aiSourceNote', 'search.aiNoPlayable',
    'search.aiNoPlayableNote', 'search.aiDefaultSummary', 'search.aiPlaybackNote',
    'search.aiUnavailable', 'search.aiUnavailableSummary', 'search.aiResultEmpty'
  ];
  function lookup(messages, key) {
    if (Object.prototype.hasOwnProperty.call(messages, key)) return messages[key];
    return key.split('.').reduce((value, part) => value && value[part], messages);
  }
  for (const locale of localeFiles) {
    const context = {};
    vm.runInNewContext(fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/locales/' + locale + '.js'), 'utf8'), context);
    const messages = context.HongguoLocales[locale];
    for (const key of keys) assert.equal(typeof lookup(messages, key), 'string', locale + ':' + key);
  }
});
