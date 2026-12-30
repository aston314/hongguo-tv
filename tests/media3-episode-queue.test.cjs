'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const prefetch=require('../core/cmd/hongguotv/ui/episode-prefetch');
const app=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};

function fixture(options={}){
  const calls=[],history=[],appends=[],head=options.head;
  const adapter={
    primaryPlayback:()=>options.primary!==false,
    queueNext(data,callbacks){appends.push({data,callbacks});return true},
    cancelQueuedNext(){calls.push('cancel-queue')},
    advanceQueuedNext(){calls.push('advance-queue');return options.manualReady!==false}
  };
  const p={item:{series_id:'123',vid_list:Array.from({length:options.episodes||5},(_,i)=>String((i+1)*111)),content_type:'1004'},
    vid:'111',episode:1,generation:1,owner:2,started:true,completed:false,stableSince:1,presentation:{}};
  const c=vm.createContext({
    Promise,Number,Object,Math,Date,AbortController,androidShell:options.android!==false,
    window:{HongguoNativePlaybackAdapter:adapter},activePlayback:p,
    media3EpisodeQueue:null,accountEpoch:2,feedGeneration:1,continuationGeneration:0,
    feedIndex:0,playbackRequest:null,playbackQuality:'',playbackQualities:[],qualityPrevious:null,
    playbackPreferences:{quality:options.preferredQuality||""},uiText:(key,defaultText,params)=>[key,params],showNotice:notice=>calls.push(["notice",notice]),
    seasonSwitchRequest:null,applicationInBackground:false,portraitBackdrop:null,
    applicationHidden:()=>false,isPlaybackPage:()=>true,
    fetch:async(url,settings)=>{calls.push(['HEAD',url,settings]);return head?head.promise:{ok:options.evicted!==true}},
    changeLibrary(change){history.push(change);return options.historyGate?options.historyGate.promise:Promise.resolve(true)},
    basicDrama:item=>item,interruptPlaybackPresentation(){calls.push('interrupt-presentation')},
    resetNextSeasonHint(){calls.push('reset-season')},clearRangeStallTimer(){},resetDanmaku(){calls.push('reset-danmaku')},
    bindPlaybackPresentation(p,source){p.presentation={source,rendered:false}},
    setFeatured(item,waiting,kind){calls.push(['featured',item.start_episode,kind])},
    updateDetailProgress(){},updateSeriesRows(){},updatePlaybackControls(){},
    playFeedItem(){throw Error('a valid native handoff must not restart playback')}
  });
  vm.runInContext(app.slice(app.indexOf('  function cancelMedia3EpisodeQueue('),app.indexOf('  function maybePrefetchNextEpisode(')),c);
  let resolves=0;
  c.episodePrefetch=prefetch.create({
    onReady:(...args)=>c.queuePreparedMedia3Episode(...args),
    onInvalidate:info=>c.cancelMedia3EpisodeQueue(info),
    fullMaxAgeMs:60000,
    lookup:async info=>({series_id:'123',vid:String((info.episode+1)*111),episode:info.episode+1,quality:'720P',
      owner:info.owner,mode:'range',prefetch_mode:info.prefetch_mode}),
    prepare:async target=>{resolves++;return {path:'/minireel-proxy/media/'+target.vid+'.mp4',
      mode:options.resultMode||'full',quality:'720P',video_codec:'bytevc1',video_width:1080,video_height:1920}}
  });
  function info(extra={}){
    const current=c.activePlayback;
    return {item:current.item,series_id:'123',vid:current.vid,episode:current.episode,
      generation:c.feedGeneration,owner:2,quality:'720P',mode:'range',prefetch_mode:'full',
      stable_seconds:20,duration:60,position:20,started:true,active:true,...extra};
  }
  return {c,p,calls,history,appends,info,resolveCount:()=>resolves};
}

test('four native episode handoffs reuse exactly the existing prefetch, save each old completion, and wait for a real next frame',async()=>{
  const historyGate=deferred(),f=fixture({historyGate});
  for(let episode=1;episode<5;episode++){
    const old=f.c.activePlayback;
    f.c.episodePrefetch.maybe(f.info());await tick();await tick();
    const q=f.appends.at(-1);
    assert.ok(q.callbacks.accept());
    q.callbacks.transition({position:59,duration:60});
    assert.equal(f.c.activePlayback.episode,episode+1);
    assert.equal(f.c.activePlayback.vid,String((episode+1)*111));
    assert.equal(f.c.activePlayback.generation,episode+1);
    assert.equal(f.c.activePlayback.presentation.source,q.data.path);
    assert.equal(f.c.activePlayback.presentation.rendered,false);
    assert.equal(f.c.activePlayback.started,false,'queue metadata alone cannot confirm first frame');
    assert.equal(old.completed,true);
    assert.equal(f.c.media3EpisodeQueue,null);
    assert.equal(q.callbacks.accept(),false,'a duplicate transition cannot be committed');
    // Model the separate frame/playing callbacks tested by native-player-units.
    f.c.activePlayback.started=true;
  }
  assert.equal(f.resolveCount(),4,'the queue adds no resolver request');
  assert.equal(f.calls.filter(x=>Array.isArray(x)&&x[0]==='HEAD').length,4);
  assert.deepEqual(f.history.map(row=>[row.episode,row.video_id,row.position,row.completed]),[
    [1,'111',60,true],[2,'222',60,true],[3,'333',60,true],[4,'444',60,true]
  ]);
  assert.equal(f.calls.filter(x=>x==='reset-danmaku').length,4);
  historyGate.resolve(true);
});

