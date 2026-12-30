// Loopback-only, deterministic account fixture. Run with Node 22+ and Chrome; no real login.
const {spawn}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
const chrome=process.env.CHROME_BIN||['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(p=>fs.existsSync(p));if(!chrome)throw Error('Set CHROME_BIN to headless Chrome');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hongguo-scroll-chrome-'));
const proc=spawn(chrome,['--headless=new','--disable-gpu','--disable-dev-shm-usage','--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+dir,'--window-size=1280,720','about:blank'],{stdio:['ignore','ignore','pipe']});
let chromeLog='';proc.stderr.on('data',chunk=>{chromeLog=(chromeLog+chunk).slice(-8000);});
let ws;
const http=require('node:http');const root=path.resolve(__dirname,'../core/cmd/hongguotv/ui');
const server=http.createServer((req,res)=>{ let p=new URL(req.url,'http://localhost').pathname;
 if(p.startsWith('/api/')) {res.setHeader('Content-Type','application/json');const data=p.includes('account')?{logged_in:false,phase:'idle',qr_login_available:false}:p.includes('library')?{owner_id:'',entries:[]}:{items:[],has_more:false};res.end(JSON.stringify({ok:true,data}));return;}
 p=p==='/'?'/index.html':p; let f=path.join(root,p); if(!fs.existsSync(f)||!fs.statSync(f).isFile()){res.writeHead(404);res.end();return;}
 res.setHeader('Content-Type',p.endsWith('.js')?'application/javascript':p.endsWith('.css')?'text/css':p.endsWith('.html')?'text/html':p.endsWith('.svg')?'image/svg+xml':'application/octet-stream');res.end(fs.readFileSync(f));});await new Promise(r=>server.listen(0,'127.0.0.1',r));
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
await c('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Linux; Android 11; SHIELD Android TV) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36 HongguoTV-Android'});
const until=async p=>{for(let i=0;i<80;i++){if(await ev(p))return;await delay(100)}throw Error('Timed out '+p);};
const key=code=>ev('window.HongguoTV.remoteKey('+code+',false)');const focus=()=>ev('document.activeElement.dataset.focus');
const state=()=>ev(`(()=>{const preview=document.getElementById('danmaku-opacity-preview'),l=preview.querySelector('.danmaku-line'),button=document.activeElement,port=document.getElementById('settings-content').getBoundingClientRect(),rect=button.getBoundingClientRect();return {focus:button.dataset.focus,selected:document.querySelector('.danmaku-opacity-action[aria-pressed=true]').dataset.opacity,preview:getComputedStyle(l).opacity,layer:getComputedStyle(document.getElementById('danmaku-layer')).opacity,buttonOpacity:getComputedStyle(button).opacity,emoji:!!l.querySelector('img'),visible:rect.top>=port.top-1&&rect.bottom<=port.bottom+1}})()`);
const screenshot=async name=>{if(process.env.CAPTURE_DIR){fs.mkdirSync(process.env.CAPTURE_DIR,{recursive:true});const shot=await c('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(process.env.CAPTURE_DIR,name+'.png'),Buffer.from(shot.data,'base64'));}};
for(const [w,h] of [[960,540],[1280,720],[1920,1080]]) {
 await c('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false});
 await c('Page.navigate',{url:endpoint+'/'});await until('!!window.HongguoTV');await delay(200);
 await ev(`localStorage.removeItem('hongguo-tv-playback');`);await c('Page.reload');await until('!!window.HongguoTV');await delay(200);
 await ev(`document.querySelector('.side-item[data-page=settings]').click()`);await until(`document.querySelector('.app-shell').dataset.mode==='settings'`);
 // Navigate category rail and entries using the actual Android remote router.
 for(let i=0;i<8&&(await focus())!=='settings-category-danmaku';i++)await key(20);
 assert.equal(await focus(),'settings-category-danmaku');await key(22);
 for(let i=0;i<12&&!(await focus()).startsWith('danmaku-opacity-');i++)await key(20);
 assert.equal(await focus(),'danmaku-opacity-100');assert.equal((await state()).preview,'1');
 await key(22);await key(23);assert.equal(await focus(),'danmaku-opacity-90');
 let data=await state();assert.equal(data.selected,'90');assert.equal(data.preview,'0.9');assert.equal(data.layer,'0.9');assert.equal(data.buttonOpacity,'1');assert.ok(data.emoji);assert.ok(data.visible);await screenshot(w+'-90');
 // Go to final row through real up/down/left/right paths; ensure last item remains visible.
 for(let i=0;i<10&&(await focus())!=='danmaku-opacity-10';i++){let before=await focus();await key(22);if((await focus())===before){await key(20);}}
 assert.equal(await focus(),'danmaku-opacity-10');await key(23);data=await state();assert.equal(data.selected,'10');assert.equal(data.layer,'0.1');assert.equal(data.preview,'0.1');assert.ok(data.visible);assert.equal(data.buttonOpacity,'1');await screenshot(w+'-10');
 assert.equal(await ev(`JSON.parse(localStorage.getItem('hongguo-tv-playback')).danmaku_opacity`),10);
 await c('Page.reload');await until('!!window.HongguoTV');await delay(200);
 assert.equal(await ev(`getComputedStyle(document.getElementById('danmaku-layer')).opacity`),'0.1');
 console.log(w+'x'+h,JSON.stringify(data));
}
}finally{if(ws)ws.close();server.close();proc.kill();try{fs.rmSync(dir,{recursive:true,force:true})}catch(e){}}
})().catch(e=>{console.error(e);process.exitCode=1});
