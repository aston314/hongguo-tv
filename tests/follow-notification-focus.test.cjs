const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'), 'utf8');
const html = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/index.html'), 'utf8');
const appCss = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.css'), 'utf8');
const compatCss = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/compat.css'), 'utf8');
function slice(from, to) {
  return source.slice(source.indexOf('  function ' + from + '('), source.indexOf('  function ' + to + '('));
}

function fixture(count = 3, options = {}) {
  const nodes = [];
  const loggedIn = options.loggedIn !== false;
  const unread = options.unread === undefined ? (count ? 1 : 0) : options.unread;
  function node(id, classes = '', parent = null, x = 300, y = 60, tagName = 'div') {
    const names = new Set(classes.split(' ').filter(Boolean));
    const n = { id, parent, children: [], dataset: {}, listeners: {}, attributes: {}, disabled: false, tagName: tagName.toUpperCase(), textContent: '', innerHTML: '',
      classList: {
        contains: name => names.has(name),
        add: name => names.add(name),
        remove: name => names.delete(name),
        toggle(name, force) { const add = force === undefined ? !names.has(name) : !!force; if (add) names.add(name); else names.delete(name); return add; }
      },
      setAttribute(name, value) { this.attributes[name] = String(value); },
      getAttribute(name) { return this.attributes[name] || null; },
      appendChild(child) { child.parent = this; this.children.push(child); return child; },
      contains(child) { return child === this || this.children.some(item => item.contains(child)); },
      closest(selector) { return matches(this, selector) ? this : this.parent ? this.parent.closest(selector) : null; },
      querySelector(selector) { return nodes.find(item => this.contains(item) && item !== this && matches(item, selector)) || null; },
      getBoundingClientRect: () => ({ left: x, top: y, right: x + 100, bottom: y + 40, width: 100, height: 40 }),
      getClientRects() { return visible(this) ? [{}] : []; },
      addEventListener(name, fn) { this.listeners[name] = fn; },
      focus() { context.document.activeElement = this; }
    };
    Object.defineProperty(n, 'className', { get() { return [...names].join(' '); }, set(value) { names.clear(); value.split(' ').filter(Boolean).forEach(name => names.add(name)); } });
    if (parent) parent.children.push(n);
    nodes.push(n);
    return n;
  }
  function matches(n, selector) {
    return selector.split(',').some(part => {
      part = part.trim();
      if (part[0] === '#') return n.id === part.slice(1);
      if (part[0] !== '.') return false;
      return part.slice(1).split('.').every(name => n.classList.contains(name));
    });
  }
  function visible(n) {
    return !n.disabled && !n.classList.contains('is-hidden') && (!n.parent || visible(n.parent));
  }

  const root = node('follow-page');
  const heading = node('follow-heading', '', root);
  const tabs = node('follow-tabs', '', heading);
  const notificationsTab = node('follow-tab-notifications', 'follow-tab', tabs, 300, 60, 'button');
  notificationsTab.dataset.followView = 'notifications'; notificationsTab.dataset.focus = notificationsTab.id;
  const reservations = node('follow-tab-reservations', 'follow-tab', tabs, 450, 60, 'button');
  reservations.dataset.followView = 'reservations'; reservations.dataset.focus = reservations.id;
  const follow = node('follow-tab-follow', 'follow-tab is-active', tabs, 600, 60, 'button');
  follow.dataset.followView = 'follow'; follow.dataset.focus = follow.id;
  const actions = node('follow-actions', '', heading);
  const refresh = node('follow-refresh', 'follow-action', actions, 740, 60, 'button');
  const list = node('follow-list-view', '', root);
  const grid = node('follow-grid', '', list);
  const card = node('follow-card', 'follow-card', grid, 300, 200);
  const view = node('follow-notification-view', 'follow-notification-view is-hidden', root);
  const readAll = node('follow-notifications-read-all', 'follow-notification-action', view, 700, 110, 'button');
  readAll.dataset.focus = readAll.id;
  readAll.disabled = !loggedIn || unread < 1;
  const notificationList = node('follow-notification-list', '', view);
  const reservationsView = node('reservations-view', 'reservations-view is-hidden', root);
  const reservation = node('reservation-online', 'reservation-tab is-active', reservationsView, 300, 120, 'button');
  const sidebar = node('sidebar-follows', 'side-item', null, 0, 60, 'button');
  const sidebarBadge = node('follow-sidebar-badge', 'side-notification-dot is-hidden', sidebar, 45, 52, 'span');
  const plays = [];
  for (let i = 0; i < count; i++) {
    const row = node('row-' + i, 'follow-notification-row follow-notification-play', notificationList, 300, 200 + i * 190, 'button');
    row.dataset.focus = 'follow-notice-play-' + i;
    plays.push(row);
  }

  const context = vm.createContext({
    coreConnectionModalOpen: false, scanModalOpen: () => false, accountCountryModalOpen: false,
    supportModalOpen: false, confirmOpen: false, playbackCommandMenuOpen: false, rankFilterOpen: false,
    actorWorksOpen: false, playerOptionsOpen: false, detailModalOpen: false, discussionOpen: false,
    followView: 'follow', followPage: root, followActions: actions, followListView: list,
    followNotificationView: view, followNotificationList: notificationList, followNotificationItems: [],
    followNotificationUnread: unread, followGrid: grid, followPager: { loaded: true, reset() {} },
    reservationMode: 'online', accountData: loggedIn ? { logged_in: true } : { logged_in: false },
    notificationAccountKey: () => loggedIn ? 'test-account' : '',
    document: {
      activeElement: follow,
      body: {},
      contains: n => nodes.includes(n),
      getElementById: id => nodes.find(n => n.id === id) || null,
      querySelectorAll: selector => nodes.filter(n => matches(n, selector)),
      querySelector: selector => nodes.find(n => visible(n) && matches(n, selector)) || null,
      createElement: tag => node('generated-' + nodes.length, '', null, 300, 300, tag)
    },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) },
    firstVisible: selector => nodes.find(n => visible(n) && matches(n, selector)) || null,
    focusables: selector => nodes.filter(n => visible(n) && matches(n, selector)),
    zoneSelectors: {
      followTabs: '.follow-tab', followActions: '.follow-action',
      followNotifications: '.follow-notification-action',
      followNotificationItems: '.follow-notification-play',
      followItems: '.follow-card', reservationTabs: '.reservation-tab'
    },
    activeSidebar: () => sidebar,
    renderReservations() {}, queueTailCheck() {},
    notificationCheck() {}, renderMessage() {}, uiText: (key, fallback) => fallback,
    renderRecordEmpty(container, title, copy) {
      container.innerHTML = '';
      const empty = node('generated-empty-' + nodes.length, 'record-empty-state', container, 300, 300);
      const heading = node('generated-empty-heading-' + nodes.length, '', empty, 300, 300, 'strong');
      heading.textContent = title;
      if (copy) {
        const detail = node('generated-empty-copy-' + nodes.length, '', empty, 300, 300, 'p');
        detail.textContent = copy;
      }
      empty.textContent = title + (copy || '');
      container.firstChild = empty;
    },
    goFocus(n) { if (n && !n.disabled) context.document.activeElement = n; },
    listBoundary: () => null
  });
  vm.runInContext(slice('zoneOf', 'goFocus') + slice('moveWithinZone', 'accountKeypadOpen') +
    slice('renderNotificationBadge', 'updateFollowNotificationAccess') +
    slice('renderFollowNotifications', 'acceptNotificationData') + slice('followEntryView', 'submitSearch'), context);
  return { c: context, root, notificationsTab, follow, reservations, refresh, actions, list, grid, view, readAll, notificationList, reservationsView, reservation, card, plays, sidebar, sidebarBadge, node, visible };
}

