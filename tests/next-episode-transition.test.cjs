const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { uiText } = require('./helpers/app-text.cjs');
const { create: createPrefetch } = require('../core/cmd/hongguotv/ui/episode-prefetch.js');
const source = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'), 'utf8');
const slice = (a,b) => source.slice(source.indexOf('  function '+a+'('), source.indexOf('  function '+b+'('));
const tick = () => new Promise(r=>setImmediate(r));
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}}
function fixture({failWrite=false,ready=true,engine='standard',sourceGate=null,detailGate=null,captureFailure=false,native=false,prefetchReady=false,webos=false,sourceReplies=null,inPlace=true,platform=''}={}) {
  const gate=deferred(), calls=[], resolverURLs=[], writes=[], notices=[], frames=new Map(), handlers={}, timers=[];let frameID=0;
  function classes(...initial){const names=new Set(initial);return {add(...x){x.forEach(n=>names.add(n))},remove(...x){x.forEach(n=>names.delete(n))},contains(n){return names.has(n)},toggle(n,on){if(on)names.add(n);else names.delete(n)},names}}
  const hero={classList:classes('is-feed'),style:{}};
  const video={currentTime:120,duration:120,paused:false,ended:false,seeking:false,readyState:4,videoWidth:720,videoHeight:1280,muted:false,volume:.75,classList:classes('has-source'),getAttribute(n){return this[n]||null},addEventListener(name,fn){handlers[name]=fn},pause(){this.paused=true},removeAttribute(n){delete this[n]},load(){calls.push('load');assert.equal(hero.classList.contains('is-preparing-video'),true)}};
  const root={classList:classes(...(native?['native-playback']:[]))};
  const bounds={width:1400,height:900};
  const canvas={width:0,height:0,classList:classes(),style:{},parentNode:{getBoundingClientRect:()=>bounds},getContext(){return {drawImage(node){assert.equal(node,video);calls.push('capture');if(captureFailure===true)throw new Error('capture unavailable')},getImageData(){if(captureFailure==='read')throw new Error('tainted canvas');return {data:[12,34,56,255]}}}}};
  const elem={classList:classes(),style:{}};
  const paint=()=>{const pending=[...frames.values()];frames.clear();pending.forEach(fn=>fn())};
  const document={hidden:false,documentElement:root,querySelector:()=>video,getElementById:id=>id==='hero-video'?video:id==='hero'?hero:id==='hero-last-frame'?canvas:elem,addEventListener(name,fn){handlers['document:'+name]=fn}};
  const c=vm.createContext({Promise,AbortController,URLSearchParams,Date,Object,Number,Math,clearTimeout,console,
    setTimeout(fn,delay){timers.push({fn,delay});return timers.length},
    requestAnimationFrame(fn){frames.set(++frameID,fn);return frameID},cancelAnimationFrame(id){frames.delete(id)},
    desktopShell:['linux','windows','darwin','preview'].includes(platform),
    androidShell:platform==='android',
    window:{HongguoDesktop:{platform,background:false}},
    engine,video,calls,resolverURLs,writes,notices,gate,detailGate,document,uiText,webosShell:webos,shell:{classList:classes()},
    apiError(payload,status,key,fallback){return payload&&(payload.error||payload.message)||fallback||('HTTP '+status)},
    fetch:async(url,options)=>{
      assert.equal(url,'/api/v1/library');const change=JSON.parse(options.body);calls.push('history:'+change.episode);writes.push(change);
      if(change.episode===1)await gate.promise;
      return {ok:!(failWrite&&change.episode===1),json:async()=>({ok:!(failWrite&&change.episode===1),error:'fixture disk failure',data:{owner_id:'123',entries:[{drama:change.drama,episode:change.episode}]}})};
    },
    fetchData:async url=>{calls.push('source');resolverURLs.push(url);assert.match(url,/\/api\/v1\/play\/info\?/);if(sourceGate)await sourceGate.promise;if(sourceReplies&&sourceReplies.length){const reply=sourceReplies.shift();if(reply instanceof Error)throw reply;}return {path:'/media/next.mp4',quality:'720P',qualities:['720P']};}
  });
  vm.runInContext(source.match(/  function applicationHidden[^\n]+/)[0], c);
  const contentTypeHelperStart=source.indexOf('  function playbackContentType(');
  const contentTypeHelperEnd=source.indexOf('  // webOS can leave',contentTypeHelperStart);
  vm.runInContext(source.slice(contentTypeHelperStart,contentTypeHelperEnd),c);
  vm.runInContext(slice('recoverPlaybackPreparation','clearRangeTransitionHint'), c);
  vm.runInContext(`
    var accountEpoch=2,feedGeneration=1,continuationGeneration=0,seasonSwitchRequest=null;
    function playbackEngineName(){return engine==='mpv'?'mpv':engine==='range'?'webview':'webview_media3'}
    function mpvInPlaceReplaceAvailable(){return engine==='mpv'&&${inPlace}}
    function nativePlaybackActive(){return document.documentElement.classList.contains('native-playback')}
    function isNativeMedia3PlaybackActive(){return nativePlaybackActive()&&playbackEngineName()!=='mpv'}
    var autoCinemaCandidate=false,autoCinemaGeneration=0,autoCinemaSession=null;
    var rangeTransitionTimer=null,prefetchedEpisodeHint=null,prewarmedEpisodeCover=null;
    var rangePlaybackEnabled=function(){return engine==='range'||engine==='mpv'};
    var detailModalOpen=false,qualityPrevious=null,applicationInBackground=false;
    var libraryData={owner_id:'123',entries:[]},libraryLoaded=${ready},libraryError='';
    var libraryReady=Promise.resolve(),libraryQueue=Promise.resolve();
    var playbackInfoRequest=null,playbackPrefetchHandoff=null,playbackRequest=null,controlsTimer=null,playbackAudioHold=null,playbackTiming=[];
    var playbackRecovery={reset:function(){},next:function(){return 'stop'},attempts:function(){return 0}};
    var playbackQuality='',playbackQualities=[],playbackPreferences={quality:'720P'},feedIndex=0;
    var feedItems=[{series_id:'9001',title:'fixture',episode_count:3,vid_list:['111','222','333']}];
    var activePlayback={item:feedItems[0],episode:1,vid:'111',owner:2,generation:1,started:true,lastWrite:0,completed:false};
    var episodePrefetch={keepFor:function(){},consume:function(){return ${prefetchReady ? "{promise:Promise.resolve({path:'/media/prefetched.mp4',quality:'720P',mode:'full'}),timing:{started_at:1,ready_at:2},cancel:function(){}}" : 'null'}}};
    function pageMode(){return 'player'}function isPlaybackPage(){return true}function isLibraryPage(){return false}
    function basicDrama(x){return x}function firstVid(x){return x.vid_list[0]}
    function getDetail(x){return ${detailGate ? 'detailGate.promise.then(function () { return x; })' : 'Promise.resolve(x)'}}function libraryEntry(){return null}function resumeEpisode(){return 1}
    function closePlayerOptions(){}function closeDiscussion(){}function resetDanmaku(){}function cancelPlaybackPreparation(){clearPrefetchedEpisodeHint();clearEpisodeCover()}
    function stageNativePlaybackStartPosition(){}
    function cancelPendingAutoCinema(){autoCinemaCandidate=false;autoCinemaGeneration=0;autoCinemaSession=null}function finishAutoCinema(){}
    function clearRangeTransitionHint(){}function waitForPlaybackPrefetch(handoff){return handoff ? handoff.promise : Promise.resolve(null)}function recoverPlaybackAfterError(){return false}
    function updateFeedCounter(){}function setFeatured(){}function updateSeriesRows(){}function updatePlaybackControls(){}
    function updateSavedButtons(){}function updateDetailProgress(){}function renderLibrary(){}
    function episodeLoadingText(){return 'loading'}function setPlayerStatus(text,failed){calls.push('status:'+text);if(failed){clearLastPlaybackFrame();if(activePlayback&&activePlayback.presentation)activePlayback.presentation.failed=true}}function revealControls(){}
    function tickDanmaku(){}function scheduleControlsHide(){}function maybePrefetchNextEpisode(){}
    function showNotice(x){notices.push(x)}function playMedia(){calls.push('play');return Promise.resolve()}
  `+slice('restoreWatchingReturn','showRecommendationPlaceholder')+slice('clearPrefetchedEpisodeHint','setPlayerStatus')+slice('changeLibrary','toggleSaved')+slice('saveProgress','continueAfterEpisode')+
    slice('continueAfterEpisode','offerNextSeasonReservation')+slice('holdPlaybackAudio','renderFeed'),c);
  vm.runInContext('var media=video;'+source.slice(source.indexOf("  media.addEventListener('playing'"),source.indexOf("  document.addEventListener('visibilitychange'")),c);
  vm.runInContext("document.addEventListener('visibilitychange', function () { if (desktopShell) return; if (applicationHidden()) pauseForBackground(); else resumeFromBackground(); });",c);
  return {c,gate,detailGate,calls,resolverURLs,writes,notices,video,hero,canvas,bounds,root,document,paint,frames,handlers,timers};
}
function setHidden(f, hidden) {
  f.document.hidden = hidden;
  f.c.applicationInBackground = hidden;
  if (hidden) f.c.continuationGeneration++;
  else f.c.resumePendingContinuation(f.c.activePlayback);
}
async function settlePlayback(f, rounds=8) {
  for (let i=0; i<rounds; i++) { f.paint(); await tick(); }
}
async function readyFullEpisode(f, {pending=false}={}) {
  f.c.effectiveEpisodePrefetchMode=()=> 'full';
  const old=f.c.activePlayback;
  const mode=f.c.rangePlaybackEnabled()?'range':'';
  const target={series_id:old.item.series_id,vid:'222',episode:2,quality:'720P',owner:2,mode,prefetch_mode:'full'};
  const gate=deferred();
  const prefetch=createPrefetch({fullMaxAgeMs:110*60*1000,lookup:async()=>target,
    prepare:()=>pending?gate.promise:Promise.resolve({path:'/media/complete.mp4',quality:'720P',mode:'full'})});
  prefetch.maybe({...old,series_id:old.item.series_id,duration:120,position:40,stable_seconds:20,active:true,quality:'720P',mode,prefetch_mode:'full'});
  await tick();f.c.episodePrefetch=prefetch;
  return {prefetch,gate};
}
function readyPreview(f) {
  f.c.prewarmedEpisodeCover={key:'2:9001:222',source:'https://img.example/next.jpg',ready:true,failed:false,
    image:{src:'https://img.example/next.jpg'},waiters:[],series_id:'9001',vid:'222',episode:2,generation:1};
}

