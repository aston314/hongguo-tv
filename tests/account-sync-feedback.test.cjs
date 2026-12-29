const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const ui = '../core/cmd/hongguotv/ui/';
const source = fs.readFileSync(require.resolve(ui + 'app.js'), 'utf8');
function fn(name) {
  const match = source.match(new RegExp('  function ' + name + '\\([^]*?\\n  \\}'));
  assert.ok(match, name);
  return match[0];
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function status(state = 'idle', lastSync = 1000, error = '') {
  return { logged_in: true, profile: { uid: 'fixture-owner', name: '测试用户' }, sync: { state, last_sync: lastSync, error } };
}
function fixture(locale = 'zh-CN', desktopShell = false) {
  const nodes = {}, timers = [], moves = [], requests = [];
  let now = 10000, hidden = false, mode = 'account', accept = null;
  const document = {
    body: { id: 'body' }, activeElement: null,
    getElementById(id) {
      if (!nodes[id]) nodes[id] = {
        id, textContent: '', value: '', disabled: false, hidden: false, attrs: {},
        classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
        setAttribute(name, value) { this.attrs[name] = String(value); },
        getAttribute(name) { return this.attrs[name] || ''; }, removeAttribute(name) { delete this.attrs[name]; },
        closest() { return null; }, addEventListener(name, handler) { this[name] = handler; }
      };
      return nodes[id];
    },
    querySelectorAll(selector) {
      return selector === '#account-page .account-action' ? ['account-sync', 'account-logout', 'account-import-history'].map(id => document.getElementById(id)) : [];
    },
    querySelector() { return { textContent: '' }; }
  };
  class Clock extends Date { static now() { return now; } }
  const context = vm.createContext({setActionButton: (button, text) => { if (button) button.textContent = text; },
    document, Date: Clock, desktopShell, accountPage: document.getElementById('account-page'), accountLoginRequested:null,
    accountData: status(), accountStatusInitialized: true, accountBusy: false,
    accountNotice: '', accountNoticeIsError: false, accountSyncRequestPending: false, accountSyncRequestError: '',
    accountPollBusy: false, accountPollStartedAt: 0, accountRequestGeneration: 0, accountEpoch: 0,
    accountCountdownUntil: 0, accountPhoneCountryCode: '+86', smsVerification: null, accountQR: null,
    confirmOpen: false, supportModalOpen: false,
    accountKeypadOpen: () => false, accountPhoneValid: () => false,
    renderAccountNumber() {}, renderAccountQR() {}, renderAccountMessages() {},
    pageMode: () => mode, applicationHidden: () => hidden, notificationCheck() {},
    zoneOf: () => 'accountActions',
    focusables: () => Object.values(nodes).filter(node => !node.disabled && !node.hidden),
    firstContentFocus: () => document.getElementById('account-logout'),
    goFocus(node) { moves.push(node.id); document.activeElement = node; },
    uiText(key, fallback, params) { return context.HongguoI18n.t(key, params, fallback); },
    localizedError(error) { return error.message || String(error); },
    setAccountMessage(value) { context.accountNotice = value; context.renderAccount(); },
    setInterval(callback, delay) { timers.push({ callback, delay }); return timers.length; },
    fetch(url, options) {
      const result = deferred();
      requests.push({ url, options, result });
      return result.promise;
    },
    acceptAccountStatus(data) {
      if (accept) return accept(data);
      context.accountData = data; context.renderAccount();
    }
  });
  context.window = context;
  for (const file of ['locales/zh-CN.js', 'locales/zh-TW.js', 'locales/ja-JP.js', 'i18n.js']) {
    vm.runInContext(fs.readFileSync(require.resolve(ui + file), 'utf8'), context);
  }
  context.HongguoI18n.setLocale(locale);
  vm.runInContext(['accountSavedCount', 'accountLoginView', 'renderAccountProfile', 'renderAccount', 'accountRequest', 'pollAccount'].map(fn).join('\n'), context);
  vm.runInContext(source.split('\n').find(line => line.includes("document.getElementById('account-sync').addEventListener('click'")), context);
  const timer = source.slice(source.indexOf('  accountPollTimer = setInterval('), source.indexOf('\n  openStartupPage();'));
  vm.runInContext(timer, context);
  context.renderAccount();
  document.activeElement = nodes['account-sync'];
  return {
    context, document, nodes, moves, requests, timers,
    tick(ms = 1000) { now += ms; timers[0].callback(); },
    hidden(value) { hidden = value; }, mode(value) { mode = value; },
    acceptProduction() {
      Object.assign(context, {
        libraryData: { owner_id: 'fixture-owner' }, watchStatisticsCollector: null,
        updateFollowNotificationAccess() {}, setAccountPhoneCountry() {}, startPendingAccountHomeProgram() {},
        libraryQueue: Promise.resolve(), loadLibrary() {}
      });
      vm.runInContext(fn('acceptAccountStatus'), context);
    }
  };
}
function respond(request, data, ok = true) {
  request.result.resolve({ status: ok ? 200 : 400, json: async () => ({ ok, data, error: ok ? '' : 'fixture rejected' }) });
}
const settle = () => new Promise(resolve => setImmediate(resolve));

for (const desktop of [false, true]) {
  for (const locale of ['zh-CN', 'zh-TW', 'ja-JP']) {
    test(`${desktop ? 'desktop' : 'Android'} ${locale}: one activation stays focused through request, queue, execution and success`, async () => {
      const f = fixture(locale, desktop), c = f.context, sync = f.nodes['account-sync'];
      sync.click();
      assert.equal(sync.textContent, c.HongguoI18n.t('ui.syncRequesting'));
      assert.equal(sync.disabled, false);
      assert.equal(sync.attrs['aria-busy'], 'true');
      assert.equal(await c.accountRequest('sync'), false);
      assert.equal(f.requests.length, 1);
      respond(f.requests[0], status('queued'));
      await settle();
      assert.equal(sync.textContent, c.HongguoI18n.t('ui.syncPending'));
      assert.equal(f.nodes['account-sync-state'].textContent, c.HongguoI18n.t('ui.syncPending'));
      sync.click();
      assert.equal(f.requests.length, 1, 'queued action must not schedule another sync');
      f.tick();
      respond(f.requests[1], status('syncing'));
      await settle();
      assert.equal(sync.textContent, c.HongguoI18n.t('ui.syncing'));
      sync.click();
      assert.equal(f.requests.length, 2, 'running action must not schedule another sync');
      f.tick();
      respond(f.requests[2], status('idle', 2000));
      await settle();
      assert.equal(sync.textContent, c.HongguoI18n.t('account.syncNow'));
      assert.equal(f.nodes['account-sync-state'].textContent, c.HongguoI18n.t('ui.synced'));
      assert.equal(sync.attrs['aria-busy'], 'false');
      assert.equal(sync.attrs['aria-disabled'], 'false');
      assert.equal(f.document.activeElement, sync);
      assert.deepEqual(f.moves, [], 'completion must not jump to logout');
    });
  }
}

test('sync failure is displayed beside its button, survives rerender, and can be retried', async () => {
  const f = fixture(), c = f.context;
  let pending = c.accountRequest('sync');
  f.requests[0].result.reject(new Error('fixture network error'));
  assert.equal(await pending, false);
  c.renderAccount();
  assert.equal(f.nodes['account-sync-state'].textContent, '同步暂未完成');
  assert.equal(f.nodes['account-sync-detail'].textContent, 'fixture network error');
  assert.equal(f.nodes['account-sync'].attrs['aria-busy'], 'false');
  pending = c.accountRequest('sync');
  respond(f.requests[1], status('queued'));
  assert.equal(await pending, true);
  assert.equal(f.nodes['account-sync-state'].textContent, '等待同步');
  c.acceptAccountStatus(status('error', 1000, 'fixture upstream failure'));
  assert.equal(f.nodes['account-sync-detail'].textContent, 'fixture upstream failure');
  assert.equal(f.document.activeElement, f.nodes['account-sync']);
});

test('an in-flight status poll cannot replace a newer manual sync response', async () => {
  const f = fixture(), c = f.context;
  const oldPoll = c.pollAccount();
  const manual = c.accountRequest('sync');
  respond(f.requests[1], status('queued'));
  await manual;
  respond(f.requests[0], status('idle'));
  await oldPoll;
  assert.equal(c.accountData.sync.state, 'queued');
  assert.equal(f.nodes['account-sync-state'].textContent, '等待同步');
});

test('missing status in a sync response releases the busy state and reports an error', async () => {
  const f = fixture(), c = f.context;
  const pending = c.accountRequest('sync');
  respond(f.requests[0], null);
  assert.equal(await pending, false);
  assert.equal(c.accountSyncRequestPending, false);
  assert.equal(f.nodes['account-sync'].attrs['aria-busy'], 'false');
  assert.equal(f.nodes['account-sync-detail'].textContent, c.HongguoI18n.t('ui.accountStateFailed'));
});

test('aborting a manual request releases its UI and a late response cannot replace a newer round', async () => {
  const f = fixture(), c = f.context, controller = new AbortController();
  const oldRequest = c.accountRequest('sync', {}, controller.signal);
  controller.abort();
  assert.equal(c.accountBusy, false);
  assert.equal(c.accountSyncRequestPending, false);
  assert.equal(f.nodes['account-sync'].attrs['aria-busy'], 'false');
  const newRequest = c.accountRequest('sync');
  respond(f.requests[1], status('queued'));
  assert.equal(await newRequest, true);
  respond(f.requests[0], status('idle', 3000));
  assert.equal(await oldRequest, false);
  assert.equal(c.accountData.sync.state, 'queued');
  assert.equal(f.nodes['account-sync-state'].textContent, '等待同步');
});

test('busy polling is serial and returns to the normal cadence after completion or leaving the page', async () => {
  const f = fixture(), c = f.context;
  assert.equal(f.timers[0].delay, 1000);
  c.accountData = status('syncing');
  f.tick();
  f.tick();
  assert.equal(f.requests.length, 1, 'slow status request must not overlap');
  respond(f.requests[0], status('idle', 2000));
  await settle();
  f.tick(6000);
  assert.equal(f.requests.length, 1, 'completed sync must return to 8-second interval');
  f.tick();
  assert.equal(f.requests.length, 2);
  respond(f.requests[1], status('syncing'));
  await settle();
  f.mode('player');
  f.tick();
  assert.equal(f.requests.length, 2, 'playback must not use fast polling');
  f.hidden(true);
  f.tick(8000);
  assert.equal(f.requests.length, 2, 'hidden application must not poll');
});

test('completion while navigating to another control never steals focus', async () => {
  const f = fixture(), c = f.context;
  const pending = c.accountRequest('sync');
  f.document.activeElement = f.nodes['account-logout'];
  respond(f.requests[0], status('queued'));
  await pending;
  assert.equal(f.document.activeElement, f.nodes['account-logout']);
  assert.deepEqual(f.moves, []);
});

test('successful background recovery or account change clears an earlier request error', () => {
  const f = fixture(), c = f.context;
  f.acceptProduction();
  c.accountSyncRequestError = 'old request error';
  c.acceptAccountStatus(status('syncing'));
  assert.equal(c.accountSyncRequestError, '');
  c.accountSyncRequestError = 'old request error';
  c.acceptAccountStatus(status('idle', 2000));
  assert.equal(c.accountSyncRequestError, '');
  c.accountData = { logged_in: false, sync: { state: 'local' } };
  c.libraryData = { owner_id: '' };
  c.accountSyncRequestError = 'stale signed-out error';
  c.acceptAccountStatus({ logged_in: false, sync: { state: 'local' } });
  assert.equal(c.accountSyncRequestError, 'stale signed-out error', 'unchanged state must not mask a request error');
});

test('signed-out requests are blocked and other account requests keep their existing busy guard', async () => {
  const f = fixture(), c = f.context;
  c.accountData = { logged_in: false, sync: { state: 'local' } };
  c.renderAccount();
  assert.equal(f.nodes['account-sync'].disabled, true);
  assert.equal(await c.accountRequest('sync'), false);
  assert.equal(f.requests.length, 0);
  c.accountData = status();
  const pending = c.accountRequest('logout');
  assert.equal(f.nodes['account-sync'].disabled, true);
  assert.equal(await c.accountRequest('sync'), false);
  respond(f.requests[0], { logged_in: false, sync: { state: 'local' } });
  await pending;
  assert.equal(f.nodes['account-sync'].disabled, true);
});

test('accepted cloud progress awaiting readback never claims completed sync', () => {
  const f = fixture(), c = f.context;
  const data = status('pending');
  data.sync.pending = 2; data.sync.awaiting_confirmation = 2;
  c.acceptAccountStatus(data);
  assert.equal(f.nodes['account-sync-state'].textContent, '云端待确认');
  assert.match(f.nodes['account-sync-detail'].textContent, /2 项观看进度已上传，等待云端读回确认/);
  data.sync.pending = 3;
  c.acceptAccountStatus(data);
  assert.equal(f.nodes['account-sync-state'].textContent, '等待同步');
  assert.match(f.nodes['account-sync-detail'].textContent, /3 项记录待同步/);
  c.acceptAccountStatus(status('idle',2000));
  assert.equal(f.nodes['account-sync-state'].textContent, '已同步');
});
