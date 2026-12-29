const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { uiText } = require('./helpers/app-text.cjs');

const source = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'), 'utf8');
const start = source.indexOf('  function offerFollowAtEnd(');
const end = source.indexOf('  function cancelEndRecommendationAutoplay(', start);
const implementation = source.slice(start, end);

function fixture({ loggedIn = true, status = 'ongoing', following = false, fail = false, deferred = false } = {}) {
  const requests = [];
  let finish;
  const notices = [];
  const nodes = Object.create(null);
  function node(id) {
    return nodes[id] || (nodes[id] = {
      id, textContent: '', disabled: false, attributes: {}, classes: new Set(),
      classList: {
        add(value) { this.owner.classes.add(value); },
        remove(value) { this.owner.classes.delete(value); },
        owner: null
      },
      classNames: null,
      setAttribute(name, value) { this.attributes[name] = value; }
    });
  }
  ['confirm-title', 'confirm-copy', 'confirm-accept', 'confirm-cancel', 'confirm-modal'].forEach(id => {
    const element = node(id);
    element.classList.owner = element;
    element.classList.toggle = function (value, enabled) { enabled ? this.add(value) : this.remove(value); };
  });
  const item = { series_id: 'series-1', title: '测试短剧', series_status: status, followed: following };
  const playback = { item, owner: 4 };
  const context = vm.createContext({
    Promise, Object,
    setActionButton: require('../core/cmd/hongguotv/ui/action-icons.js').set,
    document: { getElementById: node },
    accountData: { logged_in: loggedIn }, accountEpoch: 4, confirmationGeneration: 0,
    confirmReturnFocus: null, confirmAfterClose: null, confirmOpen: false, confirmOperation: null,
    activePlayback: playback, featuredItem: item, currentDetail: null,
    followPager: { loaded: true },
    canContinuePlayback: value => value === playback, pageMode: () => 'player', isPlaybackPage: () => true,
    followState: value => value.series_status, followIsActive: value => !!value.followed,
    fetchData: async (url, options) => { requests.push([url, JSON.parse(options.body)]); if (fail) throw new Error('network down'); if (deferred) return new Promise(resolve => { finish = resolve; }); return {confirmed:true}; },
    updateDetailActions() {}, showNotice: value => notices.push(value),
    localizedError: error => error.message, uiText, goFocus() {}
  });
  require('./helpers/app-text.cjs').installContentText(context);
  vm.runInContext(implementation, context);
  return { context, item, playback, requests, notices, nodes, finish: result => finish(result) };
}

test('the end prompt is only offered for a logged-in ongoing drama not already followed', () => {
  for (const options of [{ loggedIn: false }, { status: 'ended' }, { following: true }]) {
    const f = fixture(options);
    assert.equal(f.context.offerFollowAtEnd(f.playback, {}), false);
    assert.equal(f.context.confirmOpen, false);
  }
  const f = fixture();
  assert.equal(f.context.offerFollowAtEnd(f.playback, { related: [] }, () => {}), true);
  assert.equal(f.context.confirmOpen, true);
  assert.equal(f.nodes['confirm-cancel'].textContent, '暂不追更');
});

test('a prompt captured under another account cannot follow the old playback in the new account', () => {
  const f = fixture();
  f.context.offerFollowAtEnd(f.playback, {});
  f.context.accountEpoch++;
  f.context.confirmOpen = false;
  f.context.confirmOperation = null;
  assert.equal(f.context.offerFollowAtEnd(f.playback, {}), false);
  assert.equal(f.requests.length, 0);
});

test('confirming follow posts to the account API and updates the active drama', async () => {
  const f = fixture();
  f.context.offerFollowAtEnd(f.playback, {});
  assert.equal(await f.context.confirmOperation(), true);
  assert.deepEqual(f.requests, [['/api/v1/follow', { series_id: 'series-1', enabled: true }]]);
  assert.equal(f.item.following_update, true);
  assert.equal(f.item.followed, true);
  assert.equal(f.context.followPager.loaded, false);
  assert.deepEqual(f.notices, ['已加入追更']);
});

test('a failed follow request keeps the prompt open with a retryable error', async () => {
  const f = fixture({ fail: true });
  f.context.offerFollowAtEnd(f.playback, {});
  assert.equal(await f.context.confirmOperation(), false);
  assert.equal(f.context.confirmOpen, true);
  assert.match(f.nodes['confirm-copy'].textContent, /追更未完成：network down/);
  assert.equal(f.item.followed, false);
});

test('pending follow shows immediate loading and suppresses repeated submissions until confirmed', async () => {
  const f = fixture({ deferred: true });
  f.context.offerFollowAtEnd(f.playback, {});
  const button = f.nodes['confirm-accept'];
  const pending = f.context.confirmOperation();
  assert.equal(button.attributes['aria-busy'], 'true');
  assert.equal(button.textContent, '正在追更…');
  assert.equal(f.item.followed, false);
  assert.equal(await f.context.confirmOperation(), false);
  assert.equal(f.requests.length, 1);
  f.finish({ confirmed: true });
  assert.equal(await pending, true);
  assert.equal(button.attributes['aria-busy'], 'false');
  assert.equal(button.textContent, '追更');
  assert.equal(f.item.followed, true);
});

test('a stale completion cannot overwrite a reopened confirmation button', async () => {
  const f = fixture({ deferred: true });
  f.context.offerFollowAtEnd(f.playback, {});
  const pending = f.context.confirmOperation();
  f.context.confirmationGeneration++;
  f.nodes['confirm-accept'].textContent = '其他操作';
  f.nodes['confirm-accept'].setAttribute('aria-busy', 'false');
  f.finish({confirmed:true});
  assert.equal(await pending, false);
  assert.equal(f.nodes['confirm-accept'].textContent, '其他操作');
  assert.equal(f.item.followed, false);
});