test('a fully prefetched target and decoded preview share one pre-source paint boundary without releasing the cover or audio',async()=>{
  for(const [engine,native,inPlace] of [['range',false,true],['mpv',true,true],['mpv',true,false]])for(const automatic of [false,true]) {
    const f=fixture({engine,native,inPlace});f.gate.resolve();await readyFullEpisode(f);readyPreview(f);
    f.video.src='/media/old.mp4';
    const old=f.c.activePlayback;old.completed=automatic;
    f.c.playFeedItem(0,2,0,automatic?old:null);
    assert.equal(f.hero.classList.contains('is-range-source-reset'),true);
    assert.equal(f.hero.classList.contains('is-episode-cover'),true);
    f.paint();await tick();
    assert.equal(f.video.src,'/media/old.mp4','source cannot change before the preview reaches paint');
    assert.equal(f.calls.includes('load'),false);
    f.paint();await tick();
    assert.equal(f.video.src,'/media/complete.mp4',engine+': '+automatic);
    assert.equal(f.calls.filter(x=>x==='load').length,1);
    assert.equal(f.frames.size,0,'no duplicate pre-source paint wait');
    assert.equal(f.c.activePlayback.timing.automatic_next,automatic);
    assert.equal(f.hero.classList.contains('is-preparing-video'),true);
    assert.equal(f.c.activePlayback.presentation.rendered,false,'file readiness does not imply a first frame');
    assert.equal(f.video.muted,true);
    assert.equal(f.calls.includes('source'),false,'completed prefetch is handed off without foreground resolution');
  }
});

test('missing or late previews, incomplete downloads and webOS retain the separate source-reset paint',async()=>{
  for(const kind of ['missing','late','pending','webos']) {
    const f=fixture({engine:'mpv',native:true,webos:kind==='webos'});f.gate.resolve();
    const prep=await readyFullEpisode(f,{pending:kind==='pending'});
    if(kind!=='missing')readyPreview(f);
    if(kind==='late')f.c.prewarmedEpisodeCover.ready=false;
    f.video.src='/media/old.mp4';f.c.playFeedItem(0,2,0);
    f.paint();f.paint();await tick();
    if(kind==='pending'){prep.gate.resolve({path:'/media/complete.mp4',mode:'full'});await tick();}
    if(kind==='late')f.c.prewarmedEpisodeCover.waiters.forEach(fn=>fn(true));
    assert.equal(f.video.src,'/media/old.mp4',kind);
    f.paint();await tick();assert.equal(f.video.src,'/media/old.mp4',kind);
    f.paint();await tick();assert.equal(f.video.src,'/media/complete.mp4',kind);
  }
});

test('a changed preview or invalid full-file handoff cannot reuse the earlier cover paint',async()=>{
  for(const kind of ['removed','replaced','owner','generation','detail','cache','range','late-file']) {
    const detail=deferred(),f=fixture({engine:'mpv',native:true,detailGate:detail});
    f.gate.resolve();await readyFullEpisode(f);readyPreview(f);
    if(kind==='cache')f.c.waitForPlaybackPrefetch=()=>Promise.resolve(null);
    if(kind==='range')f.c.waitForPlaybackPrefetch=()=>Promise.resolve({path:'/media/range',mode:'range'});
    f.video.src='/media/old.mp4';f.c.playFeedItem(0,2,0);
    f.paint();f.paint();await tick();
    const cover=f.document.getElementById('hero-episode-cover');
    if(kind==='removed')f.c.clearEpisodeCover();
    if(kind==='replaced')cover.__episodeTarget={...cover.__episodeTarget};
    if(kind==='owner')cover.__episodeTarget.owner--;
    if(kind==='generation')cover.__episodeTarget.generation--;
    if(kind==='detail')f.c.feedItems[0].vid_list[1]='different';
    if(kind==='late-file')f.c.waitForPlaybackPrefetch=handoff=>{
      handoff.timing.ready_at=Date.now()+10000;return handoff.promise;
    };
    detail.resolve();await tick();
    assert.equal(f.video.src,'/media/old.mp4',kind);
    f.paint();await tick();assert.equal(f.video.src,'/media/old.mp4',kind);
    f.paint();await tick();assert.notEqual(f.video.src,'/media/old.mp4',kind);
    assert.equal(f.video.muted,true);
    assert.equal(f.hero.classList.contains('is-preparing-video'),true);
  }
});

test('cancellation, background and a new selection cannot attach a source through the shared paint path',async()=>{
  for(const kind of ['abort','background','hidden','account','generation','next']) {
    const details=deferred(),f=fixture({engine:'mpv',native:true,detailGate:details});
    f.gate.resolve();await readyFullEpisode(f);readyPreview(f);
    f.video.src='/media/old.mp4';f.c.playFeedItem(0,2,0);
    f.paint();f.paint();await tick();
    if(kind==='abort')f.c.playbackInfoRequest.abort();
    if(kind==='background')f.c.applicationInBackground=true;
    if(kind==='hidden')f.document.hidden=true;
    if(kind==='account'){f.c.accountEpoch++;f.c.playbackInfoRequest.abort();}
    if(kind==='generation')f.c.feedGeneration++;
    if(kind==='next')f.c.playFeedItem(0,3,0);
    details.resolve();await tick();
    assert.equal(f.video.src,'/media/old.mp4',kind);
    if(kind==='next'){
      await settlePlayback(f);assert.equal(f.c.activePlayback.episode,3);
      assert.equal(f.video.src,'/media/next.mp4');
      assert.equal(f.hero.classList.contains('is-episode-cover'),false);
    }else{
      await settlePlayback(f);assert.equal(f.video.src,'/media/old.mp4',kind);
    }
  }
});

test('completed full-file handoffs quiet manual next-episode switches across the HTML5 and native paths',async()=>{
  for(const [engine,native] of [['standard',false],['range',false],['standard',true],['mpv',true]]) {
    const f=fixture({engine,native});f.gate.resolve();await readyFullEpisode(f);
    f.c.playFeedItem(0,2,0);
    assert.equal(f.hero.classList.contains('is-prefetched-episode-quiet'),true,engine);
    await settlePlayback(f);
    assert.equal(f.video.src,'/media/complete.mp4');
    assert.equal(f.c.activePlayback.timing.prepared_before_switch,true);
    assert.equal(f.hero.classList.contains('is-preparing-video'),true,'a local file does not prove a frame is visible');
    assert.equal(f.video.muted,true,'audio must still wait for the real frame');
    assert.equal(f.calls.includes('source'),false);
  }
});

test('natural continuation hides its early detail-loading hint and carries the same deadline into playback',async()=>{
  const detailGate=deferred(),f=fixture({engine:'mpv',native:true,detailGate});
  await readyFullEpisode(f);f.c.activePlayback.completed=true;
  f.c.continueAfterEpisode(f.c.activePlayback);
  assert.equal(f.hero.classList.contains('is-prefetched-episode-quiet'),true);
  const started=f.c.prefetchedEpisodeHint.started_at;
  detailGate.resolve();await settlePlayback(f);
  assert.equal(f.video.src,'/media/complete.mp4');
  assert.equal(f.c.prefetchedEpisodeHint.started_at,started);
  assert.equal(f.c.activePlayback.timing.automatic_next,true);
});

test('the decoded next-episode preview is attached before the full-file handoff and stays until a real frame',async()=>{
  const f=fixture({engine:'mpv',native:true});f.gate.resolve();await readyFullEpisode(f);
  f.c.prewarmedEpisodeCover={key:'2:9001:222',source:'https://img.example/next.jpg',ready:true,failed:false,
    image:{src:'https://img.example/next.jpg'},waiters:[]};
  f.c.playFeedItem(0,2,0);await settlePlayback(f);
  assert.equal(f.hero.classList.contains('is-episode-cover'),true);
  assert.equal(f.hero.classList.contains('is-prefetched-episode-quiet'),true);
  assert.equal(f.c.activePlayback.presentation.rendered,false);
  assert.equal(f.video.src,'/media/complete.mp4');
});

test('ordinary episode switches show an exact prewarmed preview immediately before detail and source resolution',async()=>{
  for(const [engine,native] of [['range',false],['standard',true],['mpv',true]])for(const fromPrefetch of [false,true]) {
    const details=deferred(),source=deferred(),f=fixture({engine,native,detailGate:details,sourceGate:source});
    f.gate.resolve();
    f.c.prewarmedEpisodeCover={key:'2:9001:222',source:'https://img.example/next.jpg',ready:true,failed:false,
      image:{src:'https://img.example/next.jpg'},waiters:[],series_id:'9001',vid:'222',episode:2,generation:1};
    if(fromPrefetch)f.c.feedItems[0].vid_list=null;
    f.c.playFeedItem(0,2,0);
    assert.equal(f.c.activePlayback,null);
    assert.equal(f.c.prefetchedEpisodeHint,null,'artwork must not depend on the full-download quiet hint');
    assert.equal(f.hero.classList.contains('is-episode-cover'),true,engine);
    await settlePlayback(f);
    assert.equal(f.c.activePlayback,null,'detail is still pending');
    assert.equal(f.hero.classList.contains('is-episode-cover'),true);
    if(fromPrefetch)f.c.feedItems[0].vid_list=['111','222','333'];
    details.resolve();await settlePlayback(f);
    assert.equal(f.c.activePlayback.vid,'222');
    assert.equal(f.hero.classList.contains('is-episode-cover'),true,'preview spans pending and active contexts');
    source.resolve();await settlePlayback(f);
    assert.equal(f.video.src,'/media/next.mp4');
  }
});

test('early preview reuse rejects another account, drama, episode, stale prefetch identity and first opens',()=>{
  for(const kind of ['account','drama','vid','generation','episode','initial']) {
    const f=fixture({engine:'mpv',native:true});f.gate.resolve();
    f.c.prewarmedEpisodeCover={key:'2:9001:222',source:'https://img.example/next.jpg',ready:true,failed:false,
      image:{src:'https://img.example/next.jpg'},waiters:[],series_id:'9001',vid:'222',episode:2,generation:1};
    if(kind==='account')f.c.prewarmedEpisodeCover.key='1:9001:222';
    if(kind==='drama')f.c.prewarmedEpisodeCover.key='2:other:222';
    if(kind==='vid')f.c.prewarmedEpisodeCover.key='2:9001:333';
    if(kind==='generation'||kind==='episode'){
      f.c.feedItems[0].vid_list=null;
      f.c.prewarmedEpisodeCover[kind]=0;
    }
    if(kind==='initial')f.c.activePlayback=null;
    f.c.playFeedItem(0,2,0);
    assert.equal(f.hero.classList.contains('is-episode-cover'),false,kind);
  }
});