test('follow page exposes three sibling tabs in visible and remote navigation order', () => {
  const tabOrder = Array.from(html.matchAll(/<button[^>]*\bid="(follow-tab-(?:notifications|follow|reservations))"/g), m => m[1]);
  assert.deepEqual(tabOrder, ['follow-tab-notifications', 'follow-tab-reservations', 'follow-tab-follow']);
  assert.match(html, /id="follow-tabs"[^>]*aria-label="更新提醒、预约与追更"/);
  assert.match(html, /class="follow-tab is-active"[^>]*id="follow-tab-reservations"[^>]*aria-selected="true"/);
  assert.match(html, /class="reservations-view"[^>]*id="reservations-view"[^>]*aria-hidden="false"/);
  assert.match(html, /class="is-hidden"[^>]*id="follow-list-view"[^>]*aria-hidden="true"/);
  for (const [locale, label] of [['zh-CN', '更新提醒、预约与追更'], ['zh-TW', '更新提醒、預約與追更'], ['ja-JP', '更新通知、予約、フォロー']]) {
    const localeSource = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/locales/' + locale + '.js'), 'utf8');
    assert.ok(localeSource.includes(label), locale);
  }
  for (const [id, panel] of [['follow-tab-notifications', 'follow-notification-view'], ['follow-tab-follow', 'follow-list-view'], ['follow-tab-reservations', 'reservations-view']]) {
    const tag = html.match(new RegExp('<button[^>]*\\bid="' + id + '"[^>]*>'))?.[0];
    assert.ok(tag, `${id} has a stable DOM id`);
    assert.match(tag, new RegExp('aria-controls="' + panel + '"'));
    assert.match(html, new RegExp('aria-labelledby="' + id + '"'));
  }
  assert.doesNotMatch(html, /follow-notifications-(?:open|back)/);
  assert.match(html, /id="sidebar-follows"[^>]*>[\s\S]*?id="follow-sidebar-badge"/);
  assert.match(html, /id="sidebar-follows"[^>]*aria-label="追更"(?![^>]*data-i18n-aria-label)/);
  assert.match(appCss, /\.side-notification-dot\s*\{[^}]*margin-left:\s*auto/);
  assert.match(appCss, /\.app-shell\.sidebar-icons \.side-item > \.side-notification-dot\s*\{[^}]*position:\s*absolute/);
  assert.match(compatCss, /\.legacy-flex-gap \.side-item > \.side-notification-dot\s*\{[^}]*margin-left:\s*auto/);
  assert.match(source, /var label = item\.querySelector\('\[data-i18n\]'\);/);
});

