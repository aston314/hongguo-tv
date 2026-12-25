'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ui = path.join(__dirname, '../core/cmd/hongguotv/ui');
const css = fs.readFileSync(path.join(ui, 'tv-visual-polish.css'), 'utf8');
const html = fs.readFileSync(path.join(ui, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(ui, 'app.js'), 'utf8');

function fn(name) {
  const match = app.match(new RegExp('  function ' + name + '\\([^]*?\\n  \\}'));
  assert.ok(match, name);
  return match[0];
}

test('TV poster labels have two reserved lines without altering poster sizing or desktop', () => {
  assert.match(html, /compat\.css[^>]*>\s*<link rel="stylesheet" href="\/tv-visual-polish\.css">/);
  const titleBlock = css.match(/(?:html:not\(\.desktop-shell\) \.search-result-card-title,[^]*?)\{([^}]+)\}/);
  assert.ok(titleBlock);
  for (const name of ['search-result-card-title', 'new-card-title', 'library-card-title', 'actor-work-title', 'follow-card-copy strong', 'related-card strong', 'end-recommendation-card strong']) {
    assert.ok(titleBlock[0].includes('html:not(.desktop-shell) .' + name));
  }
  assert.match(titleBlock[1], /height: 46px;/);
  assert.match(titleBlock[1], /line-height: 23px;/);
  assert.match(titleBlock[1], /font-size: 17px;/);
  assert.match(titleBlock[1], /white-space: normal;/);
  assert.match(titleBlock[1], /-webkit-line-clamp: 2;/);
  // Rank rows are list cards, not the poster grids governed by this test.
  const nonRankRules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]+)\}/g)]
    .filter(rule => !rule[1].includes('.rank-row'));
  for (const rule of nonRankRules) assert.doesNotMatch(rule[2], /(?:aspect-ratio|grid-template-columns)/);
  assert.doesNotMatch(css, /(?:\.side-item|\.sidebar\s*\{)/);
  assert.match(css, /\.library-progress \{ height: 4px; background: #50515e; \}/);
});

test('recommendation feed removes only duplicate upper-left copy', () => {
  assert.match(css, /html:not\(\.desktop-shell\) \.app-shell\[data-mode="recommend"\] \.hero\.is-feed \.hero-top-copy\s*\{\s*display: none;\s*\}/);
  assert.doesNotMatch(css, /\.hero-(?:title|episode|summary|top-right)\s*\{/);
  for (const id of ['hero-top-count', 'hero-rank-badge', 'hero-series-title', 'hero-feed-focus']) {
    assert.ok(html.includes('id="' + id + '"'), id + ' remains available');
  }
});

function node(classes = '', id = '') {
  const n = { dataset: {}, attrs: {}, children: [], events: {}, parentElement: null, id, textContent: '' };
  let set = new Set(classes.split(' ').filter(Boolean));
  n.classList = {
    contains: c => set.has(c),
    add: c => set.add(c),
    remove: c => set.delete(c),
    toggle(c, force) { if (force === undefined) force = !set.has(c); force ? set.add(c) : set.delete(c); return !!force; }
  };
  Object.defineProperty(n, 'className', { get: () => [...set].join(' '), set: v => { set = new Set(v.split(' ').filter(Boolean)); } });
  Object.defineProperty(n, 'innerHTML', { set: () => { n.children = []; } });
  n.appendChild = el => {
    if (el.parentElement) el.parentElement.children = el.parentElement.children.filter(child => child !== el);
    n.children.push(el); el.parentElement = n; return el;
  };
  n.setAttribute = (name, value) => n.attrs[name] = value;
  n.getAttribute = name => n.attrs[name];
  n.removeAttribute = name => delete n.attrs[name];
  n.addEventListener = (name, cb) => n.events[name] = cb;
  n.querySelectorAll = selector => {
    const names = selector.split('.').filter(Boolean);
    return n.children.flatMap(el => [
      ...(names.every(c => el.classList.contains(c)) ? [el] : []),
      ...el.querySelectorAll(selector)
    ]);
  };
  return n;
}

function fixture(desktopShell = false) {
  const header = node('rank-heading-actions');
  const results = node('rank-list-heading');
  const ids = {
    'rank-filter-open': node('rank-filter-open', 'rank-filter-open'),
    'rank-filter-state': node(),
    'rank-filter-options': node('rank-filter-options'),
    'rank-filter-modal': node('is-hidden'),
    'rank-filter-close': node('rank-filter-close', 'rank-filter-close'),
    'rank-filter-cancel': node('rank-filter-close', 'rank-filter-cancel'),
    'rank-filter-apply': node('rank-filter-apply', 'rank-filter-apply'),
    'rank-filter-toggle': node('rank-filter-toggle', 'rank-filter-toggle')
  };
  header.appendChild(ids['rank-filter-open']);
  const rankOptions = [
    { id: 'all', label: '全部', children: [
      { id: 'ranklist_hot_play_sc', label: '热播榜', panels: [{ type: 'other', label: '综合', options: [
        { id: '', label: '总榜' }, { id: 'gender_male', label: '男频' }, { id: 'gender_female', label: '女频' }
      ]}]},
      { id: 'ranklist_subscribe', label: '预约榜' }
    ]},
    { id: 'human', label: '真人剧', children: [
      { id: 'human_hot_play', label: '热播榜', panels: [{ type: 'other', label: '综合', options: [
        { id: 'gender_male', label: '男频' }, { id: 'gender_female', label: '女频' }
      ]}]}
    ]}
  ];
  const state = { focus: null, requests: [], redraws: 0 };
  const context = vm.createContext({setActionButton: (button, text) => { if (button) button.textContent = text; },
    desktopShell, rankOptions, rankSelection: { rank: 'human', rank_sub: 'human_hot_play', rank_panel: 'gender_male' },
    rankDraftSelection: null, rankFilterOpen: false,
    document: {
      getElementById: id => ids[id],
      querySelector: selector => selector === '#rank-page .rank-list-heading' ? results : null,
      createElement: () => node()
    },
    zoneOf: el => el.classList.contains('rank-filter-open') ? 'rankFilters' : 'rankModal',
    focusables: selector => ids['rank-filter-options'].querySelectorAll(selector),
    firstVisible: selector => selector === '#rank-filter-toggle, #rank-filter-open.is-inline' ?
      (desktopShell ? ids['rank-filter-toggle'] : ids['rank-filter-open']) :
      ids['rank-filter-options'].querySelectorAll(selector)[0] || null,
    uiText: (_key, fallback) => fallback,
    goFocus: target => { state.focus = target; },
    showNotice: message => { throw Error(message); },
    renderRankSelectors: () => { state.redraws++; },
    loadRank: () => { state.requests.push(JSON.parse(JSON.stringify(context.rankSelection))); },
    revealSidebarFocus: () => {},
    moveGrid: () => null,
    moveWithinZone: () => 'desktop-sequential'
  });
  for (const name of ['rankOptionLabel', 'rankPanelLabel', 'rankFilterSummary', 'configureRankFilterLayout',
    'updateRankFilterSummary', 'firstRankFilterToggle', 'openRankFilter', 'closeRankFilter', 'applyRankFilter', 'moveModalFrom']) {
    vm.runInContext(fn(name), context);
  }
  return { context, ids, header, results, state, rankOptions,
    choices: () => ids['rank-filter-options'].querySelectorAll('.rank-filter-option'),
    selected: () => ids['rank-filter-options'].querySelectorAll('.rank-filter-option.is-selected') };
}

test('TV moves the existing trigger and shows the selected panel only once', () => {
  const f = fixture();
  f.context.configureRankFilterLayout();
  assert.equal(f.header.children.length, 0);
  assert.deepEqual(f.results.children, [f.ids['rank-filter-open']]);
  assert.equal(f.context.firstRankFilterToggle(), f.ids['rank-filter-open']);
  f.context.updateRankFilterSummary(f.rankOptions[1].children[0]);
  assert.equal(f.ids['rank-filter-open'].textContent, '筛选 · 男频');
  assert.equal(f.ids['rank-filter-open'].getAttribute('aria-label'), '筛选: 真人剧 · 热播榜 · 男频');
  assert.match(css, /html:not\(\.desktop-shell\) #rank-filter-panel \{ display: none; \}/);
  assert.match(app, /rankFilters: '\.rank-filter-toggle, \.rank-filter-open\.is-inline'/);
  assert.match(app, /if \(desktopShell\) \(sub && sub\.panels \|\| \[\]\)\.forEach/);
  const desktop = fixture(true);
  desktop.context.configureRankFilterLayout();
  assert.deepEqual(desktop.header.children, [desktop.ids['rank-filter-open']]);
  assert.equal(desktop.results.children.length, 0);
  assert.equal(desktop.context.firstRankFilterToggle(), desktop.ids['rank-filter-toggle']);
});

test('combined rank filter preserves all board/panel pairs, drafts, and exact return focus', () => {
  const f = fixture();
  f.context.configureRankFilterLayout();
  f.context.openRankFilter();
  assert.equal(f.choices().length, 7, 'empty/default panel is the same request as board default');
  assert.equal(new Set(f.choices().map(el => el.dataset.focus)).size, 7, 'identical panel IDs across different boards need unique focus keys');
  assert.equal(f.selected().length, 1);
  assert.equal(f.state.focus, f.selected()[0]);
  assert.match(f.selected()[0].dataset.focus, /human-human_hot_play-panel-/);
  assert.equal(f.ids['rank-filter-modal'].getAttribute('aria-hidden'), 'false');

  const other = f.choices().find(el => el.dataset.focus === 'rank-filter-all-ranklist_hot_play_sc-panel-0-2');
  assert.ok(other);
  other.events.click();
  assert.equal(f.selected().length, 1);
  assert.equal(other.attrs['aria-pressed'], 'true');
  assert.equal(f.context.rankSelection.rank, 'human', 'selection remains draft until apply');
  f.context.closeRankFilter(true);
  assert.equal(f.context.rankSelection.rank, 'human');
  assert.equal(f.state.focus, f.ids['rank-filter-open']);
  assert.equal(f.state.requests.length, 0);

  f.context.openRankFilter();
  f.choices().find(el => el.dataset.focus === 'rank-filter-all-ranklist_hot_play_sc-panel-0-2').events.click();
  f.context.applyRankFilter();
  assert.deepEqual(f.state.requests, [{ rank: 'all', rank_sub: 'ranklist_hot_play_sc', rank_panel: 'gender_female' }]);
  assert.equal(f.state.focus, f.ids['rank-filter-open']);
  assert.equal(f.state.redraws, 1);
  assert.equal(f.ids['rank-filter-modal'].getAttribute('aria-hidden'), 'true');
});

test('TV rank filter D-pad has reachable close, grid and footer; desktop keeps sequential route', () => {
  const f = fixture();
  f.context.openRankFilter();
  const selected = f.selected()[0], { ids, context } = f;
  assert.equal(context.moveModalFrom(ids['rank-filter-close'], 'down'), selected);
  assert.equal(context.moveModalFrom(selected, 'up'), ids['rank-filter-close']);
  assert.equal(context.moveModalFrom(selected, 'down'), ids['rank-filter-apply']);
  assert.equal(context.moveModalFrom(ids['rank-filter-apply'], 'left'), ids['rank-filter-cancel']);
  assert.equal(context.moveModalFrom(ids['rank-filter-cancel'], 'right'), ids['rank-filter-apply']);
  assert.equal(context.moveModalFrom(ids['rank-filter-apply'], 'up'), selected);
  const desktop = fixture(true);
  desktop.context.openRankFilter();
  assert.equal(desktop.context.moveModalFrom(desktop.selected()[0], 'down'), 'desktop-sequential');
});

test('TV rank list reserves focus clearance, compact cards and stable secondary actions', () => {
  assert.match(css, /html:not\(\.desktop-shell\) \.rank-list \{ padding-top: 12px; gap: 12px; \}/);
  assert.match(css, /html:not\(\.desktop-shell\) \.rank-row \{[^}]*min-height: 138px;[^}]*background: #1d1e27;[^}]*scroll-margin: 12px;/);
  assert.match(css, /html:not\(\.desktop-shell\) \.rank-row-side \.rank-row-detail,\s*html:not\(\.desktop-shell\) \.rank-row-side \.rank-row-actor \{[^}]*min-height: 42px;[^}]*border-radius: 21px;/);
  assert.match(css, /html:not\(\.desktop-shell\) \.rank-row-detail\.is-focused,[\s\S]*?box-shadow: 0 0 0 3px #fff;\s*transform: none;/);
  assert.match(css, /html\.legacy-flex-gap:not\(\.desktop-shell\) \.rank-row \+ \.rank-row \{ margin-top: 12px; \}/);
  assert.match(css, /html\.legacy-grid:not\(\.desktop-shell\) \.rank-row \{ gap: 0; \}/);
});
