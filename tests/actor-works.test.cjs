const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
require('./helpers/app-text.cjs');

const source = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'), 'utf8');

function element(tag) {
  return {
    tagName: tag.toUpperCase(), children: [], dataset: {}, attributes: {}, className: '', textContent: '',
    appendChild(child) { this.children.push(child); return child; },
    addEventListener(type, handler) { this.handlers = this.handlers || {}; this.handlers[type] = handler; },
    setAttribute(name, value) { this.attributes[name] = value; },
    classList: { add() {}, remove() {}, contains() { return false; } }
  };
}

function rankFixture() {
  const rows = [];
  const rankList = element('div');
  Object.defineProperty(rankList, 'innerHTML', { set() { rankList.children = []; } });
  const update = element('span');
  const c = vm.createContext({setActionButton: (button, text) => { if (button) button.textContent = text; },
    rankItems: [], rankList, rankSelection: { rank: 'ranklist_celebrity' },
    document: {
      createElement: element,
      getElementById(id) { return id === 'rank-list-update' ? update : element('span'); }
    },
    rankLabel: () => '演员榜', dramaMeta: () => '演员简介', setCover() {},
    openActorWorks(item, preserve, opener) { c.openedActor = item; c.actorOpener = opener; }, startPlayer(item, opener) { c.played = item; c.playOpener = opener; },
    openDetail(item, tab, opener) { c.openedDetail = item; c.detailOpener = opener; }, dramaPoster(image) { return image; }, goFocus() {}, firstRankRow() {},
    tryScrollIntoView() {}, rows
  });
  const start = source.indexOf('  function renderRank(');
  const end = source.indexOf('  function renderNew(', start);
  require('./helpers/app-text.cjs').installContentText(c);
  vm.runInContext(source.slice(start, end), c);
  return { c, rankList };
}

test('ranking actor rows expose a selectable works action instead of starting playback', () => {
  const { c, rankList } = rankFixture();
  const actor = { series_id: 'actor-1234567890123456789', actor_id: '1234567890123456789', title: '测试演员', cover: 'https://avatar' };
  c.renderRank([actor], false);

  assert.equal(rankList.children.length, 1);
  const row = rankList.children[0];
  const action = row.children[3].children[0];
  assert.equal(action.className, 'rank-row-actor');
  action.handlers.click({ stopPropagation() {} });
  assert.equal(c.openedActor.actor_id, actor.actor_id);
  assert.equal(c.played, undefined);
  assert.equal(c.actorOpener, action);
  row.handlers.click({ target: { closest() { return null; } } });
  assert.equal(c.actorOpener, row);
  assert.equal(c.played, undefined);
});

test('drama rank row plays directly and has no redundant play action; detail keeps its opener', () => {
  const { c, rankList } = rankFixture();
  const drama = { series_id: 'drama-1', title: '测试短剧' };
  c.renderRank([drama], false);
  const row = rankList.children[0];
  assert.equal(row.children[3].children.length, 1);
  const action = row.children[3].children[0];
  assert.equal(action.className, 'rank-row-detail');
  assert.equal(action.dataset.focus, 'rank-detail-drama-1');
  assert.equal(row.dataset.focus, 'rank-item-drama-1');
  let stopped = 0;
  action.handlers.click({ stopPropagation() { stopped++; } });
  assert.equal(stopped, 1);
  assert.equal(c.openedDetail, drama);
  assert.equal(c.detailOpener, action);
  row.handlers.click({ target: { closest() { return action; } } });
  assert.equal(c.played, undefined);
  row.handlers.click({ target: { closest() { return null; } } });
  assert.equal(c.played, drama);
  assert.equal(c.playOpener, row);
});

test('rank D-pad skips obsolete playback button; row and its single action keep deterministic routes', () => {
  const rows = [0, 1, 2].map(i => ({ i, querySelector() { return this.action; } }));
  rows.forEach(row => { row.action = { closest() { return row; } }; });
  const filter = {}, boundary = {}, subtab = {};
  const start = source.indexOf("    if (zone === 'rankItems') {");
  const end = source.indexOf("    if (zone === 'newTabs') {", start);
  const c = vm.createContext({
    moveWithinZone(zone, row, dir) { assert.equal(zone, 'rankItems'); return rows[row.i + (dir === 'up' ? -1 : 1)] || null; },
    firstRankFilterEntry() { return filter; }, firstVisible() { return subtab; },
    rankPager: {}, listBoundary(pager, row, dir, anchor) { assert.equal(dir, 'down'); assert.equal(row, rows[2]); return anchor || boundary; }
  });
  vm.runInContext('function route(zone, current, direction) { ' + source.slice(start, end) + ' }', c);
  assert.equal(c.route('rankItems', rows[0], 'right'), rows[0].action);
  assert.equal(c.route('rankActions', rows[0].action, 'left'), rows[0]);
  assert.equal(c.route('rankActions', rows[0].action, 'up'), filter);
  assert.equal(c.route('rankActions', rows[0].action, 'down'), rows[1]);
  assert.equal(c.route('rankActions', rows[1].action, 'up'), rows[0]);
  assert.equal(c.route('rankActions', rows[2].action, 'down'), rows[2].action);
  assert.equal(c.route('rankActions', rows[2].action, 'right'), null);
  assert.equal(c.route('rankItems', rows[2], 'down'), boundary);
});

test('actor works modal traps focus, restores its opener on Back, and retries without replacing the opener', () => {
  const focusBlock = source.slice(source.indexOf('  function focusables('), source.indexOf('  function firstVisible('));
  const modalMove = source.slice(source.indexOf('  function moveModalFrom('), source.indexOf('  function moveFrom('));
  const actorBlock = source.slice(source.indexOf('  function renderActorWorks('), source.indexOf('  function applyRankFilter('));
  assert.match(source, /if \(typeof actorWorksOpen !== 'undefined' && actorWorksOpen && !event\.target\.closest\('#actor-works-modal'\)\)/);
  assert.match(source, /if \(typeof actorWorksOpen !== 'undefined' && actorWorksOpen\) \{\s*if \(key === 'Escape' \|\| key === 'Backspace'\) handleBack\(\);/);
  assert.match(actorBlock, /openActorWorks\(actorWorksItem, true\)/);
  assert.match(actorBlock, /\/api\/v1\/actors\/works\?actor_id=/);
  assert.match(actorBlock, /actorWorksReturnFocus = arguments\.length > 2 && arguments\[2\] \? arguments\[2\] : document\.activeElement/);
  assert.match(actorBlock, /goFocus\(target\)/);
  assert.match(actorBlock, /if \(!restoreSearchSuggestionFocus\(\)\) goFocus\(target\)/);
  assert.match(focusBlock, /actorWorksOpen\) \{ if \(!element\.closest\('#actor-works-modal'\)\) return false; \}/);
  assert.match(modalMove, /if \(zone === 'actorWorks'\)/);
  assert.match(source, /rank-row-detail, \.rank-row-actor/);
});