test('the sidebar dot mirrors unread reminders, clears only when unread reaches zero, and stays hidden when logged out', () => {
  const f = fixture(3, { unread: 1 });
  f.c.renderNotificationBadge();
  assert.equal(f.sidebarBadge.classList.contains('is-hidden'), false);
  assert.equal(f.sidebar.attributes['aria-label'], '追更，有未读更新提醒');

  vm.runInContext(slice('acceptNotificationData', 'notificationCheck'), f.c);
  f.c.acceptNotificationData({ items: [], unread_count: 0 }, false);
  assert.equal(f.sidebarBadge.classList.contains('is-hidden'), true);
  assert.equal(f.sidebar.attributes['aria-label'], '追更');

  const loggedOut = fixture(0, { loggedIn: false, unread: 2 });
  loggedOut.c.renderNotificationBadge();
  assert.equal(loggedOut.sidebarBadge.classList.contains('is-hidden'), true);
});

test('all three follow tabs switch sibling panels and keep the selected tab synchronized', () => {
  const f = fixture();
  assert.equal(f.c.zoneOf(f.refresh), 'followActions');
  assert.equal(f.c.zoneOf(f.readAll), 'followNotifications');
  assert.equal(f.c.moveFrom(f.notificationsTab, 'right'), f.reservations);
  assert.equal(f.c.moveFrom(f.reservations, 'right'), f.follow);
  assert.equal(f.c.moveFrom(f.follow, 'left'), f.reservations);
  assert.equal(f.c.moveFrom(f.reservations, 'left'), f.notificationsTab);

  f.c.switchFollowView('notifications');
  assert.equal(f.c.followView, 'notifications');
  assert.equal(f.notificationsTab.classList.contains('is-active'), true);
  assert.equal(f.follow.classList.contains('is-active'), false);
  assert.equal(f.list.classList.contains('is-hidden'), true);
  assert.equal(f.view.classList.contains('is-hidden'), false);
  assert.equal(f.view.attributes['aria-hidden'], 'false');
  assert.equal(f.c.document.activeElement, f.plays[0]);
  assert.equal(f.c.moveFrom(f.readAll, 'up'), f.notificationsTab);
  assert.equal(f.c.moveFrom(f.readAll, 'down'), f.plays[0]);

  f.c.switchFollowView('reservations');
  assert.equal(f.reservations.classList.contains('is-active'), true);
  assert.equal(f.reservationsView.classList.contains('is-hidden'), false);
  assert.equal(f.view.classList.contains('is-hidden'), true);
  assert.equal(f.c.document.activeElement, f.reservation);

  f.c.switchFollowView('follow');
  assert.equal(f.follow.classList.contains('is-active'), true);
  assert.equal(f.list.classList.contains('is-hidden'), false);
  assert.equal(f.reservationsView.classList.contains('is-hidden'), true);
});

