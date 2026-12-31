'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const css = fs.readFileSync(path.join(__dirname, '..', 'core', 'cmd', 'hongguotv', 'ui', 'app.css'), 'utf8');
const compatCss = fs.readFileSync(path.join(__dirname, '..', 'core', 'cmd', 'hongguotv', 'ui', 'compat.css'), 'utf8');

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

assert.match(css, /\.detail-episodes \{[^}]*display: grid;[^}]*grid-template-columns: repeat\(auto-fit, minmax\(58px, 1fr\)\);/,
  'episode buttons should use the available row width instead of leaving a large right-side gap');
assert.match(css, /\.detail-episode \{[^}]*width: 100%;[^}]*min-width: 0;/,
  'episode buttons should stretch within the responsive episode grid');
assert.match(compatCss, /\.legacy-grid \.detail-episodes \{[^}]*display: flex;[^}]*flex-wrap: wrap;/,
  'legacy WebViews should keep the flex episode layout fallback');
assert.match(compatCss, /\.legacy-grid \.detail-episode \{[^}]*flex: 0 0 58px;[^}]*width: auto;/,
  'legacy WebViews should keep fixed-width episode buttons');
assert.match(compatCss, /\.legacy-grid \.detail-episode\.is-focused,\s*\.legacy-grid \.detail-episode:focus:not\(\.pointer-focus-muted\) \{[^}]*border: 3px solid #fff;/,
  'legacy episode focus must stay visible without a shadow, even on the playing episode');
assert.match(compatCss, /\.legacy-grid \.detail-episode\.is-focused:not\(\.is-playing\),\s*\.legacy-grid \.detail-episode:focus:not\(\.pointer-focus-muted\):not\(\.is-playing\) \{[^}]*background: #fff; color: #202126;/,
  'only non-playing episodes should switch to a contrasting fill on focus');

console.log('content page title, top spacing, and episode grid contract: PASS');
