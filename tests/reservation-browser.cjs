// Loopback-only reservation fixture. Real TV/desktop web UI, no account or upstream writes.
const {spawn}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
const chrome=process.env.CHROME_BIN||['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(p=>fs.existsSync(p));if(!chrome)throw Error('Set CHROME_BIN to headless Chrome');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hongguo-scroll-chrome-'));
const proc=spawn(chrome,['--headless=new','--disable-gpu','--disable-dev-shm-usage','--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+dir,'--window-size=1280,720','about:blank'],{stdio:['ignore','ignore','pipe']});
let chromeLog='';proc.stderr.on('data',chunk=>{chromeLog=(chromeLog+chunk).slice(-8000);});
let ws;
const http=require('node:http');const root=path.resolve(__dirname,'../core/cmd/hongguotv/ui');
const id='7720663010133412888';let failRank=true, present=false,writes=0,reads=0;
const item={series_id:id,reservation_id:id,title:'测试新剧',upcoming:true,rank:1,reserved:false};
const server=http.createServer((req,res)=>{
 const p=new URL(req.url,'http://localhost');let data={};
 if(p.pathname.startsWith('/api/')){
  res.setHeader('Content-Type','application/json');
  if(p.pathname==='/api/v1/library')data={owner_id:'1234567890123456789',entries:[]};
  if(p.pathname==='/api/v1/account')data={logged_in:true,profile:{uid:'1234567890123456789',name:'Fixture'},phase:'idle'};
  if(p.pathname==='/api/v1/lists/reservation-rank'){
   if(failRank){failRank=false;res.writeHead(502);res.end(JSON.stringify({ok:false,error:'RESERVATION_RANK_HTTP',upstream_status:503}));return;}
   data={items:[item],has_more:false,next_offset:20};
  }
  if(p.pathname==='/api/v1/lists/reservations'){reads++;data={items:present&&p.searchParams.get('mode')==='upcoming'?[{...item,reserved:true}]:[],has_more:false,offline_total_count:present?1:0,online_total_count:0};}
  if(p.pathname==='/api/v1/reservation'){writes++;data={accepted:true,confirmed:false};}
  res.end(JSON.stringify({ok:true,data}));return;
 }
 const f=path.join(root,p.pathname==='/'?'/index.html':p.pathname);
 if(!fs.existsSync(f)||!fs.statSync(f).isFile()){res.writeHead(404);res.end();return;}
 res.setHeader('Content-Type',f.endsWith('.js')?'application/javascript':f.endsWith('.css')?'text/css':f.endsWith('.html')?'text/html':f.endsWith('.svg')?'image/svg+xml':'application/octet-stream');res.end(fs.readFileSync(f));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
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

await c('Emulation.setDeviceMetricsOverride',{width:960,height:540,deviceScaleFactor:1,mobile:false});
await c('Page.navigate',{url:endpoint+'/'});
for(let i=0;i<100;i++){if(await ev('!!window.HongguoTV'))break;await delay(100);}
await delay(500);
await ev("window.HongguoI18n.setLocale('zh-TW');document.querySelector('.side-item[data-page=new]').click();document.querySelector('[data-new-mode=reservation]').click()");
async function waitFor(x){for(let i=0;i<60;i++){if(await ev(x))return;await delay(100)}throw Error('Timeout '+x)}
await waitFor("document.querySelector('#new-reservation-pagination button')");
let err=await ev("document.getElementById('new-reservation-pagination').innerText");
console.log('Traditional Chinese error:',err);assert.match(err,/HTTP 503/);
await ev("document.querySelector('#new-reservation-pagination button').click()");
await waitFor("document.querySelector('.new-reservation-row .publication-action')");
const click=()=>ev("document.querySelector('.new-reservation-row .publication-action').click()");
const label=()=>ev("document.querySelector('.new-reservation-row .publication-action').innerText");
await click();await waitFor("document.querySelector('.new-reservation-row .publication-action').innerText.includes('核對預約')");
assert.equal(writes,1);const readsA=reads;await click();await delay(250);assert.equal(writes,1);assert.equal(reads,readsA);
present=true;await delay(5100);await click();await waitFor("document.querySelector('.new-reservation-row .publication-action').innerText.includes('取消預約')");assert.equal(writes,1);
console.log('After read-only confirmation',await label(),{writes,reads});
await click();await waitFor("document.querySelector('.new-reservation-row .publication-action').innerText.includes('核對預約')");assert.equal(writes,2);
present=false;await delay(5100);await click();await waitFor("document.querySelector('.new-reservation-row .publication-action').innerText==='預約'");assert.equal(writes,2);
console.log('After cancel read-only confirmation',await label(),{writes,reads});
failRank=true;
await c('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36'});
await c('Emulation.setDeviceMetricsOverride',{width:1280,height:720,deviceScaleFactor:1,mobile:false});
await c('Page.navigate',{url:endpoint+'/?platform=desktop'});
for(let i=0;i<100;i++){if(await ev('!!window.HongguoTV&&!!window.HongguoDesktop'))break;await delay(100)}
await delay(500);
await ev("window.HongguoI18n.setLocale('zh-TW');document.querySelector('.side-item[data-page=new]').click();document.querySelector('[data-new-mode=reservation]').click()");
await waitFor("document.querySelector('#new-reservation-pagination button')");
assert.match(await ev("document.getElementById('new-reservation-pagination').innerText"),/HTTP 503/);
await ev("document.querySelector('#new-reservation-pagination button').click()");
await waitFor("document.querySelector('.new-reservation-row .publication-action')");
assert.equal(writes,2);console.log('Desktop chart retry passed');

}finally{server.close();if(ws)ws.close();proc.kill();setTimeout(()=>{try{fs.rmSync(dir,{recursive:true,force:true})}catch{}},500)}
})().catch(e=>{console.error(e);process.exitCode=1})