test('each notification row is one focus target; arrows move vertically and return to header/sidebar', () => {
  const f = fixture();
  f.c.switchFollowView('notifications');
  assert.equal(f.c.moveFrom(f.plays[0], 'right'), null, 'no second action or empty right column');
  assert.equal(f.c.moveFrom(f.plays[0], 'left'), f.sidebar);
  assert.equal(f.c.moveFrom(f.plays[0], 'up'), f.readAll);
  assert.equal(f.c.focusables(f.c.zoneSelectors.followNotificationItems).length, f.plays.length);
  for (let i = 0; i < f.plays.length; i++) {
    if (i) assert.equal(f.c.moveFrom(f.plays[i], 'up'), f.plays[i - 1]);
    assert.equal(f.c.moveFrom(f.plays[i], 'down'), f.plays[i + 1] || f.plays[i]);
    assert.equal(f.c.moveFrom(f.plays[i], 'right'), null);
    assert.equal(f.c.moveFrom(f.plays[i], 'left'), f.sidebar);
  }
  f.readAll.disabled = true;
  assert.equal(f.c.moveFrom(f.plays[0], 'up'), f.notificationsTab);

  const empty = fixture(0, { loggedIn: true, unread: 0 });
  empty.c.switchFollowView('notifications');
  assert.equal(empty.readAll.disabled, true);
  assert.equal(empty.c.document.activeElement, empty.notificationsTab);
  assert.equal(empty.c.moveFrom(empty.plays[0] || empty.notificationsTab, 'down'), empty.notificationsTab);
  assert.equal(empty.notificationList.children[0].textContent, '暂无更新提醒');
});

test('logged-out reminders show a login hint without hiding any of the three tabs', () => {
  const f = fixture(0, { loggedIn: false, unread: 0 });
  f.c.switchFollowView('notifications');
  assert.equal(f.readAll.disabled, true);
  assert.equal(f.notificationsTab.classList.contains('is-hidden'), false);
  assert.equal(f.follow.classList.contains('is-hidden'), false);
  assert.equal(f.reservations.classList.contains('is-hidden'), false);
  assert.equal(f.notificationList.children[0].textContent, '登录红果账号后查看更新提醒。');
  assert.equal(f.c.document.activeElement, f.notificationsTab);
});

