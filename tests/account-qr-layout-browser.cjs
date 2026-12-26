// Loopback-only, deterministic account fixture. Run with Node 22+ and Chrome; no real login.
const {spawn}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
const chrome=process.env.CHROME_BIN||['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(p=>fs.existsSync(p));if(!chrome)throw Error('Set CHROME_BIN to headless Chrome');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hongguo-scroll-chrome-'));
const proc=spawn(chrome,['--headless=new','--disable-gpu','--disable-dev-shm-usage','--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+dir,'--window-size=1280,720','about:blank'],{stdio:['ignore','ignore','pipe']});
let chromeLog='';proc.stderr.on('data',chunk=>{chromeLog=(chromeLog+chunk).slice(-8000);});
let ws;
const http=require('node:http');const root=path.resolve(__dirname,'../core/cmd/hongguotv/ui');const server=http.createServer((req,res)=>{let p=new URL(req.url,'http://localhost').pathname;if(p.startsWith('/api/')){res.setHeader('Content-Type','application/json');let data={logged_in:false,qr_login_available:true,phase:'idle'};if(p.includes('/account/qr/'))data.qr_login={id:'fixture-384',state:'pending',image:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAAWUlEQVR4nO3RuQ0AIAwEweu/aZNAATzSIISTizzJpjYvH+hAkj5TexOw8DyMZwBfwQO+ggd8BQ/4Ch7wFTzgK3jAV/CAr+ABX8EDvoIHfAUP+AongNX7QFUD+bZESQkXV5sAAAAASUVORK5CYII=',expires_at:Date.now()+90000};res.end(JSON.stringify({ok:true,data}));return;}p=p==='/'?'/index.html':p;let f=path.join(root,p);if(!fs.existsSync(f)||!fs.statSync(f).isFile()){res.writeHead(404);res.end();return;}res.setHeader('Content-Type',p.endsWith('.js')?'application/javascript':p.endsWith('.css')?'text/css':p.endsWith('.html')?'text/html':p.endsWith('.svg')?'image/svg+xml':'application/octet-stream');res.end(fs.readFileSync(f))});await new Promise(r=>server.listen(0,'127.0.0.1',r));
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
await c('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Linux; Android 11; Xiaomi TV) AppleWebKit/537.36 Chrome/100.0.0.0 Safari/537.36 HongguoTV-Android'});
for(const [width,height,locale,legacy,desktop] of [[960,540,'zh-CN',false],[1280,720,'zh-CN',false],[1920,1080,'zh-CN',false],[960,540,'ja-JP',true],[960,540,'zh-TW',true],[1280,720,'zh-CN',false,true]]){
 await c('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 if(desktop)await c('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36'});
 await c('Page.navigate',{url:endpoint+'/'+(desktop?'?platform=desktop':'')});
 for(let i=0;i<80;i++){if(await ev('!!window.HongguoTV'))break;await delay(100)}
 assert.ok(await ev('!!window.HongguoTV&&!!window.HongguoI18n'),JSON.stringify(await ev('({href:location.href,body:document.body.innerText.slice(0,300)})')));
 await delay(500);
 await ev("window.HongguoI18n.setLocale("+JSON.stringify(locale)+");document.documentElement.classList.toggle('legacy-flex-gap',"+legacy+");document.querySelector('.side-item[data-page=account]').click()");

 for(let i=0;i<50;i++){if(await ev("!document.getElementById('account-qr-panel').classList.contains('is-hidden')"))break;await delay(100)}
 await delay(200);
 assert.ok(await ev("document.getElementById('account-login-qr-image').naturalWidth>0"),'fixture image loaded');
 const state=()=>ev(`(()=>{const q=document.querySelector('.account-login-qr-box'),p=document.getElementById('account-page'),r=q.getBoundingClientRect(),v=p.getBoundingClientRect(),a=document.activeElement;return{page:p.className,qrHidden:document.getElementById('account-qr-panel').classList.contains('is-hidden'),screen:[innerWidth,innerHeight],focus:a.id,scroll:p.scrollTop,max:p.scrollHeight-p.clientHeight,qr:[r.top,r.bottom,r.width,r.height],visible:Math.max(0,Math.min(r.bottom,v.bottom)-Math.max(r.top,v.top)),workspace:[v.top,v.bottom],method:document.getElementById('account-method-qr').getBoundingClientRect().top,refresh:document.getElementById('account-qr-refresh').getBoundingClientRect().bottom,cancel:document.getElementById('account-qr-cancel').getBoundingClientRect().bottom,note:document.querySelector('.account-qr-sync-note').getBoundingClientRect().bottom};})()`);
 const initial=await state();await ev('window.HongguoTV.remoteKey(19,false)');await delay(150);const up=await state();await ev('window.HongguoTV.remoteKey(20,false)');await delay(150);const down=await state();
 for (const x of [initial,up,down]) {
  assert.equal(x.qrHidden,false);
  assert.equal(x.visible,x.qr[3],JSON.stringify(x));assert.equal(x.qr[2],x.qr[3]);
  assert.equal(x.scroll,0,JSON.stringify(x));assert.equal(x.max,0,JSON.stringify(x));
  assert.ok(x.method>=0&&x.refresh<=height&&x.cancel<=height&&x.note<=height,JSON.stringify(x));
 }
 assert.equal(initial.focus,'account-qr-refresh');assert.equal(up.focus,'account-method-qr');assert.equal(down.focus,'account-qr-refresh');
 await ev('window.HongguoTV.remoteKey(22,false)');assert.equal((await state()).focus,'account-qr-cancel');
 await ev('window.HongguoTV.remoteKey(23,false)');await delay(100);assert.equal((await state()).focus,'account-method-qr');
 await ev('window.HongguoTV.remoteKey(22,false)');assert.equal((await state()).focus,'account-method-phone');
 await ev('window.HongguoTV.remoteKey(23,false)');await delay(100);
 assert.ok(await ev("!document.getElementById('account-page').classList.contains('is-qr-login')&&!document.getElementById('account-login-form').classList.contains('is-hidden')&&getComputedStyle(document.querySelector('.account-sync-card')).display!=='none'"));
 await ev("document.getElementById('account-method-qr').click()");await delay(200);
 const again=await state();assert.equal(again.visible,again.qr[3]);assert.equal(again.scroll,0);
 console.log(JSON.stringify({width,height,locale,legacy,desktop:!!desktop,qr:again.qr,scroll:again.scroll,focus:again.focus}));
 if(process.env.QR_SCREENSHOT_DIR){const p=await c('Page.captureScreenshot',{format:'png'});fs.mkdirSync(process.env.QR_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.QR_SCREENSHOT_DIR,width+'-'+locale+(desktop?'-desktop':'')+'.png'),Buffer.from(p.data,'base64'));}

}
}finally{server.close();if(ws)ws.close();proc.kill();setTimeout(()=>{try{fs.rmSync(dir,{recursive:true,force:true})}catch{}},500)}
})().catch(e=>{console.error(e);process.exitCode=1})
