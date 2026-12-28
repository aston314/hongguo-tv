'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict'), vm=require('node:vm'), fs=require('node:fs'), path=require('node:path');
const code=fs.readFileSync(path.join(__dirname,'webos-mse.js'),'utf8');
const first='/minireel-proxy/media/'+'a'.repeat(24)+'.mp4', next='/minireel-proxy/media/'+'b'.repeat(24)+'.mp4';
async function settle() { for(let i=0;i<12;i++) await Promise.resolve(); await new Promise(resolve=>setImmediate(resolve)); }
function fixture(fail=false) {
  let ms, writes=[], loads=0, interval, closed=[];
  class Video extends EventTarget {
    constructor(){super();this.rawTime=0;this.rawSrc='';this.paused=true;this.playbackRate=1;}
    get src(){return this.rawSrc;} set src(v){this.rawSrc=v;writes.push(v);if(v.startsWith('blob:'))queueMicrotask(()=>ms.dispatchEvent(new Event('sourceopen')));}
    get currentTime(){return this.rawTime;} set currentTime(v){this.rawTime=v;}
    get duration(){return 60;}
    setAttribute(k,v){if(k==='src')this.src=v;} removeAttribute(k){if(k==='src')this.src='';}
    load(){loads++;} pause(){this.paused=true;} play(){this.paused=false;return Promise.resolve();}
  }
  class SB extends EventTarget {
    constructor(){super();this.timestampOffset=0;this.updating=false;this.end=0;this.buffered={length:0,start:()=>0,end:()=>this.end};}
    appendBuffer(){this.updating=true;queueMicrotask(()=>{this.end=this.timestampOffset+30;this.buffered.length=1;this.updating=false;this.dispatchEvent(new Event('updateend'));});}
    remove(){queueMicrotask(()=>this.dispatchEvent(new Event('updateend')));}
  }
  class MS extends EventTarget {
    constructor(){super();this.readyState='open';ms=this;}
    addSourceBuffer(){this.sb=new SB();return this.sb;} endOfStream(){this.readyState='ended';}
    static isTypeSupported(){return true;}
  }
  const video=new Video(), window=new EventTarget();
  Object.assign(window,{HTMLMediaElement:Video,MediaSource:MS,URL:{createObjectURL:()=> 'blob:fixture',revokeObjectURL:x=>closed.push(x)},
    localStorage:{getItem:()=>null,setItem(){}},HongguoWebOS:{mediaPath:x=>x===first||x===next?x:'',sameMediaSource:(a,b)=>a===b,trackMseSource(){}},
    setTimeout,clearTimeout,setInterval:fn=>{interval=fn;return 1;},clearInterval(){},fetch:()=>fail?Promise.reject(new Error('offline')):Promise.resolve({ok:true,headers:{get:key=>({'X-Hongguo-Mime':'video/mp4; codecs="avc1.42001e"','X-Hongguo-Duration':'30','X-Hongguo-Codec-Key':'same'})[key]},arrayBuffer:()=>Promise.resolve(new ArrayBuffer(32))})});
  vm.runInNewContext(code,{window,document:{getElementById:()=>video},Event,AbortController,Promise,Date,Math,isFinite,Number,Array,Object,Error,String,parseFloat,parseInt,encodeURIComponent});
  return {window,video,writes,closed,loads:()=>loads,tick:()=>interval&&interval()};
}
test('single-video MSE appends next episode and adopts boundary without src/load reset',async()=>{
  const f=fixture(); let adopted=0;
  f.window.HongguoWebOSMSE.configure({isFullCachedPath:()=>true,getCurrentSeriesInfo:()=>({episode:1}),
    getNextCachedInfo:()=>adopted?null:{path:next,episode:2},
    onBoundary:(target,previous,advance)=>{assert.equal(target.path,next);assert.equal(previous.duration,30);advance();adopted++;return true;}});
  f.video.src=first; await f.video.play(); await settle();
  const before=f.loads(); assert.equal(f.video.duration,30);
  f.video.rawTime=21;f.tick();await settle();assert.equal(f.window.HongguoWebOSMSE.getDebugState().segmentCount,2);
  f.video.rawTime=30.1;f.tick();assert.equal(adopted,1);assert(Math.abs(f.video.currentTime-.1)<.01);assert.equal(f.loads(),before);assert.deepEqual(f.writes,['blob:fixture']);assert(f.window.HongguoWebOS.sameMediaSource('blob:fixture',next));
  f.video.removeAttribute('src');assert.deepEqual(f.closed,['blob:fixture']);
});
test('remux failure falls back to native source and releases blob',async()=>{
  const f=fixture(true);f.window.HongguoWebOSMSE.configure({isFullCachedPath:()=>true});
  f.video.src=first;await f.video.play();await settle();
  assert.deepEqual(f.writes,['blob:fixture',first]);assert.deepEqual(f.closed,['blob:fixture']);
  assert.equal(f.window.HongguoWebOSMSE.getDebugState().active,false);
});