test('focusing a notification keeps the complete row outline inside the scroll viewport', () => {
  const f = fixture();
  const row = f.plays[0];
  const list = { scrollTop: 100, getBoundingClientRect: () => ({ top: 200, bottom: 600 }) };
  f.c.followNotificationList = list;
  f.c.keepNotificationActionVisible(f.plays[0]);
  row.getBoundingClientRect = () => ({ top: 200, bottom: 376 });
  f.plays[0].listeners.focus(); assert.equal(list.scrollTop, 96);
  row.getBoundingClientRect = () => ({ top: 424, bottom: 600 });
  f.plays[0].listeners.focus(); assert.equal(list.scrollTop, 100);
  row.getBoundingClientRect = () => ({ top: 204, bottom: 596 });
  f.plays[0].listeners.focus(); assert.equal(list.scrollTop, 100);
});

test('first and last fitting reminders reach both real scroll boundaries including padding', () => {
  const f = fixture();
  const [first, middle, last] = f.plays;
  const list = { firstElementChild: first, lastElementChild: last, clientHeight: 300, scrollHeight: 750, scrollTop: 120, getBoundingClientRect: () => ({ top: 100, bottom: 400 }) };
  f.c.followNotificationList = list;
  for (const row of f.plays) f.c.keepNotificationActionVisible(row);
  first.listeners.focus();
  assert.equal(list.scrollTop, 0);
  last.listeners.focus();
  assert.equal(list.scrollTop, 450);
  list.scrollTop = 210;
  middle.getBoundingClientRect = () => ({ top: 200, bottom: 304 });
  middle.listeners.focus();
  assert.equal(list.scrollTop, 210);
});

test('repeated account polls preserve the focused reminder row and its scroll position', async () => {
  {
    const f = fixture();
    const account = { logged_in: true, profile: { uid: 'test-account' }, sync: { last_sync: 1 } };
    f.c.followView = 'notifications';
    f.view.classList.remove('is-hidden');
    f.c.accountData = account;
    f.c.accountStatusInitialized = true;
    f.c.accountEpoch = 1;
    f.c.accountRequestGeneration = 0;
    f.c.accountPollBusy = false;
    f.c.accountBusy = false;
    f.c.libraryData = { owner_id: 'test-account' };
    f.c.smsVerification = null;
    f.c.pageMode = () => 'follows';
    f.c.renderAccount = () => {};
    let polls = 0;
    f.c.fetch = async () => {
      polls++;
      return { json: async () => ({ ok: true, data: account }) };
    };
    vm.runInContext(slice('updateFollowNotificationAccess', 'notificationCanPopup') +
      slice('acceptAccountStatus', 'renderAccount') + slice('pollAccount', 'accountRequest'), f.c);

    const target = f.plays[1];
    f.c.goFocus(target);
    f.notificationList.scrollTop = 140;
    const rows = f.notificationList.children.slice();
    let redraws = 0;
    Object.defineProperty(f.notificationList, 'innerHTML', {
      get() { return ''; },
      set() {
        redraws++;
        if (this.contains(f.c.document.activeElement)) f.c.document.activeElement = f.c.document.body;
        this.children = [];
        this.scrollTop = 0;
      }
    });

    for (let i = 0; i < 20; i++) await f.c.pollAccount();
    assert.equal(polls, 20);
    assert.equal(f.c.document.activeElement, target, 'keeps the same focused row node');
    assert.equal(redraws, 0, 'unchanged account status does not rebuild reminder cards');
    assert.deepEqual(f.notificationList.children, rows);
    assert.equal(f.notificationList.scrollTop, 140);
    assert.equal(f.readAll.disabled, false);

    f.c.followNotificationUnread = 0;
    await f.c.pollAccount();
    assert.equal(f.readAll.disabled, true, 'access and unread controls still update');
    assert.equal(f.sidebarBadge.classList.contains('is-hidden'), true);
    assert.equal(f.c.document.activeElement, target);
    assert.equal(redraws, 0);
  }
});

