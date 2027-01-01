// Loopback-only, deterministic account fixture. Run with Node 22+ and Chrome; no real login.
const {spawn}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
const chrome=process.env.CHROME_BIN||['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(p=>fs.existsSync(p));if(!chrome)throw Error('Set CHROME_BIN to headless Chrome');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hongguo-scroll-chrome-'));
const proc=spawn(chrome,['--headless=new','--disable-gpu','--disable-dev-shm-usage','--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+dir,'--window-size=1280,720','about:blank'],{stdio:['ignore','ignore','pipe']});
let chromeLog='';proc.stderr.on('data',chunk=>{chromeLog=(chromeLog+chunk).slice(-8000);});
let ws;
const http=require('node:http');const root=path.resolve(__dirname,'../core/cmd/hongguotv/ui');
// Actual full player DOM; every network endpoint is synthetic and local.
const inject=`
window.__tvQuickLayoutFixture=function(){
 allPagers.forEach(function(pager){pager.cancel()});cancelPlaybackPreparation();
 shell.dataset.mode='player';shell.classList.add('is-player','sidebar-icons');mainSurface.classList.remove('has-search','has-workspace','has-placeholder');
 var hero=document.getElementById('hero'),video=document.getElementById('hero-video');hero.classList.add('is-feed');hero.classList.remove('is-catalog-loading','is-preparing-video');
 document.getElementById('hero-placeholder').classList.add('is-hidden');document.getElementById('page-context').disabled=false;
 document.getElementById('hero-top-title').textContent='测试长标题·星河之旅与古老传说第十九季';
 document.getElementById('hero-top-episode').textContent='第8集';
 document.getElementById('hero-series-title').textContent='测试长标题·星河之旅与古老传说第十九季';
 document.querySelector('.hero-episode').textContent='第8集 · 全32集';
 document.querySelector('.hero-summary').textContent='虚构节目简介，验证全页面包含剧名、集数、返回键、简介和播放进度。';
 var item={series_id:'111',episode_count:32,title:'测试短剧'};
 feedItems=[item];feedIndex=0;featuredItem=item;activePlayback={item:item,episode:8,started:true,vid:'fixture',generation:feedGeneration,owner:accountEpoch,presentation:{rendered:true}};
 Object.defineProperty(video,'paused',{get:function(){return true}});
 Object.defineProperty(video,'ended',{get:function(){return false}});
 Object.defineProperty(video,'duration',{get:function(){return 116}});
 Object.defineProperty(video,'currentTime',{get:function(){return 41}});
 var originalGet=video.getAttribute.bind(video);video.getAttribute=function(name){return name==='src'?'synthetic-fixture-no-media':originalGet(name)};
 var art=document.createElement('div');art.setAttribute('style','position:absolute;z-index:1;inset:0;pointer-events:none;background:radial-gradient(ellipse at 65% 35%,#a98b78 0%,#485f62 38%,#171d29 82%);');hero.querySelector('.hero-media').appendChild(art);
 setCinema(false);setPlayerStatus('');revealControls();goFocus(document.querySelector('[data-focus="sidebar-recommend"]')||activeSidebar());
 window.__layoutRefresh=function(){syncTvQuickControls();};
 window.__browseFixture=function(){shell.dataset.mode='recommend';shell.classList.remove('is-player');window.__browseSteps=[];switchRecommendation=function(step){window.__browseSteps.push(step);};};
 window.__classicFixture=function(){playbackPreferences.tv_control_mode='classic';syncTvQuickControls();};
 return true;
};
`;
const server=http.createServer((req,res)=>{ let p=new URL(req.url,'http://localhost').pathname;
 if(p.startsWith('/api/')) {res.setHeader('Content-Type','application/json');const data=p.includes('account')?{logged_in:false,phase:'idle',qr_login_available:false}:p.includes('library')?{owner_id:'',entries:[]}:{items:[],has_more:false};res.end(JSON.stringify({ok:true,data}));return;}
 p=p==='/'?'/index.html':p; let f=path.join(root,p); if(!fs.existsSync(f)||!fs.statSync(f).isFile()){res.writeHead(404);res.end();return;}
 res.setHeader('Content-Type',p.endsWith('.js')?'application/javascript':p.endsWith('.css')?'text/css':p.endsWith('.html')?'text/html':p.endsWith('.svg')?'image/svg+xml':'application/octet-stream');let data=fs.readFileSync(f);if(p==='/app.js'){let js=data.toString(),end=js.lastIndexOf('}());');assert.ok(end>=0);data=js.slice(0,end)+inject+js.slice(end)}res.end(data);});await new Promise(r=>server.listen(0,'127.0.0.1',r));
try{
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let page;const endpoint='http://127.0.0.1:'+server.address().port;
for(let i=0;i<300;i++){try{page=(await (await fetch('http://127.0.0.1:'+fs.readFileSync(path.join(dir,'DevToolsActivePort'),'utf8').split('\n')[0]+'/json/list')).json()).find(p=>p.type==='page');if(page)break}catch{}if(proc.exitCode!==null)break;await delay(100)}
if(!page)throw Error('Chrome DevTools did not become ready (exit='+proc.exitCode+'): '+chromeLog);
ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
let id=0;const pending=new Map();ws.onmessage=e=>{let d=JSON.parse(e.data);if(pending.has(d.id)){let [r,j]=pending.get(d.id);pending.delete(d.id);d.error?j(Error(JSON.stringify(d.error))):r(d.result)}};
const c=(method,params={})=>new Promise((r,j)=>{pending.set(++id,[r,j]);ws.send(JSON.stringify({id,method,params}))});
const ev=async expression=>{let r=await c('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value};



await c('Page.enable');await c('Page.bringToFront');await c('Emulation.setFocusEmulationEnabled',{enabled:true});
const until=async p=>{for(let i=0;i<80;i++){if(await ev(p))return;await delay(100)}throw Error('Timed out '+p);};
const screenshot=async name=>{if(process.env.CAPTURE_DIR){fs.mkdirSync(process.env.CAPTURE_DIR,{recursive:true});const shot=await c('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(process.env.CAPTURE_DIR,name+'.png'),Buffer.from(shot.data,'base64'));}};
const androidUA='Mozilla/5.0 (Linux; Android 11; SHIELD Android TV) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36 HongguoTV-Android';
const webosUA='Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/87.0.0.0 Safari/537.36';
const layout=()=>ev(`(()=>{const box=sel=>{const r=document.querySelector(sel).getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,height:r.height}};return {circle:box('#hero-feed-focus .tv-quick-circle'),full:box('#tv-quick-fullscreen .tv-quick-circle'),title:box('.hero-title'),top:box('.hero-top-copy'),back:box('#page-context'),labels:[...document.querySelectorAll('.tv-quick-label')].map(n=>getComputedStyle(n).visibility),aria:[document.getElementById('hero-feed-focus').getAttribute('aria-label'),document.getElementById('tv-quick-fullscreen').getAttribute('aria-label')]}})()`);
for(const [platform,w,h] of [['android',960,540],['android',1280,720],['android',1920,1080],['webos',960,540],['webos',1920,1080]]){
 await c('Network.setUserAgentOverride',{userAgent:platform==='android'?androidUA:webosUA});
 if(platform==='webos')await c('Page.addScriptToEvaluateOnNewDocument',{source:'window.HongguoWebOS={exitApp:function(){},wakeService:function(){return Promise.resolve()}};'});
 await c('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false});
 await c('Page.navigate',{url:endpoint+'/'});await until('!!window.__tvQuickLayoutFixture');await delay(200);
 await ev('window.__tvQuickLayoutFixture()');
 if(platform==='android')await ev('window.HongguoTV.remoteKey(22,false)');
 else await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}))");
 assert.equal(await ev('document.activeElement.id'),'hero-feed-focus');await ev('window.__layoutRefresh()');await until("document.getElementById('hero').classList.contains('is-tv-quick-controls')");
 const after=await layout();assert.deepEqual(after.labels,['hidden','hidden']);assert.ok(after.top.height>0&&after.back.height>0&&after.title.height>0);assert.ok(after.aria.every(Boolean));assert.equal(after.circle.top,after.full.top);
 // Compare the only visual property that changed, against the pre-fix layout.
 await ev("document.querySelectorAll('.tv-quick-label').forEach(n=>n.style.visibility='visible')");
 const before=await layout();for(const name of ['circle','full','title','top','back'])assert.deepEqual(after[name],before[name],name+' position must remain unchanged');
 await ev("document.querySelectorAll('.tv-quick-label').forEach(n=>n.style.removeProperty('visibility'))");
 assert.ok(after.circle.bottom<after.title.top,'realistic long title must not intersect circle');
 await screenshot(platform+'-'+w+'-full-player');console.log(platform,w,JSON.stringify(after));
 // Execute the actual remote input router; only replace the network-dependent
 // series transition, then simulate its loading/ready updates.
 const key=async(k,code)=>platform==='android'?ev('window.HongguoTV.remoteKey('+code+',false)'):ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'"+k+"',bubbles:true,cancelable:true}))");
 const visible=()=>ev("document.getElementById('hero').classList.contains('is-tv-quick-controls')");
 await ev('window.__browseFixture()');await key('ArrowDown',20);assert.deepEqual(await ev('window.__browseSteps'),[1]);assert.equal(await visible(),false);
 assert.equal(await ev("document.activeElement.id"),'hero-feed-focus');assert.equal(await ev("document.querySelector('.app-shell').classList.contains('is-controls-hidden')"),false);
 await ev('window.__layoutRefresh()');await key('ArrowUp',19);await ev('window.__layoutRefresh()');assert.deepEqual(await ev('window.__browseSteps'),[1,-1]);assert.equal(await visible(),false);
 assert.ok((await layout()).title.height>0);await screenshot(platform+'-'+w+'-browse-hidden');
 await key('ArrowRight',22);assert.equal(await visible(),true);assert.equal(await ev('document.activeElement.id'),'tv-quick-fullscreen');
 await key('ArrowRight',22);assert.equal(await ev("document.activeElement.classList.contains('round-action')"),true);assert.equal(await visible(),false);
 await key('ArrowLeft',21);assert.equal(await ev('document.activeElement.id'),'hero-feed-focus');assert.equal(await visible(),true);
 await key('ArrowRight',22);await key('ArrowDown',20);assert.equal(await ev('document.activeElement.id'),'hero-feed-focus');assert.equal(await visible(),false);assert.deepEqual(await ev('window.__browseSteps'),[1,-1,1]);
 await key('ArrowRight',22);await screenshot(platform+'-'+w+'-browse-fullscreen-focus');
 await key('Enter',23);assert.equal(await ev("document.querySelector('.app-shell').classList.contains('is-cinema')"),true);assert.equal(await visible(),false);
 await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))");assert.equal(await ev("document.querySelector('.app-shell').classList.contains('is-cinema')"),false);
 // Back restores the sidebar; recommendation re-entry goes via channels.
 await key('ArrowRight',22);await key('ArrowDown',20);assert.equal(await ev('document.activeElement.id'),'hero-feed-focus');assert.equal(await visible(),true);
 await ev('window.__classicFixture()');assert.equal(await visible(),false);await key('ArrowRight',22);assert.equal(await ev("document.activeElement.classList.contains('round-action')"),true);
 console.log(platform,w,'browse, right fullscreen, right action, left, classic passed');
}
}finally{if(ws)ws.close();server.close();proc.kill();try{fs.rmSync(dir,{recursive:true,force:true})}catch(e){}}
})().catch(e=>{console.error(e);process.exitCode=1});
