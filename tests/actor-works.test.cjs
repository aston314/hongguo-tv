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

test('actor rank has one row action, with works and exact opener retained', () => {
  const { c, rankList } = rankFixture();
  const actor = { series_id: 'actor-1234567890123456789', actor_id: '1234567890123456789', title: '测试演员', cover: 'https://avatar' };
  c.renderRank([actor], false);
  const row = rankList.children[0];
  assert.equal(row.children.length, 3);
  assert.ok(row.children.every(el => el.tagName !== 'BUTTON'));
  row.handlers.click();
  assert.equal(c.openedActor.actor_id, actor.actor_id);
  assert.equal(c.actorOpener, row);
  assert.equal(c.played, undefined);
});

test('drama rank plays on the whole row and upcoming entries still open detail', () => {
  const { c, rankList } = rankFixture();
  const drama = { series_id: 'drama-1', title: '测试短剧' };
  c.renderRank([drama], false);
  const row = rankList.children[0];
  assert.equal(row.children.length, 3);
  assert.ok(row.children.every(el => el.tagName !== 'BUTTON'));
  assert.equal(row.dataset.focus, 'rank-item-drama-1');
  row.handlers.click();
  assert.equal(c.played, drama);
  assert.equal(c.playOpener, row);
  const upcoming = { series_id: 'drama-2', title: '待上线', upcoming: true };
  c.renderRank([upcoming], false);
  const upcomingRow = rankList.children[0];
  upcomingRow.handlers.click();
  assert.equal(c.openedDetail, upcoming);
  assert.equal(c.detailOpener, upcomingRow);
  assert.equal(c.played, drama);
});

test('rank D-pad moves directly between rows without obsolete nested actions', () => {
  const rows = [0, 1, 2].map(i => ({ i }));
  const filter = {}, boundary = {}, subtab = {};
  const start = source.indexOf("    if (zone === 'rankItems') {");
  const end = source.indexOf("    if (zone === 'newTabs') {", start);
  const c = vm.createContext({
    moveWithinZone(zone, row, dir) { assert.equal(zone, 'rankItems'); return rows[row.i + (dir === 'up' ? -1 : 1)] || null; },
    firstRankFilterEntry() { return filter; }, firstVisible() { return subtab; },
    rankPager: {}, listBoundary(pager, row, dir) { assert.equal(dir, 'down'); assert.equal(row, rows[2]); return boundary; }
  });
  vm.runInContext('function route(zone, current, direction) { ' + source.slice(start, end) + ' }', c);
  assert.equal(c.route('rankItems', rows[0], 'right'), null);
  assert.equal(c.route('rankItems', rows[0], 'left'), subtab);
  assert.equal(c.route('rankItems', rows[0], 'up'), filter);
  assert.equal(c.route('rankItems', rows[0], 'down'), rows[1]);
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
  assert.doesNotMatch(source, /rank-row-detail|rank-row-actor/);
  assert.match(source, /if \(item.actor_id\) openActorWorks\(item, false, row\);/);
});
