'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const css = fs.readFileSync(path.join(__dirname, '..', 'core', 'cmd', 'hongguotv', 'ui', 'app.css'), 'utf8');

assert.match(css, /\.main-surface\.has-search \.page-context,\s*\.main-surface\.has-workspace \.page-context \{ display: none; \}/,
  'content pages must not render the duplicate disabled page-context title');
assert.match(css, /\.app-shell:not\(\[data-mode="recommend"\]\):not\(\[data-mode="player"\]\) \.top-bar \{ display: none; \}/,
  'ordinary content pages should remove the unused top bar while preserving the player return action');
assert.match(css, /\.search-page \{[^}]*top: 0;[^}]*padding: 12px 34px 50px;/,
  'search content should reclaim the unused top bar height');
assert.match(css, /\.page-workspace \{[^}]*top: 0;[^}]*padding: 12px 34px 50px;/,
  'workspace content should reclaim the unused top bar height');
assert.match(css, /html\.native-playback \.main-surface\.has-search,\s*html\.native-playback \.main-surface\.has-workspace,\s*html\.native-playback \.main-surface\.has-placeholder \{ background: #111217; \}/,
  'native playback frames must not show through non-playback pages');

console.log('content page title and top spacing contract: PASS');
