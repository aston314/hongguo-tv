const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'), 'utf8');
const fn = name => source.match(new RegExp('  function ' + name + '\\([^]*?\\n  \\}'))[0];

function fixture(platform = 'windows') {
  const classes = new Set(['is-controls-hidden']), timers = new Map(), events = [];
  let sequence = 0;
  function node(name) {
    const names = new Set();
    return {classList: {add: value => names.add(value), remove: value => names.delete(value), contains: value => names.has(value)},
      get offsetHeight() { events.push('layout:' + name); return 90; }};
  }
  const normal = node('normal'), compact = node('mini');
  const state = {page: true, hidden: false, available: true, mini: false, pending: false};
  const video = Object.freeze({src: 'current.mp4', currentTime: 38.5, paused: true, muted: true, volume: .6, playbackRate: 1.5});
  const c = vm.createContext({
    desktopShell: !['android', 'webos'].includes(platform), desktopControlsRefresh: null,
    window: {HongguoDesktop: {platform}, HongguoDesktopMini: {isActive: () => state.mini, isPending: () => state.pending,
      refreshControls() { events.push('reveal:mini'); }}},
    document: {querySelector: selector => selector === '.bottom-controls' ? normal : compact, getElementById: () => video},
    activePlayback: {generation: 1, owner: 2}, feedGeneration: 1, accountEpoch: 2, nativeFullscreen: false,
    applicationInBackground: false, applicationHidden: () => state.hidden,
    isPlaybackPage: () => state.page, miniPlayerState: () => ({available: state.available}),
    controlsManuallyHidden: true, controlsTimer: null,
    revealControls() { c.controlsManuallyHidden = false; classes.delete('is-controls-hidden'); events.push('reveal:normal'); },
    setTimeout(callback, delay) { const id = ++sequence; timers.set(id, {callback, delay}); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  vm.runInContext(fn('refreshDesktopPlaybackControls'), c);
  function fire(delay) {
    const pending = [...timers].find(([, task]) => task.delay === delay);
    assert.ok(pending, 'missing timer ' + delay);
    timers.delete(pending[0]); pending[1].callback();
  }
  return {c, state, normal, compact, classes, video, timers, events, fire};
}

test('confirmed Windows transitions refresh only controls twice and release the temporary layer', () => {
  for (const mini of [false, true]) {
    const f = fixture(); f.state.mini = mini;
    const before = {...f.video};
    f.c.refreshDesktopPlaybackControls();
    assert.equal(f.events.length, 0, 'native confirmation schedules the bounded layout work');
    f.fire(0); f.fire(120);
    assert.deepEqual(f.events, mini ? ['reveal:mini', 'layout:mini', 'reveal:mini', 'layout:mini'] :
      ['reveal:normal', 'layout:normal', 'reveal:normal', 'layout:normal']);
    const target = mini ? f.compact : f.normal;
    assert.equal(target.classList.contains('is-desktop-controls-refreshing'), true);
    f.fire(320);
    assert.equal(target.classList.contains('is-desktop-controls-refreshing'), false);
    assert.equal(f.c.desktopControlsRefresh, null);
    assert.equal(f.timers.size, 0);
    assert.deepEqual(f.video, before, 'paused position, source, speed, mute and volume stay untouched');
    if (!mini) assert.equal(f.classes.has('is-controls-hidden'), false);
  }
});

test('macOS Linux TV and browser previews do not schedule the Windows workaround', () => {
  for (const platform of ['darwin', 'linux', 'android', 'webos', 'preview']) {
    const f = fixture(platform); f.c.refreshDesktopPlaybackControls();
    assert.equal(f.timers.size, 0, platform); assert.deepEqual(f.events, [], platform);
  }
});

test('late Windows refreshes cannot affect a different episode account page window mode or background', () => {
  for (const guard of ['playback', 'generation', 'owner', 'page', 'background', 'hidden', 'modal', 'mini-pending', 'mini', 'fullscreen']) {
    const f = fixture(); f.c.refreshDesktopPlaybackControls(); f.fire(0);
    f.events.length = 0;
    if (guard === 'playback') f.c.activePlayback = {...f.c.activePlayback};
    if (guard === 'generation') f.c.feedGeneration++;
    if (guard === 'owner') f.c.accountEpoch++;
    if (guard === 'page') f.state.page = false;
    if (guard === 'background') f.c.applicationInBackground = true;
    if (guard === 'hidden') f.state.hidden = true;
    if (guard === 'modal') f.state.available = false;
    if (guard === 'mini-pending') f.state.pending = true;
    if (guard === 'mini') f.state.mini = true;
    if (guard === 'fullscreen') f.c.nativeFullscreen = true;
    f.fire(120);
    assert.deepEqual(f.events, [], guard);
    assert.equal(f.normal.classList.contains('is-desktop-controls-refreshing'), false, guard);
    assert.equal(f.timers.size, 0, guard);
  }
});

test('rapid mode changes retire old jobs and stale cleanup cannot remove the current layer', () => {
  const f = fixture(); f.c.refreshDesktopPlaybackControls(); f.fire(0);
  const old = f.c.desktopControlsRefresh, oldRetry = [...f.timers.values()].find(task => task.delay === 120).callback;
  f.state.mini = true; f.c.refreshDesktopPlaybackControls();
  assert.equal(f.normal.classList.contains('is-desktop-controls-refreshing'), false);
  assert.equal(f.timers.size, 3); f.fire(0);
  old.cancel(); oldRetry();
  assert.equal(f.compact.classList.contains('is-desktop-controls-refreshing'), true);
  assert.equal(f.timers.size, 2);
  f.fire(120); f.fire(320); assert.equal(f.timers.size, 0);
});

test('explicitly hiding controls cancels a scheduled transition reveal', () => {
  const f = fixture();
  Object.assign(f.c, {shell: {classList: {contains: name => f.classes.has(name), add: name => f.classes.add(name)}},
    playbackCommandMenuOpen: false, detailModalOpen: false, actorWorksOpen: false, confirmOpen: false,
    playerOptionsOpen: false, discussionOpen: false, zoneOf: () => 'feed', goFocus() {}, enterRecommendationCinemaOnClear() {}});
  vm.runInContext(fn('hideControls'), f.c);
  f.c.refreshDesktopPlaybackControls(); f.fire(0);
  f.c.hideControls();
  assert.equal(f.classes.has('is-controls-hidden'), true);
  assert.equal(f.timers.size, 0);
  assert.equal(f.normal.classList.contains('is-desktop-controls-refreshing'), false);
});
