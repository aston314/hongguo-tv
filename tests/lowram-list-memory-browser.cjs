// Loopback-only, deterministic account fixture. Run with Node 22+ and Chrome; no real login.
const {spawn}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
const chrome=process.env.CHROME_BIN||['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(p=>fs.existsSync(p));if(!chrome)throw Error('Set CHROME_BIN to headless Chrome');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hongguo-scroll-chrome-'));
const proc=spawn(chrome,['--headless=new','--disable-gpu','--disable-dev-shm-usage','--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+dir,'--window-size=1280,720','about:blank'],{stdio:['ignore','ignore','pipe']});
let chromeLog='';proc.stderr.on('data',chunk=>{chromeLog=(chromeLog+chunk).slice(-8000);});
let ws;
const http=require('node:http'); const root=path.resolve(__dirname,'../core/cmd/hongguotv/ui');
let searchRequests=0, commentRequests=0, submitted=[];
const comments=Array.from({length:12},(_,i)=>({comment_id:String(1000+i),author:'Fixture '+i,text:i===0?'Hello [捂脸]':'Comment '+i,replies:i===0?1:0,likes:2,created:1}));
const server=http.createServer(async(req,res)=>{let p=new URL(req.url,'http://localhost').pathname;if(p.startsWith('/api/')){res.setHeader('Content-Type','application/json');let data={};
if(p==='/api/v1/account')data={logged_in:false,profiles_supported:true,profiles:[],qr_login_available:false};
if(p==='/api/v1/library')data={owner_id:'',entries:[]};
if(p==='/api/v1/lists/search') {searchRequests++;const off=Number(new URL(req.url,'http://localhost').searchParams.get('offset'))||0;
 data={items:Array.from({length:20},(_,i)=>({series_id:String(off+i+1),title:'Fixture '+(off+i+1),cover:'/fixture-poster.svg?'+(off+i+1),episode_count:1})),has_more:off<1000,next_offset:off+20};}

if(p==='/api/v1/comments'){commentRequests++;data={items:comments,total:149,has_more:true,next_cursor:String(commentRequests)};}
if(p==='/api/v1/replies')data={items:[{comment_id:'9999',author:'Reply fixture',text:'Reply [笑哭]'}],has_more:false};
if(req.method==='POST'&&p==='/api/v1/player/action'){let body='';for await(const chunk of req)body+=chunk;submitted.push(JSON.parse(body));data={};}
res.end(JSON.stringify({ok:true,data}));return;}
if(p==='/fixture-poster.svg'){res.setHeader('Content-Type','image/svg+xml');res.end('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="96"><rect width="64" height="96" fill="#369"/></svg>');return;}p=p==='/'?'/index.html':p;let f=path.join(root,p);if(!fs.existsSync(f)||!fs.statSync(f).isFile()){res.writeHead(404);res.end();return;}res.setHeader('Content-Type',p.endsWith('.js')?'application/javascript':p.endsWith('.css')?'text/css':p.endsWith('.html')?'text/html':p.endsWith('.svg')?'image/svg+xml':'application/octet-stream');
if(p==='/app.js'){let js=fs.readFileSync(f,'utf8'),end=js.lastIndexOf('}());');assert.ok(end>0);js=js.slice(0,end)+"window.__memoryFixture={enter:function(mode){activatePage(document.querySelector('.side-item[data-page='+mode+']'));},load:async function(){searchKind='keyword';searchReservationIDs={};await searchPager.reset({q:'fixture'});for(var i=1;i<30;i++) await searchPager.load();},state:function(){return {low:constrainedListMemory,items:searchPager.items.length,cursor:searchPager.cursor.offset,parked:searchPager.renderParked,dom:searchResults.children.length,loaded:searchResults.querySelectorAll('img[src]').length,focus:document.activeElement.dataset.focus,scroll:searchPage.scrollTop};},focus:function(id){goFocus(document.querySelector('[data-focus=search-result-'+id+']'));},next:function(){return searchPager.load();},leave:function(){leavePlayer();}};\n"+js.slice(end);res.end(js);return;}res.end(fs.readFileSync(f));});await new Promise(r=>server.listen(0,'127.0.0.1',r));
try{
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let page;const endpoint='http://127.0.0.1:'+server.address().port;
for(let i=0;i<300;i++){try{page=(await (await fetch('http://127.0.0.1:'+fs.readFileSync(path.join(dir,'DevToolsActivePort'),'utf8').split('\n')[0]+'/json/list')).json()).find(p=>p.type==='page');if(page)break}catch{}if(proc.exitCode!==null)break;await delay(100)}
if(!page)throw Error('Chrome DevTools did not become ready (exit='+proc.exitCode+'): '+chromeLog);
ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
let id=0;const pending=new Map();ws.onmessage=e=>{let d=JSON.parse(e.data);if(pending.has(d.id)){let [r,j]=pending.get(d.id);pending.delete(d.id);d.error?j(Error(JSON.stringify(d.error))):r(d.result)}};
const c=(method,params={})=>new Promise((r,j)=>{pending.set(++id,[r,j]);ws.send(JSON.stringify({id,method,params}))});
const ev=async expression=>{let r=await c('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value};


await c('Page.enable');
const until=async predicate=>{for(let i=0;i<80;i++){if(await ev(predicate))return;await delay(100)} assert.fail('Timed out: '+predicate+' / '+JSON.stringify(await ev('({focus:document.activeElement.dataset.focus,body:document.getElementById("account-page").innerText})')))};
const key=code=>ev('window.HongguoTV.remoteKey('+code+',false)');
const focus=()=>ev('document.activeElement.dataset.focus');
await c('Page.addScriptToEvaluateOnNewDocument',{source:"window.HongguoTVDiagnostics={isConstrainedMemory:function(){return true;},isTelevision:function(){return true;},readDevice:function(){return '{}';}};"});
for(const [width,height] of [[960,540],[1280,720],[1920,1080]]){
 searchRequests=0;
 await c('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 await c('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Linux; Android 6; Fixture TV) AppleWebKit/537.36 Chrome/45.0.0.0 Safari/537.36 HongguoTV-Android'});
 await c('Page.navigate',{url:endpoint+'/'});await until('!!window.__memoryFixture');
 await ev("window.__memoryFixture.enter('search')");await delay(200);
 await ev('window.__memoryFixture.load()');await until('window.__memoryFixture.state().items>=600');
 await ev('window.__memoryFixture.focus(301)');await delay(500);
 const before=await ev('window.__memoryFixture.state()');assert.equal(before.low,true);assert.ok(before.dom>=600);assert.ok(before.loaded>0&&before.loaded<100,JSON.stringify(before));assert.equal(before.focus,'search-result-301');
 // Real sidebar page navigation must park the previous list; rebuilding it does not refetch.
 await ev("window.__memoryFixture.enter('settings')");await until('window.__memoryFixture.state().parked');
 const hidden=await ev('window.__memoryFixture.state()');assert.equal(hidden.dom,0);assert.equal(hidden.items,before.items);assert.equal(hidden.cursor,before.cursor);
 const calls=searchRequests;await ev("window.__memoryFixture.enter('search')");await until('!window.__memoryFixture.state().parked');await delay(500);
 const returned=await ev('window.__memoryFixture.state()');assert.equal(returned.dom,before.dom);assert.equal(returned.focus,before.focus);assert.equal(searchRequests,calls);assert.ok(returned.loaded>0&&returned.loaded<100);
 await key(20);assert.notEqual((await ev('window.__memoryFixture.state()')).focus,'search-result-301','D-pad remains operable');
 await ev('window.__memoryFixture.next()');assert.equal((await ev('window.__memoryFixture.state()')).items,returned.items+20);
 // Click a real card, then leave by the existing player-back path. No media fixture is returned.
 await ev("document.querySelector('[data-focus=search-result-301]').click()");await until('window.__memoryFixture.state().parked');
 await ev('window.__memoryFixture.leave()');await until('!window.__memoryFixture.state().parked');await delay(250);
 assert.equal((await ev('window.__memoryFixture.state()')).focus,'search-result-301');
 console.log(JSON.stringify({width,height,before,hidden,returned,searchRequests}));
}
}finally{server.close();if(ws)ws.close();proc.kill();setTimeout(()=>{try{fs.rmSync(dir,{recursive:true,force:true})}catch{}},500)}
})().catch(e=>{console.error(e);process.exitCode=1});
