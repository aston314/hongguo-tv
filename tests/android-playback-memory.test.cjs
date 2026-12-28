const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const app = fs.readFileSync('core/cmd/hongguotv/ui/app.js', 'utf8');
const main = 'android/app/src/main/java/rocks/aston/hongguotv/';
const native = fs.readFileSync(main + 'PlayerBridge.java', 'utf8');
const mpv = fs.readFileSync('android/app/src/mpv/java/rocks/aston/hongguotv/MpvPlayerBridge.java', 'utf8');
const activity = fs.readFileSync(main + 'MainActivity.java', 'utf8');
const prefetch = require('../core/cmd/hongguotv/ui/episode-prefetch.js');

test('memory pressure bridge cancels only unclaimed pending speculation with cooldown', () => {
  const calls = [];
  const sandbox = vm.createContext({Date:{now:()=>1000}, idlePrefetchBlockedUntil:0,
    episodePrefetch:{cancelPending(){calls.push('pending');}}});
  vm.runInContext(app.slice(app.indexOf('  function trimIdlePlaybackMemory()'), app.indexOf('  function resumeFromBackground()')),sandbox);
  sandbox.trimIdlePlaybackMemory();
  assert.deepEqual(calls,['pending']);
  assert.equal(sandbox.idlePrefetchBlockedUntil,31000);
  assert.match(app,/function maybePrefetchNextEpisode\(video\)[\s\S]{0,260}Date\.now\(\) < idlePrefetchBlockedUntil/);
  assert.match(activity,/if \(!PlaybackMemoryPolicy\.trimSpeculation\(level\)\) return/);
  assert.match(activity,/window\.HongguoTV\.trimIdlePlaybackMemory\(\)/);
});

test('native VOD uses bounded sample target and leaves live load-control unchanged', () => {
  const control = native.slice(native.indexOf('if(configuredTarget.live)'),native.indexOf('ExoPlayer active=builder.build()'));
  assert.match(control,/setBufferDurationsMs\(3000,10000,750,1500\)/);
  assert.match(control,/else\{[\s\S]+getMemoryClass\(\)[\s\S]+setTargetBufferBytes\(PlaybackMemoryPolicy\.targetBytes\(lowRam,heapMiB\)\)/);
  assert.match(control,/setPrioritizeTimeOverSizeThresholds\(false\)/);
});

test('background release preserves exact session and native position, not new or live media', () => {
  const stop=native.slice(native.indexOf('public void onStop()'),native.indexOf('public void onTrimMemory'));
  const resume=native.slice(native.indexOf('public void onResume()'),native.indexOf('public void destroy()'));
  assert.match(stop,/session==target&&player==active,queuedNext!=null/);
  assert.match(stop,/target\.live\|\|!target\.firstFrame/);
  assert.ok(stop.indexOf('saveNativePosition(target,active)')<stop.indexOf('suspendedSession=target'));
  assert.match(stop,/handler\.postDelayed\(releaseStopped,PlaybackMemoryPolicy\.BACKGROUND_GRACE_MS\)/);
  assert.match(resume,/stopped=false;cancelStoppedRelease\(\);background=false/);
  assert.match(resume,/session==suspended&&player==null/);
  assert.match(resume,/startCandidate\(suspended\)/);
  assert.match(native,/active\.setPlayWhenReady\(target\.wantsPlay&&!background\)/);
});

test('MPV memory pressure trims only orphan client; background releases through established Surface recovery', () => {
  const trim=mpv.slice(mpv.indexOf('@Override public void onTrimMemory'),mpv.indexOf('@Override public void onResume'));
  assert.match(trim,/session == null &&[\s\S]+playerQuiescent && !stopFence\.isActive\(\)/);
  assert.match(mpv,/stopped = false; cancelStoppedRelease\(\)/);
  assert.match(mpv,/player == captured && session == target, stopFence\.isActive\(\)/);
  assert.match(mpv,/!target.inPlaceReplacement && !target.completedEof/);
  assert.match(mpv,/suspendForSurfaceRecreation\(target\);/);
});

test('pressure cancels pending prefetch without aborting an adopted playback request', async () => {
  const info = {series_id:'123',vid:'111',episode:1,quality:'720P',generation:3,owner:2,
    duration:120,position:8,stable_seconds:5,active:true,started:true,paused:false,ended:false};
  const target = {series_id:'123',vid:'222',episode:2,quality:'720P',owner:2};
  const tick = () => new Promise(resolve=>setImmediate(resolve));
  for (const claimed of [false,true]) {
    let signal,finish;
    const pending = new Promise(resolve=>finish=resolve);
    const p = prefetch.create({lookup:async()=>target,prepare:(_,s)=>{signal=s;return pending;}});
    p.maybe(info);await tick();
    const handoff=claimed?p.consume(target):null;
    const sandbox=vm.createContext({Date:{now:()=>1000},idlePrefetchBlockedUntil:0,episodePrefetch:p});
    vm.runInContext(app.slice(app.indexOf('  function trimIdlePlaybackMemory()'), app.indexOf('  function resumeFromBackground()')),sandbox);
    sandbox.trimIdlePlaybackMemory();
    assert.equal(signal.aborted,!claimed);
    finish({path:'/prepared.mp4'});
    if(claimed)assert.equal((await handoff.promise).path,'/prepared.mp4');
    else await tick();
  }
});