test('a reminder response from the previous account is discarded after an account switch', async () => {
  let account = 'account-a';
  let resolveRequest;
  let accepted = 0;
  const context = vm.createContext({
    notificationGeneration: 0, notificationCheckBusy: false, notificationLastCheck: 0,
    notificationKnownKey: '', notificationPopupQueue: [], followView: 'notifications',
    applicationHidden: () => false, applicationInBackground: false,
    notificationAccountKey: () => account,
    fetchData: () => new Promise(resolve => { resolveRequest = resolve; }),
    acceptNotificationData() { accepted++; }, flushNotificationPopup() {}, showNotice() {}
  });
  vm.runInContext(slice('notificationCheck', 'isPlaybackPage'), context);
  const pending = context.notificationCheck(true);
  account = 'account-b';
  context.notificationGeneration++;
  resolveRequest({ items: [{ id: 'old-account-item' }] });
  assert.equal(await pending, false);
  assert.equal(accepted, 0);
  assert.equal(context.notificationCheckBusy, false);
});

test('rendered reminder is a full-width button with timestamp and direct mark-read/play action', () => {
  const f = fixture(0, { unread: 1 });
  const calls = [];
  f.c.followNotificationItems = [{ id: 'notice-42', series_id: 'series-42', title: '测试短剧', created_at: 1, message: '《测试短剧》更新到第80集',
    drama: { series_id: 'series-42', title: '测试短剧', episode_count: 80, intro: '不应出现的简介', heat: '不应出现的热度' } }];
  f.c.setContentLabel = (node, text) => node.setAttribute('aria-label', text);
  f.c.setContentText = (node, text) => { node.textContent = text; };
  f.c.setCover = () => {};
  f.c.dramaMeta = () => '全80集';
  f.c.formatNotificationTime = () => '12/25 09:00';
  f.c.markNotificationRead = id => calls.push(['read', id]);
  f.c.startPlayer = (item, row) => calls.push(['play', item.series_id, row]);
  f.c.openDetail = () => assert.fail('reminder should not open details');
  f.c.renderFollowNotifications();
  const row = f.notificationList.children[0];
  assert.equal(row.tagName, 'BUTTON');
  assert.equal(row.classList.contains('follow-notification-row'), true);
  assert.equal(row.classList.contains('follow-notification-play'), true);
  assert.equal(row.classList.contains('is-unread'), true);
  assert.equal(row.attributes['aria-label'], '播放：测试短剧 · 更新到第80集');
  assert.equal(row.dataset.focus, 'follow-notice-play-notice-42');
  assert.equal(row.children.length, 1, 'one content block, no extra button');
  const copy = row.children[0].children[1];
  assert.deepEqual(copy.children.map(child => [child.className, child.textContent]), [
    ['follow-notification-title', '测试短剧'],
    ['follow-notification-message', '更新到第80集']
  ]);
  assert.equal(row.children[0].children[2].tagName, 'TIME');
  assert.equal(row.children[0].children[2].textContent, '12/25 09:00');
  row.listeners.click();
  assert.deepEqual(calls, [['read', 'notice-42'], ['play', 'series-42', row]]);
  assert.doesNotMatch(source, /follow-notification-detail|follow-notice-detail-/);
  assert.doesNotMatch(appCss + compatCss, /follow-notification-detail/);
  const rowCss = appCss.match(/\.follow-notification-row \{([^}]+)\}/)[1];
  assert.match(rowCss, /display: block;/);
  assert.match(rowCss, /width: 100%;/);
  assert.match(rowCss, /min-height: 104px;/);
  assert.match(appCss, /\.follow-notification-image \{[^}]*width: 60px; height: 90px;/);
  assert.match(appCss, /\.follow-notification-message \{[^}]*font-size: 17px;/);
  assert.doesNotMatch(rowCss, /grid-template-columns/);
  assert.match(appCss, /\.follow-notification-time \{[^}]*text-align: right/);
  assert.match(appCss, /\.follow-notification-play\.is-focused,[^}]*box-shadow: 0 0 0 3px #fff/);
});