test('authoritative detail replaces stale early preview identity before resolving media',async()=>{
  const details=deferred(),source=deferred(),f=fixture({engine:'mpv',native:true,detailGate:details,sourceGate:source});
  f.gate.resolve();
  f.c.prewarmedEpisodeCover={key:'2:9001:222',source:'https://img.example/old-vid.jpg',ready:true,failed:false,
    image:{src:'https://img.example/old-vid.jpg'},waiters:[]};
  f.c.playFeedItem(0,2,0);await settlePlayback(f);
  assert.equal(f.hero.classList.contains('is-episode-cover'),true);
  f.c.feedItems[0].vid_list=['111','new-vid','333'];details.resolve();await settlePlayback(f);
  assert.equal(f.c.activePlayback.vid,'new-vid');
  assert.equal(f.hero.classList.contains('is-episode-cover'),false,'wrong-VID preview must be removed');
  assert.equal(f.hero.classList.contains('is-episode-transition'),true,'never reveal drama artwork instead');
  source.resolve();await settlePlayback(f);
});

test('an invalid full-file handoff restores ordinary loading before the foreground resolver runs',async()=>{
  const foreground=deferred(),f=fixture({sourceGate:foreground});f.gate.resolve();await readyFullEpisode(f);
  f.c.waitForPlaybackPrefetch=()=>Promise.resolve(null);
  f.c.playFeedItem(0,2,0);await settlePlayback(f);
  assert.equal(f.calls.includes('source'),true);
  assert.equal(f.c.prefetchedEpisodeHint,null);
  assert.equal(f.hero.classList.contains('is-prefetched-episode-quiet'),false);
  foreground.resolve();await settlePlayback(f);assert.equal(f.video.src,'/media/next.mp4');
});

test('pending downloads, skipped episodes, changed quality, first starts, other dramas and webOS do not enter quiet mode',async()=>{
  for(const kind of ['pending','skip','quality','initial','series','webos']) {
    const f=fixture({webos:kind==='webos'});f.gate.resolve();
    const prep=await readyFullEpisode(f,{pending:kind==='pending'});
    if(kind==='quality')f.c.playbackPreferences.quality='1080P';
    if(kind==='initial')f.c.activePlayback=null;
    if(kind==='series')f.c.feedItems.push({series_id:'another',vid_list:['444','555']});
    f.c.playFeedItem(kind==='series'?1:0,kind==='skip'?3:2,0);
    assert.equal(f.hero.classList.contains('is-prefetched-episode-quiet'),false,kind);
    prep.gate.resolve({path:'/media/complete.mp4',mode:'full'});await settlePlayback(f);
  }
});

