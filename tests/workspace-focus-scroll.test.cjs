const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'), 'utf8');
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
      id, tagName: 'BUTTON', disabled: false,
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
  const merge = node('account-import-history', ['account-action'], 510);
  const sidebar = node('sidebar', ['side-item']);
  const button = node('playback-repair-toggle', ['repair-action', 'account-action'], 325);
  const context = vm.createContext({
    document, accountPage:page, requestAnimationFrame:fn=>fn(), remoteFocusTarget:()=>document.activeElement, coreConnectionModalOpen: false, supportModalOpen: false,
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
  vm.runInContext(['revealSidebarFocus', 'revealAccountFocus', 'revealMediaPosterFocus', 'zoneOf', 'goFocus', 'moveFrom'].map(fn).join('\n'), context);
  return { context, document, nodes, page, logout, sync, merge, sidebar, button };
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
  f.context.goFocus(f.merge);
  assert.equal(f.page.scrollTop, 28);
  assert.equal(f.merge.getBoundingClientRect().bottom, 534);
  f.context.goFocus(f.merge);
  assert.equal(f.page.scrollTop, 28, 'repeated focus must not move the page');
});

test('sync stays bounded when merge is disabled and can return to the left card', () => {
  const f = runtime();
  f.merge.disabled = true;
  assert.equal(f.context.moveFrom(f.sync, 'down'), null);
  assert.equal(f.context.moveFrom(f.sync, 'left'), f.logout);
});

test('enabled merge keeps its original order and the final action stays bounded', () => {
  const f = runtime();
  assert.equal(f.context.moveFrom(f.sync, 'down'), f.merge);
  assert.equal(f.context.moveFrom(f.merge, 'down'), null);
  assert.equal(f.context.moveFrom(f.merge, 'up'), f.sync);
  assert.equal(f.context.moveFrom(f.merge, 'left'), f.logout);
});

test('logged-out users do not focus disabled account actions', () => {
  const f = runtime();
  f.context.accountData = { logged_in: false };
  f.sync.disabled = f.merge.disabled = true;
  assert.equal(f.context.moveFrom(f.logout, 'right'), null);
  assert.equal(f.sync.disabled, true);
  assert.equal(f.merge.disabled, true);
});
