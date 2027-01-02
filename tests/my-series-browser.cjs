// Real UI fixture: synthetic history and official same-IP catalogs only.
const {spawn}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
const chrome=process.env.CHROME_BIN||['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(p=>fs.existsSync(p));if(!chrome)throw Error('Set CHROME_BIN to headless Chrome');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hongguo-scroll-chrome-'));
const proc=spawn(chrome,['--headless=new','--disable-gpu','--disable-dev-shm-usage','--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+dir,'--window-size=1280,720','about:blank'],{stdio:['ignore','ignore','pipe']});
let chromeLog='';proc.stderr.on('data',chunk=>{chromeLog=(chromeLog+chunk).slice(-8000);});
let ws;
const http=require('node:http');const root=path.resolve(__dirname,'../core/cmd/hongguotv/ui');
const ids=[1,2,3,4,5,6].map(n=>'100000000000000000'+n);let checks=0,active=0,peak=0,writes=0,originalReads=0,fail=false;
const one=(i,season,title,upcoming=false)=>({series_id:ids[i],title,season_index:season,label:'第'+season+'季',episode_count:upcoming?0:20,playable:!upcoming,upcoming,vid:upcoming?'':String(100+i),cover:'/poster.svg',tags:['测试']});
const a=[one(0,1,'山海归途'),one(1,2,'山海归途 第二季'),one(2,3,'山海归途 第三季',true)],b=[one(3,1,'春日有约：一个需要换行展示的长标题'),one(4,2,'春日有约 第二季')],single=[one(5,1,'独立剧')];
const history=[{drama:a[0],last_played_at:90,episode:20,completed:true},{drama:b[0],last_played_at:80,episode:20,completed:true},{drama:single[0],last_played_at:70,episode:20,completed:true}];
const server=http.createServer((req,res)=>{
 const p=new URL(req.url,'http://localhost');let data={};
 if(p.pathname==='/poster.svg'){res.setHeader('Content-Type','image/svg+xml');res.end('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="360"><rect width="240" height="360" fill="#32404a"/><circle cx="120" cy="145" r="65" fill="#516573"/></svg>');return;}
 if(p.pathname.startsWith('/api/')){
  res.setHeader('Content-Type','application/json');
  if(p.pathname==='/api/v1/library')data={owner_id:'1234567890123456789',entries:history};
  if(p.pathname==='/api/v1/account')data={logged_in:true,profile:{uid:'1234567890123456789',name:'Fixture'},phase:'idle'};
  if(p.pathname==='/api/v1/lists/reservations'){originalReads++;data={items:[],has_more:false,online_total_count:0,offline_total_count:0};}
  if(p.pathname==='/api/v1/series/detail'){const x=a.concat(b,single).find(x=>x.series_id===p.searchParams.get('series_id'));data={...x,intro:'合成系列测试',episodes:[{index:1,video_id:'1001'}],vid_list:['1001']};}
  if(p.pathname==='/api/v1/series/seasons'){checks++;active++;peak=Math.max(active,peak);const id=p.searchParams.get('series_id');const rows=a.some(x=>x.series_id===id)?a:b.some(x=>x.series_id===id)?b:single;setTimeout(()=>{active--;if(fail){res.writeHead(502);res.end(JSON.stringify({ok:false,error:'fixture unavailable'}));}else res.end(JSON.stringify({ok:true,data:{items:rows}}));},100);return;}
  if(req.method==='POST'&&p.pathname==='/api/v1/reservation')writes++;
  res.end(JSON.stringify({ok:true,data}));return;
 }
 const f=path.join(root,p.pathname==='/'?'/index.html':p.pathname);
 if(!fs.existsSync(f)||!fs.statSync(f).isFile()){res.writeHead(404);res.end();return;}
 res.setHeader('Content-Type',f.endsWith('.js')?'application/javascript':f.endsWith('.css')?'text/css':f.endsWith('.html')?'text/html':'application/octet-stream');res.end(fs.readFileSync(f));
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

const [width,height]=(process.env.MY_SERIES_SIZE||'960x540').split('x').map(Number);await c('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
await c('Page.navigate',{url:endpoint+'/'});
for(let i=0;i<100;i++){if(await ev('!!window.HongguoTV'))break;await delay(100);}
await delay(500);
if(process.env.MY_SERIES_SIDEBAR==='icons')await ev("document.querySelector('.sidebar-display-action[data-mode=icons]').click()");
async function waitFor(x){for(let i=0;i<100;i++){if(await ev(x))return;await delay(100)}throw Error('Timeout '+x);}
const focus=()=>ev('document.activeElement.dataset.focus'),key=k=>ev('window.HongguoTV.remoteKey('+k+',false)');
await ev("document.querySelector('.side-item[data-page=follows]').click()");
await waitFor('document.querySelector("#reservation-list").textContent.includes("暂无")');
const before=originalReads;
await ev("document.querySelector('[data-reservation-mode=series]').click()");
await waitFor('document.querySelectorAll(".my-series-card").length===2&&!document.getElementById("my-series-refresh").getAttribute("aria-busy").includes("true")');
assert.equal(peak,2);assert.equal(checks,3);assert.equal(originalReads,before);assert.equal(writes,0);
assert.equal(await ev('document.querySelector(".my-series-card").dataset.focus'),'my-series-'+ids[0]);
assert.match(await ev('document.querySelector(".my-series-card").innerText'),/新季可看/);
assert.match(await ev('document.querySelector(".my-series-card .my-series-status").textContent'),/1季可看 · 1季待上线/);
assert.equal(await ev('getComputedStyle(document.querySelector("#reservation-list")).display'),"none");
const listBounds=await ev('(()=>{let p=document.querySelector("#follow-page").getBoundingClientRect(),cards=[...document.querySelectorAll(".my-series-card")];return cards.map(n=>({bottom:n.querySelector(".my-series-status").getBoundingClientRect().bottom,clip:p.bottom}))})()');
assert.ok(listBounds.every(x=>x.bottom<=x.clip), JSON.stringify(listBounds));
await ev("document.querySelector('[data-reservation-mode=series]').focus()");await key(20);assert.equal(await focus(),'my-series-'+ids[0]);
await key(23);await waitFor('document.querySelectorAll("#detail-series-list .series-row").length===3');
await waitFor('document.activeElement.dataset.focus==="series-'+ids[1]+'"');
assert.equal(await ev('document.querySelector("#detail-tab-series").getAttribute("aria-selected")'),'true');
assert.match(await ev('document.querySelector("[data-focus=series-'+ids[0]+'] .series-status").textContent'),/已看完/);
const visible=await ev('(()=>{let p=document.querySelector("#detail-series-list").getBoundingClientRect();return [...document.querySelectorAll(".series-row")].every(n=>{let r=n.getBoundingClientRect();return r.top>=p.top-1&&r.bottom<=p.bottom+1})})()');assert.equal(visible,true);assert.match(await ev('document.querySelector("[data-focus=series-'+ids[2]+'] .series-meta").textContent'),/未开放预约/);
const out=process.env.MY_SERIES_FIXTURE_OUT;if(out){fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'detail.png'),Buffer.from((await c('Page.captureScreenshot',{format:'png'})).data,'base64'));}
await key(20);assert.equal(await focus(),'series-'+ids[2]);await key(23);assert.equal(writes,0);
await ev('window.HongguoTV.requestBack()');await waitFor('document.activeElement.dataset.focus==="my-series-'+ids[0]+'"');
if(out)fs.writeFileSync(path.join(out,'list.png'),Buffer.from((await c('Page.captureScreenshot',{format:'png'})).data,'base64'));
await ev("document.querySelector('[data-reservation-mode=online]').click()");await waitFor('document.querySelector("#reservation-list").textContent.includes("暂无")');
await ev("document.querySelector('[data-reservation-mode=series]').click()");await waitFor('document.querySelectorAll(".my-series-card").length===2');
assert.equal(checks,4,'return to list reuses cached checks, detail uses one additional request');
fail=true;await ev('document.getElementById("my-series-refresh").click()');await waitFor('document.querySelector(".my-series-card").innerText.includes("更新失败")');await waitFor('document.getElementById("my-series-refresh").getAttribute("aria-busy")==="false"');
assert.equal(await ev('document.querySelectorAll(".my-series-card").length'),2);assert.equal(writes,0);
console.log('PASS actual UI: shared metadata, two groups without duplicate cards, max concurrency 2, reservation unchanged, next-season focus, no unreservable write, Back restores, cache reuse and failure retention');
}finally{server.close();if(ws)ws.close();proc.kill();setTimeout(()=>{try{fs.rmSync(dir,{recursive:true,force:true})}catch{}},500)}
})().catch(e=>{console.error(e);process.exitCode=1});