test('a quick second selection cancels the old quiet deadline and never hides the unprepared target',async()=>{
  const f=fixture();f.gate.resolve();await readyFullEpisode(f);
  f.c.playFeedItem(0,2,0);await settlePlayback(f);
  const stale=f.timers.find(timer=>timer.delay>320&&timer.delay<=800);
  assert.ok(stale);
  f.c.playFeedItem(0,3,0);await settlePlayback(f);stale.fn();
  assert.equal(f.c.activePlayback.episode,3);
  assert.equal(f.hero.classList.contains('is-prefetched-episode-quiet'),false);
  assert.equal(f.c.prefetchedEpisodeHint,null);
});
test('an ended episode observed in the background resumes the next episode after returning',async()=>{
  const f=fixture();
  setHidden(f, true);
  f.handlers.ended();
  assert.equal(f.c.activePlayback.endedPending, true);
  setHidden(f, false);
  await tick();await tick();f.paint();f.paint();await tick();await tick();
  assert.equal(f.c.activePlayback.episode,2);
  assert.equal(f.video.src,'/media/next.mp4');
});
test('a continuation request that settles in the background is retried in the foreground',async()=>{
  const detailGate=deferred(),f=fixture({detailGate}),old=f.c.activePlayback;
  old.completed = true;
  f.c.continueAfterEpisode(old);
  await tick();
  assert.equal(old.continuationPending, true);
  setHidden(f, true);
  detailGate.resolve();
  await tick();await tick();
  assert.equal(old.endedPending, true);
  assert.equal(f.video.src, undefined);
  setHidden(f, false);
  await settlePlayback(f, 30);
  assert.equal(f.c.activePlayback.episode,2);
  assert.equal(f.video.src,'/media/next.mp4');
});
test('a native frame followed by ended can continue before the WebView playing callback',async()=>{
  const f=await prepared();
  assert.equal(f.c.activePlayback.started, false);
  f.c.activePlayback.presentation.rendered = true;
  f.handlers.ended();
  await tick();await tick();f.paint();f.paint();await tick();await tick();
  assert.equal(f.c.activePlayback.episode,3);
  assert.equal(f.video.src,'/media/next.mp4');
});
test('a stale pending continuation cannot resume after the session generation changes',async()=>{
  const f=fixture();
  setHidden(f, true);f.handlers.ended();
  assert.equal(f.c.activePlayback.endedPending, true);
  f.c.feedGeneration++;
  setHidden(f, false);
  await tick();await tick();
  assert.equal(f.video.src, undefined);
  assert.equal(f.c.activePlayback.episode, 1);
});
test('a manual season switch keeps the episode boundary from starting an automatic continuation',async()=>{
  const f=fixture();
  f.c.seasonSwitchRequest = {};
  f.handlers.ended();
  await tick();await tick();
  assert.equal(f.video.src, undefined);
  assert.equal(f.c.activePlayback.continuationPending, undefined);
});
test('automatic next starts while the completed history fsync is still pending, then saves both episodes in order',async()=>{
  const f=fixture(),old=f.c.activePlayback;
  f.c.saveProgress(true,true);f.c.continueAfterEpisode(old);
  await tick();f.paint();f.paint();
  await tick();await tick();
  assert.equal(f.video.src,'/media/next.mp4');assert.equal(f.c.activePlayback.episode,2);
  assert.equal(f.writes.length,1);assert.equal(f.writes[0].episode,1);assert.equal(f.writes[0].completed,true);
  assert.ok(f.calls.includes('source'));assert.ok(f.calls.includes('play'));
  f.c.activePlayback.started=true;f.video.currentTime=0;f.c.saveProgress(true);
  await tick();assert.equal(f.writes.length,1);
  f.gate.resolve();await f.c.libraryQueue;
  assert.deepEqual(f.writes.map(x=>[x.episode,x.completed]),[[1,true],[2,false]]);
  assert.equal(f.c.libraryData.entries[0].episode,2);
});
test('a completed prefetch is adopted without a second foreground resolver request',async()=>{
  const f=fixture({prefetchReady:true});f.gate.resolve();f.c.playFeedItem(0,2,0);
  f.paint();f.paint();await tick();await tick();
  assert.equal(f.video.src,'/media/prefetched.mp4');
  assert.ok(!f.calls.includes('source'));
});
test('an ID-only home launch carries resolved content_type into next-episode prefetch handoff',async()=>{
  const f=fixture(),launch={series_id:'9001',title:'home launch',episode_count:3,vid_list:[]};
  f.gate.resolve();
  f.c.feedItems=[launch];f.c.activePlayback=null;f.c.firstVid=item=>item.vid_list&&item.vid_list[0]||'';
  f.c.getDetail=()=>Promise.resolve({series_id:'9001',title:'home launch',content_type:'1004',vid_list:['111','222','333']});
  f.c.playFeedItem(0,1,0);
  await settlePlayback(f,20);
  assert.equal(launch.content_type,'1004','the resolved type is retained on the feed item');

  const prepared=createPrefetch({fullMaxAgeMs:110*60*1000,
    lookup:async()=>({series_id:'9001',vid:'222',episode:2,quality:'720P',mode:'',codec_mode:'default',
      content_type:'1004',prefetch_mode:'full',owner:2}),
    prepare:async()=>({path:'/media/home-prefetched.mp4',quality:'720P',mode:'full'})});
  const active=f.c.activePlayback,keepTypes=[],consumeTypes=[];
  prepared.maybe({item:active.item,series_id:'9001',vid:active.vid,episode:1,quality:'720P',generation:active.generation,
    owner:2,codec_mode:'default',content_type:'1004',prefetch_mode:'full',mode:'',duration:120,position:100,
    stable_seconds:20,started:true,active:true});
  await tick();
  const keepFor=prepared.keepFor,consume=prepared.consume;
  prepared.keepFor=function(){keepTypes.push(arguments[7]);return keepFor.apply(prepared,arguments)};
  prepared.consume=function(target){consumeTypes.push(target.content_type);return consume.call(prepared,target)};
  f.c.episodePrefetch=prepared;f.c.effectiveEpisodePrefetchMode=()=> 'full';
  f.c.activePlayback.started=true;
  f.calls.length=0;f.resolverURLs.length=0;
  f.c.playFeedItem(0,2,0);
  await settlePlayback(f,20);
  assert.deepEqual(keepTypes,['1004']);
  assert.deepEqual(consumeTypes,['1004']);
  assert.equal(f.video.src,'/media/home-prefetched.mp4');
  assert.equal(f.resolverURLs.length,0,'the matching prefetch avoids a foreground resolver request');
});
test('same-series primary Media3 switches skip the intermediate source teardown',async()=>{
  const f=fixture({native:true});
  f.gate.resolve();
  f.video.src='/media/current.mp4';f.c.activePlayback.started=true;
  let preserved=false;
  f.c.window.HongguoNativePlaybackAdapter={primaryPlayback:()=>true,preservePlayerForNextSource(){preserved=true;return true}};
  f.c.playFeedItem(0,2,0);
  await settlePlayback(f,20);
  assert.equal(f.video.src,'/media/next.mp4');
  assert.equal(f.calls.filter(value=>value==='load').length,1,'only the new source is loaded');
  assert.equal(preserved,true,'the new source requests reuse of the existing Media3 player/surface');
});
test('webOS automatic continuation recovers a temporary source failure without a retry click', async () => {
  const error = Object.assign(new Error('temporary source failure'), { code: 'VIDEO_MODEL_EMPTY', status: 502 });
  const f = fixture({ webos: true, engine: 'range', sourceReplies: [error, null] });
  f.c.playbackRecovery = require('../core/cmd/hongguotv/ui/playback-recovery').create({ maxAttempts: 1 });
  f.gate.resolve(); f.handlers.ended();
  await settlePlayback(f, 30);
  assert.equal(f.c.activePlayback.episode, 2);
  assert.equal(f.c.activePlayback.position, 0, 'old video ended at 120 seconds; new episode must start at zero');
  assert.equal(f.c.activePlayback.timing.automatic_next, true, 'recovery retains the automatic continuation diagnostic');
  assert.equal(f.video.src, '/media/next.mp4');
  assert.equal(f.resolverURLs.length, 2);
  assert(!f.calls.includes('status:暂时无法播放这集'), 'temporary failure stays in loading until recovery settles');
});
test('webOS consecutive source failures stop after one page refresh and show the retry action', async () => {
  const error = Object.assign(new Error('temporary source failure'), { code: 'VIDEO_MODEL_EMPTY', status: 502 });
  const f = fixture({ webos: true, engine: 'range', sourceReplies: [error, error, error] });
  f.c.playbackRecovery = require('../core/cmd/hongguotv/ui/playback-recovery').create({ maxAttempts: 1 });
  f.gate.resolve(); f.handlers.ended(); await settlePlayback(f, 30);
  assert.equal(f.resolverURLs.length, 2);
  assert(f.calls.includes('status:暂时无法播放这集'));
});
test('webOS retries a temporary anonymous registration error once for manual and automatic switches',async()=>{
  for(const automatic of [false,true])for(const status of [408,425,429,500,502,503,504]) {
    const error=Object.assign(new Error('registration unavailable'),{code:'ACCOUNT_DEVICE',stage:'device_register',status});
    const f=fixture({webos:true,engine:'range',sourceReplies:[error,null]});
    f.c.playbackRecovery=require('../core/cmd/hongguotv/ui/playback-recovery').create({maxAttempts:1});
    f.gate.resolve();
    if(automatic)f.handlers.ended();else f.c.playFeedItem(0,2,7);
    await settlePlayback(f,30);
    assert.equal(f.resolverURLs.length,2);assert.equal(f.c.activePlayback.episode,2);
    assert.equal(f.c.activePlayback.position,automatic?0:7);
    assert.equal(f.c.activePlayback.timing.automatic_next,automatic);
    assert.equal(f.video.src,'/media/next.mp4');
    assert(!f.calls.includes('status:暂时无法播放这集'));
  }
});
test('webOS registration page recovery stops at one retry and never repeats an exhausted service budget',async()=>{
  for(const recoveryComplete of [false,true]) {
    const error=Object.assign(new Error('registration unavailable'),{code:'ACCOUNT_DEVICE',stage:'device_register',status:503,recoveryComplete});
    const f=fixture({webos:true,engine:'range',sourceReplies:[error,error,error]});
    f.c.playbackRecovery=require('../core/cmd/hongguotv/ui/playback-recovery').create({maxAttempts:1});
    f.gate.resolve();f.handlers.ended();await settlePlayback(f,30);
    assert.equal(f.resolverURLs.length,recoveryComplete?1:2);
    assert(f.calls.includes('status:暂时无法播放这集'));
  }
});
test('registration page recovery rejects permanent errors, cancellation and other platforms',()=>{
  for(const webos of [false,true])for(const status of [200,400,401,403,404,408,503,504]) {
    const f=fixture({webos,engine:'range'});
    f.c.playbackRecovery=require('../core/cmd/hongguotv/ui/playback-recovery').create({maxAttempts:1});
    if(webos&&[408,503,504].includes(status))continue;
    assert.equal(f.c.recoverPlaybackPreparation(f.c.activePlayback,{code:'ACCOUNT_DEVICE',status},f.c.feedGeneration),false);
    assert.equal(f.c.playbackRecovery.attempts(),0);
  }
  for(const changed of ['page','generation','account','hidden','background','abort']) {
    const f=fixture({webos:true,engine:'range'}),error={code:'ACCOUNT_DEVICE',status:503};
    f.c.playbackRecovery=require('../core/cmd/hongguotv/ui/playback-recovery').create({maxAttempts:1});
    if(changed==='page')f.c.isPlaybackPage=()=>false;
    if(changed==='generation')f.c.feedGeneration++;
    if(changed==='account')f.c.accountEpoch++;
    if(changed==='hidden')f.document.hidden=true;
    if(changed==='background')f.c.applicationInBackground=true;
    if(changed==='abort')error.name='AbortError';
    assert.equal(f.c.recoverPlaybackPreparation(f.c.activePlayback,error,f.c.feedGeneration),false);
    assert.equal(f.c.playbackRecovery.attempts(),0);
  }
});
test('webOS provider-exhausted failures do not trigger another page recovery and retain the current failure', async () => {
  const error=Object.assign(new Error('empty response'),{code:'VIDEO_MODEL_EMPTY',stage:'multi_video_model',status:502,
    recoveryComplete:true,videoModel:{http_status:200,response_bytes:0,attempt:3,elapsed_ms:1400}});
  const f=fixture({webos:true,engine:'range',sourceReplies:[error,null]});
  f.c.window={HongguoPlaybackRecovery:require('../core/cmd/hongguotv/ui/playback-recovery')};
  f.c.playbackRecovery=f.c.window.HongguoPlaybackRecovery.create({maxAttempts:1});
  f.gate.resolve();f.handlers.ended();await settlePlayback(f,30);
  assert.equal(f.resolverURLs.length,1);
  assert.equal(f.c.playbackRecovery.attempts(),0);
  assert(f.calls.includes('status:播放信息暂时获取失败，请稍后重试 · 错误码：VIDEO_MODEL_EMPTY'));
  assert.equal(f.c.activePlayback.preparationError.response_bytes,0);
  f.c.playFeedItem(0,3,0);await settlePlayback(f,30);
  assert.equal(f.c.activePlayback.preparationError,undefined,'a new episode never inherits the previous error');
});
test('preparation recovery is disabled after leaving playback, changing generation or account, and in background', () => {
  for(const changed of ['page','generation','account','hidden','background']) {
    const f=fixture({webos:true,engine:'range'});
    f.c.playbackRecovery=require('../core/cmd/hongguotv/ui/playback-recovery').create({maxAttempts:1});
    if(changed==='page') f.c.isPlaybackPage=()=>false;
    if(changed==='generation') f.c.feedGeneration++;
    if(changed==='account') f.c.accountEpoch++;
    if(changed==='hidden') f.document.hidden=true;
    if(changed==='background') f.c.applicationInBackground=true;
    const result=f.c.recoverPlaybackPreparation(f.c.activePlayback,{code:'VIDEO_MODEL_EMPTY',status:502},f.c.feedGeneration);
    assert.equal(result,false,changed);assert.equal(f.c.playbackRecovery.attempts(),0);
  }
});
test('webOS automatic handoffs consume the real coordinator on every episode using the same video', async () => {
  const f = fixture({ webos: true, engine: 'range' });
  f.c.window = { HongguoWebOS: {} };
  f.c.HongguoEpisodePrefetch = require('../core/cmd/hongguotv/ui/episode-prefetch');
  vm.runInContext(source.slice(source.indexOf('  var episodePrefetch ='), source.indexOf('  var applicationInBackground =')), f.c);
  vm.runInContext(slice('maybePrefetchNextEpisode', 'holdPlaybackAudio'), f.c);
  f.c.feedItems[0].vid_list.push('444', '555'); f.c.feedItems[0].episode_count = 5;
  f.gate.resolve();
  for (let episode = 1; episode < 5; episode++) {
    f.video.paused = false; f.video.ended = false; f.video.currentTime = 6;
    f.c.activePlayback.started = true; f.c.activePlayback.stableSince = Date.now() - 6000;
    f.handlers.timeupdate(); await tick();
    const before = f.resolverURLs.length;
    f.video.currentTime = 120; f.video.ended = true;
    f.handlers.ended(); await settlePlayback(f, 20);
    assert.equal(f.c.activePlayback.episode, episode + 1);
    assert.equal(f.resolverURLs.length, before, 'automatic switch must use prepared info without resolving again');
    assert.equal(f.document.getElementById('hero-video'), f.video, 'the original player and its listeners stay attached');
    assert.equal(f.c.media, f.video);
  }
  assert.equal(f.resolverURLs.length, 4);
});
test('MPV retries a failed speculative Range preparation through the foreground Range/full-file fallback contract',async()=>{
  const f=fixture({engine:'mpv'});f.gate.resolve();f.c.playFeedItem(0,2,0);
  f.paint();f.paint();await tick();await tick();await tick();
  assert.equal(f.video.src,'/media/next.mp4');
  assert.equal(f.resolverURLs.length,1);
  const query=new URLSearchParams(f.resolverURLs[0].split('?')[1]);
  assert.equal(query.get('mode'),'range');
  assert.equal(query.get('fallback'),'1');
  assert.equal(query.has('prefetch'),false);
});
test('a failed completion write is reported without stopping the already prepared next episode or poisoning later saves',async()=>{
  const f=fixture({failWrite:true}),old=f.c.activePlayback;
  f.c.saveProgress(true,true);f.c.continueAfterEpisode(old);await tick();f.paint();f.paint();await tick();await tick();
  assert.equal(f.video.src,'/media/next.mp4');
  f.c.activePlayback.started=true;f.video.currentTime=0;f.c.saveProgress(true);
  f.gate.resolve();await f.c.libraryQueue;
  assert.equal(f.c.libraryData.entries[0].episode,2);assert.ok(f.notices.some(x=>x.includes('fixture disk failure')));
});
test('explicit selection still waits for saved history and does not use the automatic shortcut',async()=>{
  const f=fixture();f.c.saveProgress(true,true);f.c.playFeedItem(0,2,0);
  f.paint();f.paint();
  await tick();await tick();assert.equal(f.video.src,undefined);assert.ok(!f.calls.includes('source'));
  f.gate.resolve();await tick();await tick();await tick();assert.equal(f.video.src,'/media/next.mp4');
  assert.equal(f.c.activePlayback.timing.automatic_next,false);
});
test('an account change or unloaded library keeps the normal history gate',async()=>{
  for(const type of ['owner','library']){
    const f=fixture(),old=f.c.activePlayback;f.c.saveProgress(true,true);
    if(type==='owner')old.owner=1;else f.c.libraryLoaded=false;
    f.c.playFeedItem(0,2,0,old);await tick();await tick();assert.equal(f.video.src,undefined);
    f.paint();f.paint();
    f.gate.resolve();await tick();await tick();await tick();assert.equal(f.video.src,'/media/next.mp4');
    assert.equal(f.c.activePlayback.timing.automatic_next,false);
  }
});
test('leaving during asynchronous handoff cannot bind the next source',async()=>{
  const f=fixture(),old=f.c.activePlayback,prepare=deferred();
  f.c.episodePrefetch.consume=()=>({promise:prepare.promise,timing:{ready_at:0},cancel(){}});
  f.c.saveProgress(true,true);f.c.continueAfterEpisode(old);await tick();f.paint();f.paint();await tick();await tick();
  f.c.feedGeneration++;prepare.resolve({path:'/late.mp4'});await tick();
  assert.equal(f.video.src,undefined);assert.ok(!f.calls.includes('source'));f.gate.resolve();await f.c.libraryQueue;
});
test('same-drama selection keeps the opaque cover and skips its poster before the native video reset',async()=>{
  const f=fixture({native:true});f.gate.resolve();f.c.playFeedItem(0,2,0);
  assert.equal(f.hero.classList.contains('is-episode-transition'),true);
  assert.equal(f.hero.classList.contains('is-native-media3-episode-transition'),true);
  assert.equal(f.hero.classList.contains('is-preparing-video'),true);
  assert.equal(f.video.classList.contains('has-source'),false);
  assert.ok(!f.calls.includes('load'));
  f.paint();await tick();assert.ok(!f.calls.includes('load'));
  f.paint();await tick();await tick();
  assert.equal(f.video.src,'/media/next.mp4');assert.equal(f.calls.filter(x=>x==='load').length,2);
  assert.equal(f.hero.classList.contains('is-preparing-video'),true);
});
test('MPV same-series switches do not use the Media3 poster suppression state',()=>{
  const f=fixture({engine:'mpv',native:true});f.gate.resolve();f.c.playFeedItem(0,2,0);
  assert.equal(f.hero.classList.contains('is-episode-transition'),true);
  assert.equal(f.hero.classList.contains('is-native-media3-episode-transition'),false);
});
test('a rendered Media3 frame counts as the current same-series playback before time advances',()=>{
  const f=fixture({native:true});f.c.activePlayback.started=false;f.c.activePlayback.presentation={rendered:true};
  f.gate.resolve();f.c.playFeedItem(0,2,0);
  assert.equal(f.hero.classList.contains('is-episode-transition'),true);
  assert.equal(f.hero.classList.contains('is-native-media3-episode-transition'),true);
});
test('Media3 fallback that starts after an episode switch hides the series poster during preparation',async()=>{
  const f=fixture({native:false});f.gate.resolve();f.c.playFeedItem(0,2,0);
  await settlePlayback(f);
  assert.equal(f.hero.classList.contains('is-episode-transition'),true);
  assert.equal(f.hero.classList.contains('is-native-media3-episode-transition'),false);
  assert.equal(f.c.activePlayback.preserveNativeTransition,true);
  f.handlers.nativefallbackstart();
  assert.equal(f.hero.classList.contains('is-native-media3-episode-transition'),true);
  f.handlers.nativefallbackend();
  assert.equal(f.hero.classList.contains('is-native-media3-episode-transition'),true);
  f.hero.classList.remove('is-preparing-video', 'is-episode-transition');
  f.handlers.nativefallbackend();
  assert.equal(f.hero.classList.contains('is-native-media3-episode-transition'),false);
});
test('first playback does not use the Media3 episode-transition poster suppression state',()=>{
  const f=fixture({native:true});f.c.activePlayback=null;f.gate.resolve();f.c.playFeedItem(0,1,0);
  assert.equal(f.hero.classList.contains('is-episode-transition'),false);
  assert.equal(f.hero.classList.contains('is-native-media3-episode-transition'),false);
});
test('same-series Range switch holds the old frame and delays its spinner for 320ms',()=>{
  const f=fixture({engine:'range'});f.video.src='/media/current.mp4';f.c.playFeedItem(0,2,0);
  assert.equal(f.hero.classList.contains('is-range-transition'),true);
  assert.equal(f.hero.classList.contains('is-range-transition-loading'),false);
  assert.equal(f.video.classList.contains('has-source'),true);
  const timer=f.timers.find(x=>x.delay===320);assert.ok(timer);timer.fn();
  assert.equal(f.hero.classList.contains('is-range-transition-loading'),true);
  assert.equal(f.hero.classList.contains('is-preparing-video'),true);
});
test('same-series Range switch keeps the old source until a replacement is ready',async()=>{
  const sourceGate=deferred(),f=fixture({engine:'range',sourceGate});f.gate.resolve();f.video.src='/media/current.mp4';
  f.c.playFeedItem(0,2,0);f.paint();f.paint();await tick();await tick();
  assert.equal(f.video.src,'/media/current.mp4');assert.equal(f.calls.filter(x=>x==='load').length,0);
  sourceGate.resolve();await tick();await tick();f.paint();f.paint();await tick();await tick();
  assert.equal(f.video.src,'/media/next.mp4');assert.equal(f.calls.filter(x=>x==='load').length,1);
  assert.equal(f.hero.classList.contains('is-range-source-reset'),true);
  assert.equal(f.hero.classList.contains('is-preparing-video'),true);
});
test('a captured frame covers source replacement until the new picture is presented, then releases its memory',async()=>{
  const f=fixture({engine:'range'});f.gate.resolve();f.video.src='/media/current.mp4';
  f.c.playFeedItem(0,2,0);
  assert.equal(f.canvas.classList.contains('is-visible'),true);
  assert.equal(f.calls.filter(x=>x==='capture').length,1);
  f.paint();f.paint();await tick();await tick();f.paint();f.paint();await tick();
  assert.equal(f.video.src,'/media/next.mp4');
  assert.equal(f.canvas.classList.contains('is-visible'),true);
  f.video.readyState=1;f.handlers.canplay();await present(f);
  assert.equal(f.canvas.classList.contains('is-visible'),true);
  f.video.readyState=4;f.video.paused=false;f.handlers.playing();
  f.paint();await tick();assert.equal(f.canvas.classList.contains('is-visible'),true);
  f.paint();await tick();assert.equal(f.canvas.classList.contains('is-visible'),false);
  assert.equal(f.canvas.width*f.canvas.height,0);
  assert.equal(f.hero.classList.contains('is-preparing-video'),false);
});
test('standard playback suppresses the drama poster even when the previous frame cannot be captured',async()=>{
  for(const options of [{captureFailure:true},{captureFailure:'read'},{native:true},{noFrame:true}]){
    const f=fixture({engine:'range',...options});f.gate.resolve();f.video.src='/media/current.mp4';
    if(options.noFrame)f.video.readyState=0;
    assert.doesNotThrow(()=>f.c.playFeedItem(0,2,0));
    f.paint();f.paint();await tick();await tick();f.paint();f.paint();await tick();
    assert.equal(f.video.src,'/media/next.mp4');
    assert.equal(f.canvas.classList.contains('is-visible'),false);
    assert.equal(f.canvas.width*f.canvas.height,0);
    assert.equal(f.hero.classList.contains('is-range-transition'),false);
    assert.equal(f.hero.classList.contains('is-range-source-reset'),false);
    assert.equal(f.hero.classList.contains('is-preparing-video'),true);
    assert.equal(f.hero.classList.contains('is-episode-transition'),true);
  }
});
test('MPV fenced switches suppress the drama poster without claiming an in-place transition',async()=>{
  const f=fixture({engine:'mpv',native:true,inPlace:false});f.gate.resolve();
  f.c.playFeedItem(0,2,0);await settlePlayback(f);
  assert.equal(f.hero.classList.contains('is-native-mpv-episode-transition'),false);
  assert.equal(f.hero.classList.contains('is-range-transition'),false);
  assert.equal(f.hero.classList.contains('is-episode-transition'),true);
  assert.equal(f.video.src,'/media/next.mp4');
});
test('rapid native selections keep same-drama poster suppression before any new frame or detail response',async()=>{
  for(const phase of ['details','source','attached']) {
    const detail=deferred(),source=deferred();
    const f=fixture({engine:'mpv',native:true,inPlace:false,detailGate:phase==='details'?detail:null,sourceGate:phase==='source'?source:null});f.gate.resolve();
    f.c.playFeedItem(0,2,0);await settlePlayback(f);
    if(phase==='details')assert.equal(f.c.activePlayback,null);
    else assert.equal(f.c.activePlayback.started,false);
    f.c.playFeedItem(0,3,0);
    assert.equal(f.hero.classList.contains('is-episode-transition'),true,phase);
    detail.resolve();source.resolve();await settlePlayback(f);
    assert.equal(f.c.activePlayback.episode,3);
    assert.equal(f.hero.classList.contains('is-episode-transition'),true);
  }
});
test('all platforms suppress episode posters and reset navigation for another drama, account, generation or first start',async()=>{
  for(const kind of ['drama','account','generation','initial','webos']) {
    const f=fixture({engine:'mpv',native:true,webos:kind==='webos'});f.gate.resolve();
    f.c.playFeedItem(0,2,0);await settlePlayback(f);
    assert.equal(f.hero.classList.contains('is-episode-transition'),true);
    if(kind==='drama')f.c.feedItems=[{series_id:'other',vid_list:['444']}];
    if(kind==='account')f.c.accountEpoch++;
    if(kind==='generation'){f.c.activePlayback=null;f.c.feedGeneration++;}
    if(kind==='webos'){f.c.activePlayback=null;f.c.playbackRequest=null;}
    if(kind==='initial'){f.c.activePlayback=null;f.c.playbackRequest=null;}
    f.c.playFeedItem(0,1,0);
    assert.equal(f.hero.classList.contains('is-episode-transition'),false,kind);
  }
});
test('MPV keeps its episode-cover transition when canvas capture is unavailable',async()=>{
  const f=fixture({engine:'mpv',native:true});f.gate.resolve();f.video.src='/media/current.mp4';
  f.c.playFeedItem(0,2,0);
  assert.equal(f.hero.classList.contains('is-range-transition'),true);
  f.paint();f.paint();await tick();await tick();f.paint();f.paint();await tick();
  assert.equal(f.video.src,'/media/next.mp4');
  assert.equal(f.hero.classList.contains('is-range-source-reset'),true);
  assert.equal(f.hero.classList.contains('is-preparing-video'),true);
});
test('rapid selections retain the last displayed frame and stale presentation cannot clear it',async()=>{
  const f=fixture({engine:'range'});f.gate.resolve();f.video.src='/media/current.mp4';
  f.c.playFeedItem(0,2,0);f.paint();f.paint();await tick();await tick();f.paint();f.paint();await tick();
  const old=f.c.activePlayback;f.video.readyState=0;
  f.c.playFeedItem(0,3,0);
  assert.equal(f.canvas.classList.contains('is-visible'),true);
  assert.equal(f.calls.filter(x=>x==='capture').length,1);
  old.started=true;f.c.finishPlaybackPreparation(old);await present(f);
  assert.equal(f.canvas.classList.contains('is-visible'),true);
  await present(f);assert.ok(f.c.activePlayback.presentation);
  f.video.readyState=4;f.video.paused=false;f.handlers.playing();await present(f);
  assert.equal(f.c.activePlayback.episode,3);
  assert.equal(f.canvas.classList.contains('is-visible'),false);
});
test('frame buffers are bounded and preserve portrait/landscape proportions when the viewport changes',()=>{
  const f=fixture({engine:'range'}),item=f.c.feedItems[0];
  for(const [width,height] of [[2160,3840],[3840,2160]]){
    f.c.clearLastPlaybackFrame();f.video.videoWidth=width;f.video.videoHeight=height;
    assert.equal(f.c.captureLastPlaybackFrame(item),true);
    assert.ok(f.canvas.width*f.canvas.height<=921600);
    for(const [boxWidth,boxHeight] of [[1400,900],[1920,1080],[960,540]]){
      f.bounds.width=boxWidth;f.bounds.height=boxHeight;f.c.layoutLastPlaybackFrame();
      const displayWidth=parseFloat(f.canvas.style.width)/100*boxWidth;
      const displayHeight=parseFloat(f.canvas.style.height)/100*boxHeight;
      assert.ok(Math.abs(displayWidth/displayHeight-width/height)<.001);
      assert.ok(displayWidth<=boxWidth+.01&&displayHeight<=boxHeight+.01);
    }
  }
});
test('another drama, account or MPV switch cannot reuse a held frame',()=>{
  for(const change of ['drama','account','mpv']){
    const f=fixture({engine:change==='mpv'?'mpv':'range',native:change==='mpv'});f.video.src='/media/current.mp4';f.c.playFeedItem(0,2,0);
    if(change !== 'mpv') assert.equal(f.canvas.classList.contains('is-visible'),true);
    if(change==='drama')f.c.feedItems=[{series_id:'other',vid_list:['111']}];
    else if(change==='account')f.c.accountEpoch++;
    else f.c.engine='mpv';
    f.c.playFeedItem(0,1,0);
    assert.equal(f.canvas.classList.contains('is-visible'),false);
    assert.equal(f.canvas.width*f.canvas.height,0);
  }
});
test('first start and a different drama keep the loading poster, including after a previous same-drama transition',async()=>{
  for(const type of ['first','different']){
    const f=fixture();f.gate.resolve();f.hero.classList.add('is-episode-transition','is-starting-video');
    if(type==='first')f.c.activePlayback=null;
    else f.c.feedItems=[{series_id:'9002',vid_list:['111'],episode_count:1}];
    f.c.playFeedItem(0,1,0);
    assert.equal(f.hero.classList.contains('is-episode-transition'),false);
    assert.equal(f.hero.classList.contains('is-starting-video'),false);
    f.paint();f.paint();await tick();await tick();
    assert.equal(f.video.src,'/media/next.mp4');
  }
});
test('cancel or leave before cover paint never resets or binds a stale source',async()=>{
  for(const type of ['abort','generation','background']){
    const f=fixture();f.c.playFeedItem(0,2,0);
    if(type==='abort')f.c.playbackInfoRequest.abort();
    else if(type==='generation')f.c.feedGeneration++;
    else f.c.applicationInBackground=true;
    f.paint();f.paint();await tick();await tick();
    assert.ok(!f.calls.includes('load'));assert.ok(!f.calls.includes('source'));
    assert.equal(f.frames.size,0);
  }
});
test('starting video is painted under the cover before the cover and its one loading panel are released',async()=>{
  const f=fixture();f.gate.resolve();f.c.playFeedItem(0,2,0);f.paint();f.paint();await tick();await tick();
  const playback=f.c.activePlayback;playback.started=true;playback.stableSince=Date.now();f.video.paused=false;
  f.c.finishPlaybackPreparation(playback);
  assert.equal(f.hero.classList.contains('is-starting-video'),true);
  f.paint();await tick();assert.equal(f.hero.classList.contains('is-preparing-video'),true);
  f.paint();await tick();
  assert.equal(f.hero.classList.contains('is-preparing-video'),false);
  assert.equal(f.hero.classList.contains('is-episode-transition'),false);
  assert.equal(f.hero.classList.contains('is-starting-video'),false);
});
test('pause, buffering, or a superseding switch keeps its cover despite an older playing event',async()=>{
  for(const type of ['pause','waiting','next']){
    const f=fixture();f.gate.resolve();f.c.playFeedItem(0,2,0);f.paint();f.paint();await tick();await tick();
    const playback=f.c.activePlayback;playback.started=true;playback.stableSince=Date.now();f.video.paused=false;
    f.c.finishPlaybackPreparation(playback);
    if(type==='pause')f.video.paused=true;
    else if(type==='waiting'){f.handlers.waiting();f.video.readyState=2;}
    else {f.c.playFeedItem(0,3,0);}
    f.paint();f.paint();await tick();
    assert.equal(f.hero.classList.contains('is-preparing-video'),true);
  }
});

