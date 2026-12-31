const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs');
const {create:createPager}=require('../core/cmd/hongguotv/ui/pagination.js');
const {create:createImages}=require('../core/cmd/hongguotv/ui/list-images.js');

test('long pager parks and rebuilds without dropping earlier rows, cursor or continuing pagination',async()=>{
  let requests=0, rendered=[];
  const p=createPager({request:async q=>{requests++;const start=+q.offset||0;return {items:Array.from({length:20},(_,i)=>({series_id:String(start+i+1)})),next_offset:start+20,has_more:true};},render:(rows,append)=>{rendered=append?rendered.concat(rows):rows.slice();}});
  await p.reset({channel:'45'});for(let i=1;i<300;i++)await p.load();
  assert.equal(p.items.length,6000);assert.equal(p.cursor.offset,6000);assert.equal(rendered.length,6000);
  assert.equal(p.park(),true);rendered=[];assert.equal(p.items.length,6000);assert.equal(p.rebuild(),true);
  assert.equal(requests,300);assert.equal(rendered[0].series_id,'1');assert.equal(rendered.at(-1).series_id,'6000');
  await p.load();assert.equal(rendered.at(-1).series_id,'6020');assert.equal(requests,301);
});

test('release abandons comments and discards even late results from a retired session',async()=>{
  let complete;const p=createPager({request:()=>new Promise(resolve=>{complete=resolve;}),render:()=>assert.fail('retired reply rendered')});
  const pending=p.reset({vid:'456'});await Promise.resolve();p.release();complete({items:[{series_id:'1'}],has_more:true,next_offset:1});await pending;
  assert.equal(p.items.length,0);assert.equal(Object.keys(p.seen).length,0);assert.deepEqual(p.cursor,{});assert.equal(p.hasMore(),false);
});

test('legacy image window bounds actual loaded artwork and geometry reads while retaining all 6000 rows',()=>{
  let scroll=0, reads=0, visible=true, queued=null, loads=0;
  const imgs=Array.from({length:6000},(_,i)=>{
    const attrs={};return {getAttribute:k=>Object.hasOwn(attrs,k)?attrs[k]:null,setAttribute:(k,v)=>{attrs[k]=v;},removeAttribute:k=>{delete attrs[k];},classList:{add(){}},getBoundingClientRect:()=>{reads++;const top=Math.floor(i/6)*160-scroll;return {top,bottom:top+140,width:90,height:140};}};
  });
  const container={getClientRects:()=>visible?[{}]:[],querySelectorAll:()=>imgs};
  const manager=createImages({containers:()=>[container],bounds:()=>({top:0,bottom:540}),defer:fn=>{queued=fn;return 1;},cancel:()=>{queued=null;},load:(image,src)=>{loads++;image.setAttribute('src',src);}});
  imgs.forEach((img,i)=>manager.register(img,'poster:'+i));assert.equal(loads,0);queued();
  const active=()=>imgs.filter(img=>img.getAttribute('src')).length;
  assert.ok(active()>0&&active()<75);assert.ok(reads<100);
  reads=0;scroll=160*500;manager.refresh();assert.ok(active()>0&&active()<75);assert.ok(reads<100);assert.equal(imgs[0].getAttribute('src'),null);assert.ok(imgs[3000].getAttribute('src'));
  visible=false;manager.refresh();assert.equal(active(),0);assert.equal(imgs.length,6000);
  visible=true;manager.refresh();assert.ok(imgs[3000].getAttribute('src'));assert.ok(active()<75);
});

test('MPV idle retirement is called by explicit page departure only and checks stop fence/pending successor',()=>{
  const app=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'),'utf8');
  const native=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/native-player.js'),'utf8');
  const mpv=fs.readFileSync(require.resolve('../android/app/src/mpv/java/rocks/aston/hongguotv/MpvPlayerBridge.java'),'utf8');
  assert.equal((app.match(/adapter\.retireIdlePlayer\(\)/g)||[]).length,1);
  assert.match(native,/fixedNative && !state\.source && bridge\.retireIdlePlayer/);
  assert.match(mpv,/if \(!constrainedMemory\) return;[\s\S]*?retireIdleRequested = true/);
  assert.match(mpv,/!retireIdleRequested \|\| destroyed \|\| stopFence\.isActive\(\) \|\| session != null \|\|\s*transition\.hasPendingSession\(\) \|\| !playerQuiescent/);
  assert.match(mpv,/else playerQuiescent = true;\s*retireIdleIfReady\(\);\s*installPendingSessionIfReady\(\)/);
  assert.match(mpv,/private void requestPlay\([^\n]+\) \{\s*retireIdleRequested = false/);
});