test('mark read posts the notification ID, accepts data without moving playback focus, rejects stale account response', async () => {
  let account = 'account-a', state = [];
  let resolveRequest;
  const context = vm.createContext({
    notificationGeneration: 0, notificationAccountKey: () => account,
    fetchData: (url, options) => {
      state.push(['request', url, options.method, JSON.parse(options.body)]);
      return new Promise(resolve => { resolveRequest = resolve; });
    },
    acceptNotificationData: data => state.push(['read-data', data]),
    goFocus: () => assert.fail('mark-read response must not force focus back from playback'),
    showNotice: () => assert.fail('request succeeded')
  });
  vm.runInContext(slice('markNotificationRead', 'isPlaybackPage'), context);
  const pending = context.markNotificationRead('notice-42');
  assert.deepEqual(state[0], ['request', '/api/v1/notifications', 'POST', { id: 'notice-42' }]);
  const data = { items: [{ id: 'notice-42', read: true }], unread_count: 0 };
  resolveRequest(data);
  await pending;
  assert.deepEqual(state[1], ['read-data', data]);
  const stale = context.markNotificationRead('notice-43');
  account = 'account-b'; context.notificationGeneration++;
  resolveRequest({ items: [{ id: 'notice-43', read: true }] });
  await stale;
  assert.equal(state.filter(item => item[0] === 'read-data').length, 1);
});

test('returning from player locates the same reminder after mark-read and activation rebuilds rows', () => {
  const original = { classList: { contains: c => c === 'follow-notification-play' }, dataset: { focus: 'follow-notice-play-42' } };
  const first = { dataset: { focus: 'follow-notice-play-01' } };
  const same = { dataset: { focus: 'follow-notice-play-42' } };
  const sidebar = {};
  let focus = null, mode = 'player', visibleRows = [];
  const context = vm.createContext({
    playerReturnPage: 'follows', playerReturnFocus: original, followView: 'notifications',
    document: { querySelector: () => sidebar, contains: () => false },
    activatePage(item, restoring) { assert.equal(item, sidebar); assert.equal(restoring, true); mode = 'follows'; visibleRows = [first, same]; },
    pageMode: () => mode, focusables: selector => { assert.equal(selector, '.follow-notification-play'); return visibleRows; },
    firstNotificationFocus: () => first, firstContentFocus: () => assert.fail('must return to reminder, not the tab'),
    goFocus(target) { focus = target; }
  });
  vm.runInContext(slice('leavePlayer', 'handlePlayerContextClick'), context);
  context.leavePlayer();
  assert.equal(focus, same);
  assert.equal(context.playerReturnFocus, null);
  context.playerReturnPage = 'follows'; context.playerReturnFocus = original;
  context.activatePage = () => { visibleRows = [first]; };
  context.leavePlayer();
  assert.equal(focus, first, 'missing reminder falls back to the first visible row');
});

test('fresh follow entry prioritizes known unread reminders, otherwise reservations, while player return keeps the original tab', () => {
  const f = fixture(3,{loggedIn:true,unread:0});
  assert.match(source, /switchFollowView\(followEntryView\(restoring\), false, restoring\)/);
  assert.equal(f.c.followEntryView(false), 'reservations');
  f.c.followNotificationUnread = 3;
  assert.equal(f.c.followEntryView(false), 'notifications');
  for (const tab of ['notifications','reservations','follow']) {
    f.c.followView = tab;
    assert.equal(f.c.followEntryView(true), tab);
  }
  f.c.followNotificationUnread = 0;
  assert.equal(f.c.followEntryView(false), 'reservations');
  const guest = fixture(3,{loggedIn:false,unread:4});
  assert.equal(guest.c.followEntryView(false), 'reservations', 'do not route on another account’s unread count');
});