async function prepared(options){
  const f=fixture(options);f.gate.resolve();f.c.playFeedItem(0,2,0);
  f.paint();f.paint();await tick();await tick();f.video.paused=false;f.video.currentTime=0;
  return f;
}
async function present(f){f.paint();f.paint();await tick();f.paint();await tick();}
test('webOS rewritten media identity releases the loading cover and held audio',async()=>{
  const f=await prepared();
  const base='http://127.0.0.1:7655',path='/minireel-proxy/media/0123456789abcdef01234567.mp4';
  f.c.window={HongguoWebOS:{sameMediaSource:(actual,expected)=>actual===base+expected}};
  f.c.activePlayback.presentation.source=path;
  f.video.src=base+path;
  f.handlers.playing();await present(f);
  assert.equal(f.hero.classList.contains('is-preparing-video'),false);
  assert.equal(f.video.muted,false);
  assert.equal(f.c.activePlayback.started,true);
});
test('webOS source comparison still rejects a stale episode or a foreign host',async()=>{
  for(const actual of ['http://127.0.0.1:7655/minireel-proxy/media/other.mp4','http://example.com/minireel-proxy/media/current.mp4']){
    const f=await prepared();
    f.c.window={HongguoWebOS:{sameMediaSource:(actual,expected)=>actual==='http://127.0.0.1:7655'+expected}};
    f.c.activePlayback.presentation.source='/minireel-proxy/media/current.mp4';
    f.video.src=actual;
    f.handlers.playing();await present(f);
    assert.equal(f.hero.classList.contains('is-preparing-video'),true);
    assert.equal(f.video.muted,true);
  }
});
test('history seeking between playing and cover paint retries without another playing event',async()=>{
  const f=await prepared();f.handlers.playing();f.paint();
  f.video.seeking=true;f.handlers.seeking();f.paint();await tick();
  assert.equal(f.hero.classList.contains('is-preparing-video'),true);assert.equal(f.video.muted,true);
  f.video.currentTime=39;f.video.seeking=false;f.handlers.seeked();
  await present(f);
  assert.equal(f.hero.classList.contains('is-preparing-video'),false);assert.equal(f.video.muted,false);
  assert.equal(f.c.playbackTiming.length,1);assert.equal(f.c.activePlayback.episode,2);
});
test('waiting interrupted presentation recovers through current-source progress without playing or canplay',async()=>{
  const f=await prepared();f.handlers.playing();f.paint();f.handlers.waiting();f.paint();await tick();
  assert.equal(f.hero.classList.contains('is-preparing-video'),true);
  f.video.currentTime=.25;f.handlers.timeupdate();await present(f);
  assert.equal(f.hero.classList.contains('is-preparing-video'),false);assert.equal(f.video.muted,false);
});
test('advancing media can recover a missing playing event without recording the next episode before it starts',async()=>{
  const f=await prepared();assert.equal(f.c.activePlayback.started,false);
  f.video.currentTime=.25;f.handlers.timeupdate();await present(f);await f.c.libraryQueue;
  assert.equal(f.hero.classList.contains('is-preparing-video'),false);assert.equal(f.video.muted,false);
  assert.equal(f.c.activePlayback.started,true);assert.equal(f.c.playbackTiming.length,1);
  assert.equal(f.c.libraryData.entries[0].episode,2);
});
test('a native rendered frame can reveal before playing arrives without writing history early',async()=>{
  const f=await prepared(),writesBefore=f.writes.length;assert.equal(f.c.activePlayback.started,false);
  f.handlers.nativeframe();await present(f);
  assert.equal(f.hero.classList.contains('is-preparing-video'),false);
  assert.equal(f.video.muted,false);
  assert.equal(f.c.activePlayback.started,false);
  assert.equal(f.writes.length,writesBefore);
});
test('early canplay and audio-only/no-video data cannot remove the cover or restore sound',async()=>{
  const f=await prepared();f.handlers.canplay();await present(f);
  assert.equal(f.hero.classList.contains('is-preparing-video'),true);assert.equal(f.video.muted,true);
  f.video.videoWidth=0;f.video.videoHeight=0;f.handlers.playing();f.video.currentTime=.25;f.handlers.timeupdate();await present(f);
  assert.equal(f.hero.classList.contains('is-preparing-video'),true);assert.equal(f.video.muted,true);
  f.video.videoWidth=720;f.video.videoHeight=1280;f.handlers.loadeddata();await present(f);
  assert.equal(f.hero.classList.contains('is-preparing-video'),false);assert.equal(f.video.muted,false);
});
test('MPV can reveal on early real progress while frame-only and idle signals retain the cover',async()=>{
  const f=await prepared({engine:'mpv',native:true});
  f.hero.classList.add('is-episode-cover');
  f.handlers.nativeframe({coreIdle:true});f.handlers.playing();await present(f);
  assert.equal(f.hero.classList.contains('is-preparing-video'),true);
  assert.equal(f.video.muted,true);
  f.video.currentTime=.033;f.handlers.timeupdate();await present(f);
  assert.equal(f.hero.classList.contains('is-preparing-video'),true,'idle output must remain covered');
  f.handlers.nativeoutputstate({coreIdle:false});await present(f);
  // Keep MPV's compositor boundary even when progress arrives before 500ms.
  assert.equal(f.hero.classList.contains('is-preparing-video'),true);
  const reveal=f.timers.find(t=>t.delay===32);
  assert.ok(reveal);
  reveal.fn();f.paint();await tick();
  assert.equal(f.hero.classList.contains('is-preparing-video'),false);
  assert.equal(f.video.muted,false);
});
test('early MPV progress still cannot reveal a hidden, failed or superseded target',async()=>{
  for(const guard of ['background','hidden','source','error','next']) {
    const f=await prepared({engine:'mpv',native:true});
    f.handlers.nativeframe({coreIdle:false});f.handlers.playing();
    if(guard==='background')f.c.applicationInBackground=true;
    else if(guard==='hidden')f.document.hidden=true;
    else if(guard==='source')f.video.src='/other.mp4';
    else if(guard==='error')f.handlers.error();
    else {f.c.playFeedItem(0,3,0);await settlePlayback(f);}
    f.video.currentTime=.033;f.handlers.timeupdate();await present(f);
    assert.equal(f.hero.classList.contains('is-preparing-video'),true,guard);
    assert.equal(f.video.muted,true,guard);
  }
});
test('a paused MPV target keeps its static-frame path without needing an early progress sample',async()=>{
  const f=await prepared({engine:'mpv',native:true});
  f.hero.classList.add('is-episode-cover');f.video.paused=true;
  f.handlers.nativeframe({coreIdle:false});f.handlers.pause();await present(f);
  const reveal=f.timers.find(t=>t.delay===32);
  assert.ok(reveal);reveal.fn();f.paint();await tick();
  assert.equal(f.hero.classList.contains('is-preparing-video'),false);
  assert.equal(f.video.currentTime,0);
  assert.equal(f.video.paused,true);
  assert.equal(f.c.activePlayback.started,false);
});
test('sound is restored only after the cover and loading removal receive a paint',async()=>{
  const f=await prepared();f.handlers.playing();
  assert.equal(f.video.muted,true);f.paint();await tick();assert.equal(f.video.muted,true);
  f.paint();await tick();assert.equal(f.hero.classList.contains('is-preparing-video'),false);
  assert.equal(f.calls.at(-1),'status:');assert.equal(f.video.muted,true);
  f.paint();await tick();assert.equal(f.video.muted,false);assert.equal(f.video.volume,.75);
  assert.equal(f.c.playbackAudioHold,null);
});
test('Linux restores transition audio when the final paint callback is delayed',async()=>{
  const f=await prepared({platform:'linux'});f.handlers.playing();f.paint();f.paint();await tick();
  assert.equal(f.hero.classList.contains('is-preparing-video'),false);
  assert.equal(f.video.muted,true);
  const restore=f.timers.find(t=>t.delay===250);assert.ok(restore);
  f.video.currentTime=2;f.handlers.timeupdate();
  assert.equal(f.video.muted,true);
  restore.fn();
  assert.equal(f.video.muted,false);assert.equal(f.video.volume,.75);
  assert.equal(f.c.playbackAudioHold,null);
  assert.equal(f.c.activePlayback.presentation.audioPending,false);
  assert.equal(f.frames.size,0,'the fallback cancels the delayed paint callback');
});
test('Linux audio recovery retains user mute, zero volume and choices made during the transition',async()=>{
  for(const [muted,volume] of [[true,.75],[false,0],[false,.25]]) {
    const f=await prepared({platform:'linux'});f.c.setPlaybackMuted(true);
    f.handlers.playing();f.paint();f.paint();await tick();
    f.c.setPlaybackMuted(muted);f.video.volume=volume;
    f.timers.find(t=>t.delay===250).fn();
    assert.equal(f.video.muted,muted);assert.equal(f.video.volume,volume);
  }
});
test('Linux audio recovery cannot unmute interrupted, covered or superseded playback',async()=>{
  for(const guard of ['pause','background','hidden-window','owner','source','error','cover','next','waiting','seeking','page','not-ready','ended','presentation']) {
    const f=await prepared({platform:'linux'});f.handlers.playing();f.paint();f.paint();await tick();
    const restore=f.timers.find(t=>t.delay===250);assert.ok(restore);
    if(guard==='pause'){f.video.paused=true;f.handlers.pause();}
    else if(guard==='background')f.c.applicationInBackground=true;
    else if(guard==='hidden-window')f.c.window.HongguoDesktop.background=true;
    else if(guard==='owner')f.c.accountEpoch++;
    else if(guard==='source')f.video.src='/other.mp4';
    else if(guard==='error')f.handlers.error();
    else if(guard==='cover')f.hero.classList.add('is-preparing-video');
    else if(guard==='next')f.c.playFeedItem(0,3,0);
    else if(guard==='waiting')f.handlers.waiting();
    else if(guard==='seeking'){f.video.seeking=true;f.handlers.seeking();}
    else if(guard==='page')f.c.isPlaybackPage=()=>false;
    else if(guard==='not-ready')f.video.readyState=1;
    else if(guard==='ended')f.video.ended=true;
    else f.c.bindPlaybackPresentation(f.c.activePlayback,f.video.src);
    restore.fn();assert.equal(f.video.muted,true,guard);
  }
});
test('Linux paint and timeout arrivals restore audio once and cannot release a later hold',async()=>{
  for(const first of ['frame','timeout']) {
    const f=await prepared({platform:'linux'});f.handlers.playing();f.paint();f.paint();await tick();
    const restore=f.timers.find(t=>t.delay===250);assert.ok(restore);
    const lateFrame=[...f.frames.values()];
    f.c.clearTimeout=id=>{f.timers[id-1].cancelled=true;};
    if(first==='frame')f.paint();else restore.fn();
    assert.equal(f.video.muted,false);
    assert.equal(restore.cancelled,true);
    f.c.holdPlaybackAudio(f.c.feedGeneration);
    if(first==='frame')restore.fn();else lateFrame.forEach(fn=>fn());
    assert.equal(f.video.muted,true);
  }
});
test('an interrupted Linux recovery cannot clear the pending recovery after buffering resumes',async()=>{
  const f=await prepared({platform:'linux'});f.handlers.playing();f.paint();f.paint();await tick();
  const old=f.timers.find(t=>t.delay===250);f.handlers.waiting();
  f.video.currentTime=.25;f.handlers.timeupdate();
  const current=f.timers.filter(t=>t.delay===250).at(-1);
  assert.notEqual(current,old);
  old.fn();
  assert.equal(f.video.muted,true);assert.equal(f.c.activePlayback.presentation.audioPending,true);
  current.fn();
  assert.equal(f.video.muted,false);assert.equal(f.c.activePlayback.presentation.audioPending,false);
});
test('Windows, macOS, Android, webOS and browser previews keep paint-only audio recovery',async()=>{
  for(const options of [{platform:'windows'},{platform:'darwin'},{platform:'preview'},
      {native:true},{engine:'mpv',native:true},{webos:true},{}]) {
    const f=await prepared(options);f.handlers.playing();
    if(options.engine==='mpv'){f.handlers.nativeframe({coreIdle:false});f.video.currentTime=.033;f.handlers.timeupdate();}
    assert.equal(f.timers.some(t=>t.delay===200),false,JSON.stringify(options));
    f.paint();f.paint();await tick();
    assert.equal(f.hero.classList.contains('is-preparing-video'),false);
    assert.equal(f.video.muted,true);
    assert.equal(f.timers.some(t=>t.delay===250),false,JSON.stringify(options));
    f.paint();await tick();assert.equal(f.video.muted,false);
  }
});
test('Linux completes cover removal and restores audio when waitForPlaybackPaint rAF is stalled',async()=>{
  for(const stalledAt of ['first-frame','second-frame']) {
    const f=await prepared({platform:'linux'});
    f.handlers.playing();
    assert.equal(f.hero.classList.contains('is-preparing-video'),true);
    assert.equal(f.video.muted,true);
    const paintFallback=f.timers.filter(t=>t.delay===200).at(-1);
    assert.ok(paintFallback,stalledAt);
    if(stalledAt==='second-frame')f.paint();
    assert.equal(f.hero.classList.contains('is-preparing-video'),true,stalledAt);
    paintFallback.fn();
    await tick();
    assert.equal(f.frames.size,1,'fallback cancels stalled paint rAF before releasePresentedAudio schedules its own');
    assert.equal(f.hero.classList.contains('is-preparing-video'),false,stalledAt);
    const audioRestore=f.timers.filter(t=>t.delay===250).at(-1);
    assert.ok(audioRestore,stalledAt);
    audioRestore.fn();
    assert.equal(f.video.muted,false,stalledAt);
    assert.equal(f.c.playbackAudioHold,null,stalledAt);
  }
});
test('Linux waitForPlaybackPaint fallback respects background and cancels when rAF completes normally',async()=>{
  const f1=await prepared({platform:'linux'});
  const cancelled=[];
  f1.c.clearTimeout=id=>{cancelled.push(id);};
  f1.handlers.playing();
  const paintTimerIndex=f1.timers.length;
  assert.equal(f1.timers[paintTimerIndex-1].delay,200);
  f1.paint();f1.paint();await tick();
  assert.equal(cancelled.includes(paintTimerIndex),true);
  assert.equal(f1.hero.classList.contains('is-preparing-video'),false);

  const f2=await prepared({platform:'linux'});
  f2.handlers.playing();
  const stalled=f2.timers.filter(t=>t.delay===200).at(-1);
  f2.c.window.HongguoDesktop.background=true;
  stalled.fn();
  await tick();
  assert.equal(f2.hero.classList.contains('is-preparing-video'),true);
  assert.equal(f2.video.muted,true);
  assert.equal(f2.c.activePlayback.presentation.pending,false);
});
test('temporary audio hold preserves prior mute and in-transition user choices without changing volume',async()=>{
  for(const initial of [false,true]){
    const f=fixture();f.video.muted=initial;f.gate.resolve();f.c.playFeedItem(0,2,0);
    f.paint();f.paint();await tick();await tick();f.video.paused=false;f.handlers.playing();await present(f);
    assert.equal(f.video.muted,initial);assert.equal(f.video.volume,.75);
  }
  const f=await prepared();f.c.setPlaybackMuted(true);f.handlers.playing();await present(f);assert.equal(f.video.muted,true);
  f.c.holdPlaybackAudio(f.c.feedGeneration);f.c.setPlaybackMuted(false);assert.equal(f.video.muted,true);
  f.c.finishPlaybackPreparation(f.c.activePlayback);f.paint();await tick();assert.equal(f.video.muted,false);assert.equal(f.video.volume,.75);
});
test('stale picture and sound callbacks cannot affect a rapid newer switch',async()=>{
  for(const stage of ['cover','sound']){
    const f=await prepared();f.handlers.playing();const old=f.c.activePlayback;
    if(stage==='sound'){f.paint();f.paint();await tick();}
    f.c.playFeedItem(0,3,0);f.paint();f.paint();await tick();await tick();
    assert.equal(f.c.activePlayback.episode,3);assert.equal(f.hero.classList.contains('is-preparing-video'),true);
    assert.equal(f.video.muted,true);f.c.releasePlaybackAudio(old);assert.equal(f.video.muted,true);
    f.video.paused=false;f.handlers.playing();await present(f);assert.equal(f.video.muted,false);
  }
});
test('pause, background, account changes, source replacement and failure prevent late reveal/unmute',async()=>{
  for(const guard of ['pause','background','hidden','owner','source','error']){
    const f=await prepared();f.handlers.playing();f.paint();
    if(guard==='pause'){f.video.paused=true;f.handlers.pause();}
    else if(guard==='background')f.c.applicationInBackground=true;
    else if(guard==='hidden')f.c.document.hidden=true;
    else if(guard==='owner')f.c.accountEpoch++;
    else if(guard==='source')f.video.src='/other.mp4';
    else f.handlers.error();
    f.paint();await tick();f.video.currentTime=.25;f.handlers.timeupdate();f.handlers.canplay();await present(f);
    assert.equal(f.hero.classList.contains('is-preparing-video'),true,guard);assert.equal(f.video.muted,true,guard);
  }
});
test('sound restore interrupted after cover removal is retried after buffering resumes',async()=>{
  const f=await prepared();f.handlers.playing();f.paint();f.paint();await tick();
  f.handlers.waiting();f.video.readyState=2;f.paint();await tick();assert.equal(f.video.muted,true);
  f.video.currentTime=.25;f.handlers.timeupdate();f.paint();await tick();assert.equal(f.video.muted,false);
});
test('ordinary playback buffering keeps the picture and does not reenter a transition audio hold',async()=>{
  const f=await prepared();f.handlers.playing();await present(f);f.handlers.waiting();
  assert.equal(f.hero.classList.contains('is-preparing-video'),false);assert.equal(f.video.muted,false);
  assert.equal(f.c.playbackAudioHold,null);f.video.currentTime=.25;f.handlers.timeupdate();
  assert.equal(f.calls.at(-1),'status:');assert.equal(f.video.muted,false);
});
test('rebinding quality invalidates old presentation callbacks; paused exit restores user mute safely',async()=>{
  const f=await prepared();f.handlers.playing();f.paint();
  f.c.bindPlaybackPresentation(f.c.activePlayback,'/new-quality.mp4');f.video.src='/new-quality.mp4';
  f.paint();await tick();assert.equal(f.hero.classList.contains('is-preparing-video'),true);
  f.handlers.playing();await present(f);assert.equal(f.hero.classList.contains('is-preparing-video'),false);
  f.c.holdPlaybackAudio(f.c.feedGeneration);f.video.paused=true;f.c.releasePlaybackAudio();
  assert.equal(f.video.muted,false);assert.equal(f.video.volume,.75);assert.equal(f.c.playbackAudioHold,null);
});

