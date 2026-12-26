const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
require('./helpers/app-text.cjs');

const source = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'), 'utf8');
test('reservation separates an accepted write from cloud list confirmation', () => {
  assert.equal(source.includes('hongguo-tv-reservation-mode'), false);
  assert.match(source, /function writeReservation\(item, reserved, signal\)/);
  assert.match(source, /if \(!result\.accepted\)/);
  assert.match(source, /function reservationPendingMessage\(result\)/);
  assert.equal((source.match(/if \(!result\.confirmed\)/g) || []).length, 3);
  assert.match(source, /uiText\('ui\.reservationPending'/);
  assert.match(source, /showNotice\(uiText\('content\.reserved'/);
  assert.match(source, /uiText\('content\.nextSeasonReserved'/);
  assert.match(source, /seriesMessage\(reserved \? uiText\('ui\.reservationSuccess'/);
});

test('an accepted but unconfirmed reservation remains pending and does not resend', async () => {
  const controller=require('../core/cmd/hongguotv/ui/reservation-confirmation');
  const calls=[];
  const context=vm.createContext({Promise,URLSearchParams,reservationConfirmation:null,
    window:{HongguoReservationConfirmation:controller},document:{querySelectorAll:()=>[]},
    fetchData:async url=>{calls.push(url);return url==='/api/v1/reservation'?{accepted:true,confirmed:false}:{items:[],has_more:false,offline_total_count:0,online_total_count:0};},
    uiText:(_,fallback)=>fallback
  });
  const start=source.indexOf('  function writeReservation('),end=source.indexOf('  function applyReservationOverride(',start);
  vm.runInContext(source.slice(start,end),context);
  const result=await context.writeReservation({reservation_id:'season-2'},true);
  assert.equal(result.accepted,true);assert.equal(result.confirmed,false);
  assert.equal((await context.writeReservation({reservation_id:'season-2'},true)).confirmed,false);
  assert.equal(calls.filter(x=>x==='/api/v1/reservation').length,1);
  assert.equal(calls.length,3,'one bounded check of upcoming and online, no repeat write or polling');
  assert.match(context.reservationPendingMessage(),/待云端确认/);
});

test('reservation confirmation bridges eventual consistency without becoming permanent', () => {
  const context = vm.createContext({setActionButton: (button, text) => { if (button) button.textContent = text; },
    Date,
    Object,
    Array,
    reservationOverrides: Object.create(null),
    reservationOverrideTTL: 300000,
    reservationCounts: { online: null, upcoming: 8 },
    document: { querySelectorAll() { return []; } }
  });
  const start = source.indexOf('  function rememberReservationOverride(');
  const end = source.indexOf('  function genderParam(', start);
  require('./helpers/app-text.cjs').installContentText(context);
  vm.runInContext(source.slice(start, end), context);
  const item = { reservation_id: 'season-2', series_id: 'series-2', title: '待上线剧', upcoming: true };
  context.rememberReservationOverride(item, true);
  assert.equal(context.applyReservationOverride({ reservation_id: 'season-2', reserved: false }).reserved, true);
  assert.deepEqual(context.prepareReservationItems([], false, null)[0].title, '待上线剧');
  context.updateReservationCounts({ offline_total_count: 7 });
  assert.equal(context.reservationCounts.upcoming, 8);
  context.reservationCounts.upcoming = null;
  context.reservationOverrides['season-2'].seen = false;
  context.updateReservationCounts({ offline_total_count: 7 });
  assert.equal(context.reservationCounts.upcoming, 8);
  context.reservationOverrides['season-2'].expires = Date.now() - 1;
  assert.equal(context.prepareReservationItems([], false, null).length, 0);
});

function reservationConfirmationFixture({ fail = false } = {}) {
  const calls = [];
  let remembered = 0;
  const nodes = {};
  function node(id) {
    return nodes[id] || (nodes[id] = {
      id,
      textContent: '',
      disabled: false,
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute() {}
    });
  }
  const playback = { item: { series_id: 'series-1' } };
  const item = { reservation_id: 'season-2', season_index: 2, label: '第2季', title: '测试剧' };
  const context = vm.createContext({setActionButton: (button, text) => { if (button) button.textContent = text; },
    Promise,
    document: { activeElement: node('confirm-cancel'), getElementById: node },
    confirmOpen: false,
    confirmationGeneration: 0,
    confirmReturnFocus: null,
    confirmOperation: null,
    accountEpoch: 7,
    activePlayback: playback,
    accountData: { logged_in: true },
    reservationPager: { loaded: true },
    calendarPager: { loaded: true },
    reservationCounts: { upcoming: 0 },
    canContinuePlayback: () => true,
    isPlaybackPage: () => true,
    updateReservationCounts() {},
    updateSeasonReservation() {},
    updateSeriesRows() {},
    rememberReservationOverride() { remembered++; },
    applyReservationOverride(item) { return item; },
    showNotice(message) { calls.push(['notice', message]); },
    reservationPendingMessage: () => '预约请求已提交，尚未确认',
    reservationPendingFor: () => false,
    goFocus() {},
    writeReservation: async (target, reserved) => {
      calls.push(['request', '/api/v1/reservation', { item_id: target.reservation_id, reserved }]);
      if (fail) throw new Error('测试预约失败');
      return { accepted: true, confirmed: false };
    }
  });
  const start = source.indexOf('  function offerNextSeasonReservation(');
  const end = source.indexOf('  function refreshDetailAfterSeason(', start);
  require('./helpers/app-text.cjs').installContentText(context);
  vm.runInContext(source.slice(start, end), context);
  context.offerNextSeasonReservation(playback, item, 7);
  return { context, calls, item, playback, copy: node('confirm-copy'), remembered: () => remembered };
}

test('an accepted next-season request stays pending until the cloud list shows it', async () => {
  const f = reservationConfirmationFixture();
  assert.equal(await f.context.confirmOperation(), true);
  assert.deepEqual(f.calls[0], ['request', '/api/v1/reservation', { item_id: 'season-2', reserved: true }]);
  assert.equal(f.item.reserved, undefined);
  assert.equal(f.remembered(), 0);
  assert.deepEqual(f.calls.slice(1), [['notice', '预约请求已提交，尚未确认']]);
});

test('an already reserved next season reports the state without opening a second prompt', () => {
  const f = reservationConfirmationFixture();
  f.context.confirmOpen = false;
  f.context.confirmOperation = null;
  f.item.reserved = true;
  f.context.offerNextSeasonReservation(f.playback, f.item, 7);
  assert.deepEqual(f.calls, [['notice', '您已预约第2季，敬请期待']]);
  assert.equal(f.context.confirmOperation, null);
});

test('a failed reservation keeps the season unreserved and leaves a retryable error', async () => {
  const f = reservationConfirmationFixture({ fail: true });
  assert.equal(await f.context.confirmOperation(), false);
  assert.equal(f.item.reserved, undefined);
  assert.match(f.copy.textContent, /预约未确认成功：测试预约失败/);
  assert.equal(f.calls.length, 1);
});

test('a stale playback context cannot close the reservation prompt as a false success', async () => {
  const f = reservationConfirmationFixture();
  f.context.activePlayback = null;
  assert.equal(await f.context.confirmOperation(), false);
  assert.match(f.copy.textContent, /播放状态已变化/);
  assert.equal(f.calls.length, 0);
});

function publicationRowsFixture() {
  function node(tag) {
    const n = {tagName: tag.toUpperCase(), children: [], dataset: {}, className: '', textContent: '', handlers: {},
      appendChild(c) { this.children.push(c); return c; },
      addEventListener(event, fn) { this.handlers[event] = fn; },
      querySelector(selector) { return selector === 'button' ? this.children.find(c => c.tagName === 'BUTTON') || null : null; },
      setAttribute(name, value) { this[name] = value; },
      set innerHTML(value) { if (value === '') this.children.length = 0; },
      classList: {add(c) { n.className += ' ' + c; }}
    };
    return n;
  }
  const calendarList = node('div'), newReservationList = node('div'), plays=[], writes=[], focusing=[];
  const c = vm.createContext({calendarList, newReservationList, reservationRankPager:{items:[]}, reservationMode:'upcoming',
    document:{createElement:node,getElementById:()=>node('div')},
    reservationRankStates:{}, reservationRankStateComplete:false, applyReservationOverride:item=>({...item}), prepareReservationItems:items=>items, syncReservationRankStates(){},
    setCover(){}, setContentText:(node,text)=>{node.textContent=text;}, setContentLabel:(node,label)=>{node.label=label;},
    setActionButton:(node,text)=>{node.textContent=text;}, setReservationActionButton:(node,item)=>{node.textContent=item.reserved?'取消预约':'预约';}, dramaMeta:()=>'', uiText:(_,fallback)=>fallback,
    startPlayer:(item,row)=>plays.push([item,row]), changeReservation:(item,button)=>writes.push([item,button]), goFocus:node=>focusing.push(node),
    showNotice(){}, renderMessage(){}, Date, isNaN });
  for(const [a,b] of [['renderPublications','syncReservationRankStates'],['applyRankReservationState','syncReservationRankStates'],['createReservationRankRow','clearSearchReservations']]) {
    vm.runInContext(source.slice(source.indexOf('  function '+a+'('),source.indexOf('  function '+b+'(')),c);
  }
  return {c,calendarList,newReservationList,plays,writes,focusing};
}
test('calendar released title has one whole-row playback action, upcoming retains a separate reservation action', () => {
  const f=publicationRowsFixture();
  const online={series_id:'1',reservation_id:'online1',title:'已上线',upcoming:false};
  const upcoming={series_id:'2',reservation_id:'upcoming2',title:'待上线',upcoming:true};
  f.c.renderPublications([online,upcoming],false,false);
  const [a,b]=f.calendarList.children;
  assert.equal(a.querySelector('button'),null);
  assert.equal(a.role,'button');assert.match(a.label,/播放/);
  a.handlers.click({target:{closest:()=>null}});
  assert.equal(f.plays.length,1);assert.equal(f.plays[0][0],online);
  const button=b.querySelector('button');assert.equal(button.textContent,'预约');
  b.handlers.click({target:{closest:()=>null}});assert.equal(f.focusing[0],button);assert.equal(f.writes.length,0);
  button.handlers.click({stopPropagation(){}});assert.equal(f.writes.length,1);
});
test('reservation rank fallback is sequential across batches and override clones while retaining provided rank', () => {
  const f=publicationRowsFixture();
  const first=[{series_id:'1',title:'剧1'},{series_id:'2',title:'剧2'},{series_id:'3',title:'剧3'}];
  const second=[{series_id:'4',title:'剧4'},{series_id:'5',title:'剧5',rank:15},{series_id:'6',title:'剧6',rank:0}];
  f.c.reservationRankPager.items=first;f.c.renderReservationRank(first,false);
  f.c.reservationRankPager.items=[...first,...second];f.c.renderReservationRank(second,true);
  assert.deepEqual(f.newReservationList.children.map(row=>row.children[0].textContent),['1','2','3','4','15','6']);
});

test('compact new-drama lists share poster and row dimensions, single-line intro and old-WebView gap fallback', () => {
  const css = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.css'), 'utf8');
  const compat = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/compat.css'), 'utf8');
  assert.match(css, /#calendar-list, #new-reservation-list \{ gap: 10px; \}/);
  assert.match(css, /\.publication-row\.calendar-row, \.publication-row\.new-reservation-row \{ min-height: 116px;[^}]*scroll-margin:/);
  assert.match(css, /\.publication-row\.calendar-row > img, \.publication-row\.new-reservation-row > img \{[^}]*width: 64px; height: 96px;/);
  assert.match(css, /\.publication-row\.calendar-row \.publication-copy > p, \.publication-row\.new-reservation-row \.publication-copy > p \{[^}]*white-space: nowrap; text-overflow: ellipsis;/);
  assert.match(compat, /\.legacy-flex-gap #calendar-list > \* \+ \*, \.legacy-flex-gap #new-reservation-list > \* \+ \* \{ margin-top: 10px; \}/);
});

test('upcoming chart and search rows directly reserve, never launch playback', () => {
  const f=publicationRowsFixture();
  const item={series_id:'12345',reservation_id:'12345',title:'待上线剧',upcoming:true,vid:'trailer'};
  f.c.reservationRankPager.items=[item];f.c.renderReservationRank([item],false);
  const rank=f.newReservationList.children[0], search=f.c.createReservationRankRow(item,'search-reservation-',0,false);
  for(const row of [rank,search]) {
    assert.equal(row.querySelector('button').textContent,'预约');
    row.handlers.click({target:{closest:()=>null}});
    assert.equal(f.writes[f.writes.length-1][0].reservation_id,item.reservation_id);
  }
  assert.equal(f.writes.length,2);assert.equal(f.plays.length,0);assert.equal(f.focusing.length,0);
  const unavailable=f.c.createReservationRankRow({title:'未开放',series_id:'6789'},'search-reservation-',0,false);
  assert.equal(unavailable.querySelector('button'),null);
  unavailable.handlers.click({target:{closest:()=>null}});
  assert.equal(f.writes.length,2);assert.equal(f.plays.length,0);
});
