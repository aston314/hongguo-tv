// Loopback-only, deterministic account fixture. Run with Node 22+ and Chrome; no real login.
const {spawn}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
const chrome=process.env.CHROME_BIN||['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(p=>fs.existsSync(p));if(!chrome)throw Error('Set CHROME_BIN to headless Chrome');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hongguo-scroll-chrome-'));
const proc=spawn(chrome,['--headless=new','--disable-gpu','--disable-dev-shm-usage','--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+dir,'--window-size=1280,720','about:blank'],{stdio:['ignore','ignore','pipe']});
let chromeLog='';proc.stderr.on('data',chunk=>{chromeLog=(chromeLog+chunk).slice(-8000);});
let ws;
const http=require('node:http'); const root=path.resolve(__dirname,'../core/cmd/hongguotv/ui');
const A={uid:'1234567890123456781',name:'Fixture A',phone:'***11'}, B={uid:'1234567890123456782',name:'Fixture B',phone:'***22'};
let active=A, saved=[B];
const state=()=>({logged_in:!!active,profile:active,qr_login_available:true,phase:active?'logged_in':'phone',profiles_supported:true,profiles:(active?[{...active,active:true}]:[]).concat(saved.map(p=>({...p,active:false}))),sync:{state:active?'pending':'idle',pending:active?1:0}});
const server=http.createServer(async(req,res)=>{let p=new URL(req.url,'http://localhost').pathname;if(p.startsWith('/api/')){res.setHeader('Content-Type','application/json');
let body={}; if(req.method==='POST'){let buf='';for await(const chunk of req)buf+=chunk;body=JSON.parse(buf||'{}');}
if(p==='/api/v1/account/switch'){let selected=saved.find(x=>x.uid===body.uid)||null; if(active)saved.push(active); saved=saved.filter(x=>x.uid!==body.uid); active=selected;}
if(p==='/api/v1/account/forget'){saved=saved.filter(x=>x.uid!==body.uid);}
let data=state();
if(p.includes('/account/qr/')) data.qr_login={id:'fixture',state:'pending',image:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAAWUlEQVR4nO3RuQ0AIAwEweu/aZNAATzSIISTizzJpjYvH+hAkj5TexOw8DyMZwBfwQO+ggd8BQ/4Ch7wFTzgK3jAV/CAr+ABX8EDvoIHfAUP+AongNX7QFUD+bZESQkXV5sAAAAASUVORK5CYII=',expires_at:Date.now()+90000};
if(p==='/api/v1/library') data={owner_id:active?active.uid:'',entries:[]};
res.end(JSON.stringify({ok:true,data}));return;}
p=p==='/'?'/index.html':p;let f=path.join(root,p);if(!fs.existsSync(f)||!fs.statSync(f).isFile()){res.writeHead(404);res.end();return;}res.setHeader('Content-Type',p.endsWith('.js')?'application/javascript':p.endsWith('.css')?'text/css':p.endsWith('.html')?'text/html':p.endsWith('.svg')?'image/svg+xml':'application/octet-stream');res.end(fs.readFileSync(f))});await new Promise(r=>server.listen(0,'127.0.0.1',r));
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
for(const [width,height,desktop] of [[960,540,false],[1280,720,false],[1920,1080,false],[1280,720,true]]){
 active=A;saved=[B];
 await c('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 await c('Network.setUserAgentOverride',{userAgent:desktop?'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36':'Mozilla/5.0 (Linux; Android 11; Xiaomi TV) AppleWebKit/537.36 Chrome/100.0.0.0 Safari/537.36 HongguoTV-Android'});
 await c('Page.navigate',{url:endpoint+'/'+(desktop?'?platform=desktop':'')});
 await until('!!window.HongguoTV');await delay(500);
 await ev("document.querySelector('.side-item[data-page=account]').click()");
 await until("document.getElementById('account-name').textContent==='Fixture A' && !!document.querySelector('[data-focus=account-switch-1234567890123456782]')");
 assert.equal(await focus(),'account-switch-'+B.uid);
 await key(23);await until("document.getElementById('account-name').textContent==='Fixture B'");
 assert.equal(await focus(),'account-logout');
 await key(20);assert.equal(await focus(),'account-switch-'+A.uid);
 await key(22);assert.equal(await focus(),'account-forget-'+A.uid);
 await key(23);await until("!document.getElementById('confirm-modal').classList.contains('is-hidden')");
 await ev("document.getElementById('confirm-accept').click()");await until("!document.querySelector('[data-focus=account-switch-1234567890123456781]') && document.getElementById('confirm-modal').classList.contains('is-hidden')");
 await ev("document.getElementById('account-add-profile').click()");
 await until("document.getElementById('account-profile').classList.contains('is-hidden') && !!document.querySelector('[data-focus=account-switch-1234567890123456782]')");
 if(desktop){assert.ok(await ev("!document.getElementById('account-login-form').classList.contains('is-hidden')"))}
 else {await until("document.getElementById('account-login-qr-image').naturalWidth>0"); const dimensions=await ev("(()=>{let q=document.querySelector('.account-login-qr-box').getBoundingClientRect();return[q.top,q.bottom]})()");assert.ok(dimensions[0]>=0&&dimensions[1]<=height,JSON.stringify(dimensions));await key(20);assert.equal(await focus(),'account-switch-'+B.uid);}
 await ev("document.querySelector('[data-focus=account-switch-1234567890123456782]').click()");await until("document.getElementById('account-name').textContent==='Fixture B'");
 console.log(JSON.stringify({width,height,desktop,active:active.name,focus:await focus()}));
}
}finally{server.close();if(ws)ws.close();proc.kill();setTimeout(()=>{try{fs.rmSync(dir,{recursive:true,force:true})}catch{}},500)}
})().catch(e=>{console.error(e);process.exitCode=1})