for (const engine of ['standard', 'mpv', 'range']) {
  test(engine + ' retains the foreground preparation error and clears it on retry without adding recovery', async () => {
    const error = Object.assign(new Error('private upstream URL'), {code:'VIDEO_MODEL_EMPTY',stage:'multi_video_model',status:502,
      preparation:{http_status:200,response_bytes:0,attempt:6,elapsed_ms:1400}});
    const f=fixture({engine,sourceReplies:[error,null]});
    f.c.window={HongguoPlaybackRecovery:require('../core/cmd/hongguotv/ui/playback-recovery')};
    f.gate.resolve(); f.c.playFeedItem(0,2,0); await settlePlayback(f,30);
    assert.equal(f.resolverURLs.length,1,'diagnostics must never add a retry');
    assert.equal(f.c.activePlayback.preparationError.attempt,6);
    assert(f.calls.includes('status:播放信息暂时获取失败，请稍后重试 · 错误码：VIDEO_MODEL_EMPTY'));
    f.c.playFeedItem(0,2,0); await settlePlayback(f,30);
    assert.equal(f.c.activePlayback.preparationError,undefined);
    assert.equal(f.video.src,'/media/next.mp4');
  });
}
test('preparation messages cannot attach late errors to another generation or account', () => {
  const f=fixture(); f.c.window={HongguoPlaybackRecovery:require('../core/cmd/hongguotv/ui/playback-recovery')};
  const error={code:'VIDEO_MODEL_EMPTY',stage:'multi_video_model',preparation:{http_status:200,response_bytes:0}};
  const old=f.c.activePlayback;
  for(const change of ['generation','account','playback']) {
    f.c.activePlayback=old; f.c.feedGeneration=old.generation; f.c.accountEpoch=old.owner;
    if(change==='generation') f.c.feedGeneration++;
    if(change==='account') f.c.accountEpoch++;
    if(change==='playback') f.c.activePlayback={...old};
    assert.equal(f.c.preparationFailureMessage(old,error),'暂时无法播放这集');
    assert.equal(old.preparationError,undefined);
  }
});