test('queued fallback discloses actual quality and retains the saved preference',async()=>{
  const f=fixture({preferredQuality:'1080P'});f.c.episodePrefetch.maybe(f.info());await tick();await tick();
  f.appends[0].callbacks.transition({position:59,duration:60});
  assert.equal(f.c.playbackQuality,'720P');
  assert.equal(f.c.playbackPreferences.quality,'1080P');
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls.find(x=>Array.isArray(x)&&x[0]==='notice'))),['notice',['content.qualityMissing',{quality:'1080P',fallback:'720P'}]]);
});

test('manual next only uses the current successor and preserves unfinished viewing history',async()=>{
  const f=fixture();f.c.episodePrefetch.maybe(f.info());await tick();await tick();
  assert.equal(f.c.tryManualQueuedMedia3Episode(0,3,0),false);
  assert.equal(f.c.tryManualQueuedMedia3Episode(0,2,0),true);
  const q=f.appends[0];q.callbacks.transition({position:18,duration:60,completed:false});
  assert.equal(f.p.completed,false);
  assert.equal(f.c.activePlayback.episode,2);
  assert.equal(f.c.activePlayback.timing.automatic_next,false);
  assert.deepEqual(f.history.map(row=>[row.episode,row.position,row.completed]),[[1,18,false]]);
  assert.equal(f.resolveCount(),1);
});
test('manual source, quality, account, background and changed prefetch identity reject queued callbacks',async()=>{
  for(const change of [
    c=>c.activePlayback={...c.activePlayback},
    c=>c.qualityPrevious={},
    c=>c.accountEpoch++,
    c=>c.feedGeneration++,
    c=>c.applicationInBackground=true,
    c=>c.seasonSwitchRequest={}
  ]){
    const f=fixture();f.c.episodePrefetch.maybe(f.info());await tick();await tick();
    const q=f.appends[0];assert.equal(q.callbacks.accept(),true);
    change(f.c);
    assert.equal(q.callbacks.accept(),false);
    assert.equal(f.history.length,0);
  }
  const f=fixture();f.c.episodePrefetch.maybe(f.info());await tick();await tick();
  const q=f.appends[0];
  f.c.episodePrefetch.cancel();
  assert.equal(q.callbacks.accept(),false);
  assert.equal(f.c.media3EpisodeQueue,null);
  assert.ok(f.calls.includes('cancel-queue'));
});

test('evicted, unfinished, Range, non-Android and automatic playback results keep the original handoff available',async()=>{
  for(const options of [{evicted:true},{resultMode:'range'},{android:false},{primary:false}]){
    const f=fixture(options);f.c.episodePrefetch.maybe(f.info());await tick();await tick();
    assert.equal(f.appends.length,0,JSON.stringify(options));
    const handoff=f.c.episodePrefetch.consume({series_id:'123',vid:'222',episode:2,owner:2,quality:'720P',mode:'range',prefetch_mode:'full'});
    assert.ok((await handoff.promise).path,'queue rejection must not consume a usable foreground handoff');
  }
  const head=deferred(),f=fixture({head});
  f.c.episodePrefetch.maybe(f.info());await tick();
  f.c.episodePrefetch.cancel();
  head.resolve({ok:true});await tick();
  assert.equal(f.appends.length,0,'a late cache check cannot append after cancellation');
});

test('200 consecutive native queue handoffs retire the previous ownership without duplicate prefetch or recovery',async()=>{
  const f=fixture({episodes:201});
  for(let episode=1;episode<=200;episode++){
    const old=f.c.activePlayback;
    f.c.episodePrefetch.maybe(f.info());
    await tick();await tick();
    const next=f.appends.at(-1);
    assert.ok(next.callbacks.accept(),String(episode));
    next.callbacks.transition({position:59,duration:60});
    assert.equal(old.completed,true);
    assert.equal(f.c.activePlayback.episode,episode+1);
    assert.equal(f.c.activePlayback.generation,episode+1);
    assert.equal(f.c.media3EpisodeQueue,null);
    assert.equal(next.callbacks.accept(),false);
    assert.equal(f.c.activePlayback.started,false,'still requires the next frame');
    f.c.activePlayback.started=true;
    // The arrays are test logging only; production keeps one queued candidate.
    if(episode>1) assert.equal(f.appends.at(-2).callbacks.accept(),false);
  }
  assert.equal(f.resolveCount(),200);
  assert.equal(f.history.length,200);
  assert.equal(f.calls.filter(x=>Array.isArray(x)&&x[0]==='HEAD').length,200);
});
