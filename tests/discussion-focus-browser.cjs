// Loopback-only, deterministic account fixture. Run with Node 22+ and Chrome; no real login.
const {spawn}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
const chrome=process.env.CHROME_BIN||['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(p=>fs.existsSync(p));if(!chrome)throw Error('Set CHROME_BIN to headless Chrome');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hongguo-scroll-chrome-'));
const proc=spawn(chrome,['--headless=new','--disable-gpu','--disable-dev-shm-usage','--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+dir,'--window-size=1280,720','about:blank'],{stdio:['ignore','ignore','pipe']});
let chromeLog='';proc.stderr.on('data',chunk=>{chromeLog=(chromeLog+chunk).slice(-8000);});
let ws;
const http=require('node:http'); const root=path.resolve(__dirname,'../core/cmd/hongguotv/ui');
let commentRequests=0;
const comments=Array.from({length:12},(_,i)=>({comment_id:String(1000+i),author:'Fixture '+i,text:i===0?'Hello [捂脸]':'Comment '+i,replies:i===0?1:0,likes:2,created:1}));
const server=http.createServer(async(req,res)=>{let p=new URL(req.url,'http://localhost').pathname;if(p.startsWith('/api/')){res.setHeader('Content-Type','application/json');let data={};
if(p==='/api/v1/account')data={logged_in:false,profiles_supported:true,profiles:[],qr_login_available:false};
if(p==='/api/v1/library')data={owner_id:'',entries:[]};
if(p==='/api/v1/comments'){commentRequests++;data={items:comments,total:149,has_more:true,next_cursor:String(commentRequests)};}
if(p==='/api/v1/replies')data={items:[{comment_id:'9999',author:'Reply fixture',text:'Reply [笑哭]'}],has_more:false};
if(req.method==='POST'&&p==='/api/v1/player/action')throw Error('Discussion navigation fixture must not submit any content');
res.end(JSON.stringify({ok:true,data}));return;}
p=p==='/'?'/index.html':p;let f=path.join(root,p);if(!fs.existsSync(f)||!fs.statSync(f).isFile()){res.writeHead(404);res.end();return;}res.setHeader('Content-Type',p.endsWith('.js')?'application/javascript':p.endsWith('.css')?'text/css':p.endsWith('.html')?'text/html':p.endsWith('.svg')?'image/svg+xml':'application/octet-stream');
if(p==='/app.js'){let js=fs.readFileSync(f,'utf8'),end=js.lastIndexOf('}());');assert.ok(end>0);js=js.slice(0,end)+"window.__fixtureOpenDiscussion=function(){activePlayback={item:{series_id:'123'},vid:'456',episode:1};openDiscussion(document.querySelector('.round-action[data-action=comment]'));};\n"+js.slice(end);res.end(js);return;}res.end(fs.readFileSync(f));});await new Promise(r=>server.listen(0,'127.0.0.1',r));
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
for(const [width,height] of [[960,540],[1280,720]]){
 commentRequests=0;
 await c('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 await c('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Linux; Android 11; Xiaomi TV) AppleWebKit/537.36 Chrome/100.0.0.0 Safari/537.36 HongguoTV-Android'});
 await c('Page.navigate',{url:endpoint+'/'});await until('!!window.__fixtureOpenDiscussion');await delay(300);
 await ev('window.__fixtureOpenDiscussion()');await until("document.querySelectorAll('.discussion-item').length>=12");
 assert.equal(await focus(),'discussion-close');await key(20);await until("document.activeElement.classList.contains('discussion-item')");
 const first=await focus();assert.equal(first,'comment-1000');
 assert.ok(await ev("!!document.querySelector('.discussion-item .danmaku-emoji')"));
 const before=commentRequests;await key(21);assert.equal(await focus(),'discussion-input');assert.equal(commentRequests,before,'shortcut must not load entire comment list');
 assert.ok(await ev("document.getElementById('discussion-target').classList.contains('is-hidden')"));
 await key(20);assert.equal(await focus(),'discussion-send');await key(19);assert.equal(await focus(),'discussion-input');await key(19);assert.equal(await focus(),first);
 // Reply still lands in the same composer and has its own target; the direct shortcut clears it.
 await key(22);await key(22);assert.equal(await focus(),'reply-1000');await key(23);assert.equal(await focus(),'discussion-input');assert.ok(await ev("!document.getElementById('discussion-target').classList.contains('is-hidden')"));await key(19);assert.equal(await focus(),first);await key(21);assert.ok(await ev("document.getElementById('discussion-target').classList.contains('is-hidden')"));
 await key(19);await key(22);await key(22);await key(22);assert.equal(await focus(),'expand-1000');await key(23);await until("!!document.querySelector('.discussion-reply .danmaku-emoji')");
 const layout=await ev(`(()=>{const p=document.getElementById('discussion-panel'),button=document.getElementById('discussion-send'),m=document.getElementById('discussion-message');return{gap:p.getBoundingClientRect().bottom-button.getBoundingClientRect().bottom,message:getComputedStyle(m).display}})()`);
 assert.equal(layout.message,'none');assert.ok(layout.gap>=6&&layout.gap<=20,JSON.stringify(layout));
 const status=await ev(`(()=>{let m=document.getElementById('discussion-message');m.textContent='Fixture status';let s=document.getElementById('discussion-send');return {message:m.getBoundingClientRect().bottom,send:s.getBoundingClientRect().top,gap:document.getElementById('discussion-panel').getBoundingClientRect().bottom-s.getBoundingClientRect().bottom}})()`);
 assert.ok(status.message<=status.send&&status.gap<=20,JSON.stringify(status));
 console.log(JSON.stringify({width,height,composerReachable:true,emoji:true,bottomGap:layout.gap,commentRequests}));
}
}finally{server.close();if(ws)ws.close();proc.kill();setTimeout(()=>{try{fs.rmSync(dir,{recursive:true,force:true})}catch{}},500)}
})().catch(e=>{console.error(e);process.exitCode=1})