test('creator albums use per-upload IDs and type 1001 for first play, manual switches, auto-next and reverse selection',async()=>{
  for(const automatic of [false,true]) {
    const f=fixture();f.gate.resolve();
    const albumID='7699818221737610265';
    const card={series_id:albumID,title:'合集测试',content_type:'1003',episode_count:3,vid:'stale-preview'};
    const detail={...card,vid:'7699812380099742744',vid_list:['7699812380099742744','7699818218021473342','7699812379890027544']};
    f.c.feedItems=[card];f.c.activePlayback=null;
    let details=0;f.c.getDetail=async()=>{details++;return detail;};f.c.firstVid=x=>x.vid||x.vid_list[0];
    vm.runInContext(source.match(/  function playbackContentType\([^]*?\n  \}/)[0],f.c);
    for(const episode of [1,2,3,1]) {
      const old=f.c.activePlayback;if(old){old.started=true;old.completed=automatic;}
      f.c.playFeedItem(0,episode,0,automatic&&old?old:null);await settlePlayback(f,30);
      assert.equal(f.c.activePlayback.vid,detail.vid_list[episode-1]);
      assert.equal(f.c.activePlayback.item.series_id,albumID);assert.equal(f.c.activePlayback.item.content_type,'1003');
      const q=new URL('http://fixture'+f.resolverURLs.at(-1)).searchParams;
      assert.equal(q.get('vid'),detail.vid_list[episode-1]);assert.equal(q.get('content_type'),'1001');
    }
    assert.equal(details,4,'even a first-episode preview must load the complete album directory');
  }
});

