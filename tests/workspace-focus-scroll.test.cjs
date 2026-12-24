const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'), 'utf8');
const html = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/index.html'), 'utf8');
function fn(name) {
  const match = source.match(new RegExp('  function ' + name + '\\([^]*?\\n  \\}'));
  assert.ok(match, name);
  return match[0];
}

function runtime(mode = 'account') {
  const nodes = {};
  const page = {
    clientHeight: 540, clientTop: 0, scrollTop: 0, parentElement: null,
    classList: { contains: () => false },
    getBoundingClientRect: () => ({ top: 0, bottom: 540 })
  };
  function node(id, classes, top = 100, height = 52) {
    const value = {
      id, tagName: id === 'account-sync-note' ? 'P' : 'BUTTON', disabled: false,
      classList: { contains: name => classes.includes(name) },
      parentElement: page,
      getClientRects: () => value.hidden ? [] : [{}],
      getBoundingClientRect: () => ({ top: top - page.scrollTop, bottom: top + height - page.scrollTop }),
      closest: selector => selector === '#' + mode + '-page' ? page : null,
      focus() { document.activeElement = value; },
      scrollIntoView() { throw Error('must not force bottom alignment'); }
    };
    nodes[id] = value;
    return value;
  }
  const document = { body: {}, activeElement: null, getElementById: id => nodes[id] || null };
  const logout = node('account-logout', ['account-action']);
  const sync = node('account-sync', ['account-action'], 300);
  const merge = node('account-import-history', ['account-action'], 400);
  const note = node('account-sync-note', ['account-reading'], 510, 103);
  const sidebar = node('sidebar', ['side-item']);
  const button = node('playback-repair-toggle', ['repair-action', 'account-action'], 325);
  const context = vm.createContext({
    document, coreConnectionModalOpen: false, supportModalOpen: false,
    accountCountryModalOpen: false, detailModalOpen: false, confirmOpen: false,
    playerOptionsOpen: false, rankFilterOpen: false, discussionOpen: false,
    scanModalOpen: () => false, accountKeypadOpen: () => false,
    accountData: { logged_in: true }, accountLoginMethod: 'phone',
    accountLeftFocus: logout, lastPageFocus: {}, lastContentFocus: null,
    pageMode: () => mode, activeSidebar: () => sidebar, markFocus() {},
    moveGrid: () => null,
    firstVisible: selector => nodes[selector.slice(1)] && !nodes[selector.slice(1)].disabled && !nodes[selector.slice(1)].hidden ? nodes[selector.slice(1)] : null,
    isFocusTarget: value => !!(value && !value.disabled && !value.hidden),
    focusables: () => [logout],
    window: { getComputedStyle: value => ({ visibility: 'visible', overflowY: value === page ? 'auto' : 'visible' }) }
  });
  vm.runInContext(['revealSidebarFocus', 'zoneOf', 'goFocus', 'moveFrom'].map(fn).join('\n'), context);
  return { context, document, nodes, page, logout, sync, merge, note, sidebar, button };
}

test('focusing a visible settings switch leaves the title and scroll position unchanged', () => {
  const f = runtime('settings');
  f.context.goFocus(f.button);
  assert.equal(f.document.activeElement, f.button);
  assert.equal(f.page.scrollTop, 0);
});

test('account focus reveals only clipped content and leaves room for its ring', () => {
  const f = runtime();
  f.context.goFocus(f.sync);
  assert.equal(f.page.scrollTop, 0);
  f.context.goFocus(f.note);
  assert.equal(f.page.scrollTop, 79);
  assert.equal(f.note.getBoundingClientRect().bottom, 534);
  f.context.goFocus(f.note);
  assert.equal(f.page.scrollTop, 79, 'repeated focus must not move the page');
});

test('the sync explanation stays reachable when merge is disabled and returns to sync or the left card', () => {
  const f = runtime();
  f.merge.disabled = true;
  assert.equal(f.context.zoneOf(f.note), 'accountReading');
  assert.equal(f.context.moveFrom(f.sync, 'down'), f.note);
  assert.equal(f.context.moveFrom(f.note, 'up'), f.sync);
  assert.equal(f.context.moveFrom(f.note, 'left'), f.logout);
  assert.equal(f.context.moveFrom(f.note, 'down'), null);
  assert.equal(f.context.moveFrom(f.note, 'right'), null);
});

test('enabled merge keeps its original order before the reading region', () => {
  const f = runtime();
  assert.equal(f.context.moveFrom(f.sync, 'down'), f.merge);
  assert.equal(f.context.moveFrom(f.merge, 'down'), f.note);
  assert.equal(f.context.moveFrom(f.note, 'up'), f.merge);
  assert.equal(f.context.moveFrom(f.merge, 'up'), f.sync);
});

test('logged-out users can read the explanation without enabling any account action', () => {
  const f = runtime();
  f.context.accountData = { logged_in: false };
  f.sync.disabled = f.merge.disabled = true;
  assert.equal(f.context.moveFrom(f.logout, 'right'), f.note);
  assert.equal(f.context.moveFrom(f.note, 'up'), f.logout);
  assert.equal(f.sync.disabled, true);
  assert.equal(f.merge.disabled, true);
  f.context.accountLeftFocus = null;
  assert.equal(f.context.moveFrom(f.note, 'left'), f.logout);
});

test('the reading region is a localized note and is not an account action', () => {
  assert.match(html, /<p class="account-footnote account-reading" id="account-sync-note" tabindex="0" data-focus="account-sync-note" role="note" data-i18n="account.syncFootnote">/);
});