test('Android HTML5 exact full successor holds readable old frame, never the target cover, until deadline',async()=>{
  const f=fixture({engine:'range',platform:'android'});f.gate.resolve();await readyFullEpisode(f);readyPreview(f);
  f.video.src='/media/old.mp4';f.c.playFeedItem(0,2,0);
  assert.equal(f.hero.classList.contains('is-prepared-transition-hold'),true);
  assert.equal(f.hero.classList.contains('is-prepared-mpv-hold'),false);
  assert.equal(f.canvas.classList.contains('is-visible'),true);
  assert.equal(f.hero.classList.contains('is-episode-cover'),true); // still decoded for fallback
  await settlePlayback(f);
  f.timers[f.hero.__preparedTransitionHold.timer-1].fn();
  assert.equal(f.hero.classList.contains('is-prepared-transition-hold'),false);
  assert.equal(f.hero.classList.contains('is-episode-cover'),true);
});
test('HTML5 pending target, unreadable frame and webOS never defer cover',async()=>{
  for(const options of [{pending:true},{captureFailure:true},{webos:true}]){
    const f=fixture({engine:'range',platform:'android',...options});f.gate.resolve();
    await readyFullEpisode(f,{pending:!!options.pending});readyPreview(f);
    f.video.src='/media/old.mp4';f.c.playFeedItem(0,2,0);
    assert.equal(f.hero.classList.contains('is-prepared-transition-hold'),false);
  }
});
test('MPV preview only defers the artwork after exact prepared target and native eligibility; refusal restores immediately',async()=>{
  for(const allowed of [true,false]){
    const f=fixture({engine:'mpv',native:true,inPlace:false,platform:'android'});f.gate.resolve();
    await readyFullEpisode(f);readyPreview(f);
    f.c.window.HongguoNativePlaybackAdapter={canPreviewPreparedHardwareReplace(data){
      assert.equal(data.path,'/media/complete.mp4');return allowed;
    }};
    f.video.src='/media/old.mp4';f.c.playFeedItem(0,2,0);
    assert.equal(f.hero.classList.contains('is-prepared-mpv-hold'),allowed);
    assert.equal(f.hero.classList.contains('is-prepared-transition-hold'),allowed);
    assert.equal(f.hero.classList.contains('is-episode-cover'),true);
    if(allowed){
      f.handlers.nativepreparedtransitionfallback();
      assert.equal(f.hero.classList.contains('is-prepared-transition-hold'),false);
      assert.equal(f.hero.classList.contains('is-prepared-mpv-hold'),false);
      assert.equal(f.hero.classList.contains('is-episode-cover'),true);
    }
  }
});
test('MPV prepared cover watchdog and superseded generation restore normal protection',async()=>{
  const f=fixture({engine:'mpv',native:true,inPlace:false,platform:'android'});f.gate.resolve();
  await readyFullEpisode(f);readyPreview(f);
  f.c.window.HongguoNativePlaybackAdapter={canPreviewPreparedHardwareReplace:()=>true};
  f.video.src='/media/old.mp4';f.c.playFeedItem(0,2,0);
  assert.equal(f.hero.classList.contains('is-prepared-transition-hold'),true);
  f.timers.find(x=>x.delay===500).fn();
  assert.equal(f.hero.classList.contains('is-prepared-transition-hold'),false);
  assert.equal(f.hero.classList.contains('is-episode-cover'),true);
  f.c.clearEpisodeCover();
  assert.equal(f.hero.classList.contains('is-prepared-mpv-hold'),false);
});
