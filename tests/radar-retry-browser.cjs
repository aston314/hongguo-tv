// Loopback-only production UI regression. No real account, playback or upstream requests.
const {spawn}=require('node:child_process'), fs=require('node:fs'), os=require('node:os'), path=require('node:path'), http=require('node:http'), assert=require('node:assert/strict');
(async()=>{
 const chrome=process.env.CHROME_BIN||['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(p=>fs.existsSync(p));
 if(!chrome)throw Error('Set CHROME_BIN');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hongguo-radar-retry-'));
 const proc=spawn(chrome,['--headless=new','--disable-gpu','--disable-dev-shm-usage','--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+dir,'about:blank'],{stdio:['ignore','ignore','pipe']});
 let browserLog=''; proc.stderr.on('data',chunk=>{browserLog=(browserLog+chunk).slice(-8000);});
 const root=path.resolve(__dirname,'../core/cmd/hongguotv/ui');
 const hits={radar:0,new:0,calendar:0,reservation:0}, fails={radar:true,new:true,calendar:true,reservation:true};
 const drama={series_id:'7720663010133412888',title:'模拟短剧',episode_count:12};
 const reservation={...drama,reservation_id:drama.series_id,upcoming:true,rank:1,reserved:false};
 const radarItems=Array.from({length:25},(_,i)=>({id:String(4444+i),title:'模拟榜单短剧 '+i,type:'real',hot:55321,d_hot:1232,d_fav:456,r_hot:.15,d7_hot:1600,score:8.5,streak:4}));
 const radarData={ranks:{hot:{items:radarItems},real:{items:radarItems},ai:{items:[]},comic:{items:[]}},growth:{items:radarItems}};
 const calendar={default_date:'20261226',current_date:'20261226',dates:['20261226','20261227']};
 const server=http.createServer((req,res)=>{
   const u=new URL(req.url,'http://localhost');let data={};
   if(u.pathname.startsWith('/api/')){
     res.setHeader('Content-Type','application/json');
     const kind={'/api/v1/radar':'radar','/api/v1/lists/new':'new','/api/v1/lists/calendar':'calendar','/api/v1/lists/reservation-rank':'reservation'}[u.pathname];
     if(kind){
       hits[kind]++;
       if(fails[kind]){fails[kind]=false;res.writeHead(503);res.end(JSON.stringify({ok:false,error:'fixture HTTP 503'}));return;}
       data=kind==='radar'?radarData:{items:[kind==='reservation'?reservation:drama],has_more:false,next_offset:1,...(kind==='calendar'?{calendar}:{})};
     }
     else if(u.pathname==='/api/v1/account')data={logged_in:false,phase:'idle'};
     else if(u.pathname==='/api/v1/library')data={entries:[]};
     res.end(JSON.stringify({ok:true,data}));return;
   }
   const f=path.resolve(root,'.'+(u.pathname==='/'?'/index.html':u.pathname));if(!f.startsWith(root+'/')||!fs.existsSync(f)||!fs.statSync(f).isFile()){res.writeHead(404);res.end();return;}
   res.setHeader('Content-Type',f.endsWith('.js')?'application/javascript':f.endsWith('.css')?'text/css':f.endsWith('.html')?'text/html':f.endsWith('.svg')?'image/svg+xml':'application/octet-stream');res.end(fs.readFileSync(f));
 });
 let ws;
 try{
   await new Promise(r=>server.listen(0,'127.0.0.1',r));
   const delay=ms=>new Promise(r=>setTimeout(r,ms));let page;
   for(let i=0;i<150;i++){try{const port=fs.readFileSync(path.join(dir,'DevToolsActivePort'),'utf8').split('\n')[0];page=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.type==='page');if(page)break;}catch{}await delay(100);}
   if(!page)throw Error('Chrome startup: '+browserLog);
   ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
   let id=0;const pending=new Map();ws.onmessage=e=>{const d=JSON.parse(e.data);if(pending.has(d.id)){const [r,j]=pending.get(d.id);pending.delete(d.id);d.error?j(Error(JSON.stringify(d.error))):r(d.result)}};
   const send=(method,params={})=>new Promise((r,j)=>{pending.set(++id,[r,j]);ws.send(JSON.stringify({id,method,params}))});
   const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value};
   const wait=async expression=>{for(let i=0;i<100;i++){if(await ev(expression))return;await delay(50);}throw Error('Timed out: '+expression);};
   const focus=()=>ev("document.activeElement.dataset.focus||document.activeElement.id");
   const key=async(n,expected)=>{await ev("window.HongguoTV.remoteKey("+n+",false)");await delay(60);if(expected)assert.equal(await focus(),expected);};
   const click=async selector=>{await ev("document.querySelector("+JSON.stringify(selector)+").click()");await delay(200);};
   const resize=async(width,height)=>{await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});await delay(150);};
   const snap=async name=>{if(process.env.HONGGUO_BROWSER_SCREENSHOTS){fs.mkdirSync(process.env.HONGGUO_BROWSER_SCREENSHOTS,{recursive:true});fs.writeFileSync(path.join(process.env.HONGGUO_BROWSER_SCREENSHOTS,name+'.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));}};
   const table=async selector=>ev(`(()=>{const t=document.querySelector(${JSON.stringify(selector)}),r=t.querySelector('.radar-row'),b=t.getBoundingClientRect(),h=t.querySelector('.radar-table-head');return{client:t.clientWidth,scroll:t.scrollWidth,left:t.scrollLeft,tableRight:b.left+t.clientWidth+1,last:r.lastElementChild.getBoundingClientRect().right,headerLast:h.lastElementChild.getBoundingClientRect().right,columns:getComputedStyle(r).gridTemplateColumns,display:getComputedStyle(r).display,labels:[...h.children].map(x=>x.textContent),text:[...r.children].map(x=>x.textContent)};})()`);
   const checkTable=async selector=>{const x=await table(selector);assert.ok(x.scroll<=x.client+1&&x.last<=x.tableRight&&x.headerLast<=x.tableRight,JSON.stringify(x));assert.equal(x.labels.length,x.text.length);return x;};
   await send('Page.enable');await send('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Linux; Android 11; Xiaomi TV) AppleWebKit/537.36 Chrome/100.0.0.0 Safari/537.36 HongguoTV-Android'});
   await resize(960,540);await send('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/'});
   await wait('!!window.HongguoTV');await delay(400);
   await click('.side-item[data-page=rank]');await key(22,'rank-view-radar');await key(23,'radar-view-official');
   await wait('document.getElementById("radar-status").textContent.includes("失败")');
   await key(22,'radar-view-growth');await key(22,'radar-refresh');await snap('radar-failure-refresh-focus');
   await key(23,'radar-refresh');await wait('document.querySelectorAll(".radar-official-row").length===25');assert.equal(hits.radar,2);
   await key(20,'radar-view-official');await key(20,'radar-official-hot');await key(20,'radar-official-4444');
   const official=await checkTable('.radar-official-table');assert.equal(official.labels.length,9);await snap('radar-official-540');
   await key(19,'radar-official-hot');await key(19,'radar-view-official');await key(22,'radar-view-growth');await key(23,'radar-metric-hot');await key(20,'radar-type-all');await key(20,'radar-growth-4444');
   const growth=await checkTable('.radar-growth-table');assert.equal(growth.labels.length,8);await snap('radar-growth-540');
   // Force the old-WebView flex fallback; still show both last metrics at 540p.
   await ev("document.documentElement.classList.add('legacy-grid','legacy-flex-gap')");await delay(100);await checkTable('.radar-growth-table');
   await key(19,'radar-type-all');await key(19,'radar-metric-hot');await key(19,'radar-view-official');await key(23,'radar-official-hot');await key(20,'radar-official-4444');await checkTable('.radar-official-table');
   await ev("document.documentElement.classList.remove('legacy-grid','legacy-flex-gap')");
   // The app has a 960px minimum canvas; constrain only the table to emulate an extreme scrollport.
   await ev("document.querySelector('.radar-official-table').style.maxWidth='500px'");await delay(100);
   const small=await table('.radar-official-table');assert.ok(small.scroll>small.client,JSON.stringify(small));
   await key(22,'radar-official-4444');const shifted=await table('.radar-official-table');assert.ok(shifted.left>0&&shifted.last<=shifted.tableRight,JSON.stringify(shifted));
   await key(21,'radar-official-4444');assert.equal((await table('.radar-official-table')).left,0);await key(21,'radar-official-hot');
   await ev("document.querySelector('.radar-official-table').style.maxWidth=''");
   await resize(1280,720);const wide=await checkTable('.radar-official-table');assert.match(wide.columns,/46px 76px/);await snap('radar-official-720');
   await resize(1920,1080);assert.match((await checkTable('.radar-official-table')).columns,/46px 76px/);
   await resize(960,540);await click('.side-item[data-page=new]');await wait('!!document.querySelector("#new-pagination .list-retry")');
   assert.equal(await ev('document.querySelector("#new-grid .list-empty")'),null);
   await key(20,'new-filter-all');await key(20,'new-pagination-retry');await snap('new-retry-540');
   await key(19,'new-filter-all');await key(20,'new-pagination-retry');await key(23);await wait('!!document.querySelector(".new-card")');assert.equal(hits.new,2);
   await key(19,'new-filter-all');await key(19,'new-tab-recommend');await key(22,'new-tab-calendar');await key(23);
   await wait('!!document.querySelector("#calendar-pagination .list-retry")');assert.equal(await ev('document.querySelector("#calendar-list .list-empty")'),null);
   await key(20,'calendar-pagination-retry');await key(19,'new-tab-calendar');await key(20,'calendar-pagination-retry');await snap('calendar-retry-540');await key(23);await wait('!!document.querySelector(".calendar-row")');assert.equal(hits.calendar,2);
   await key(19,'calendar-day-20261226');await key(22,'calendar-day-20261227');fails.calendar=true;await key(23);await wait('!!document.querySelector("#calendar-pagination .list-retry")');
   await key(20,'calendar-pagination-retry');await key(19,'calendar-day-20261227');await key(20,'calendar-pagination-retry');await key(23);await wait('!!document.querySelector(".calendar-row")');
   await key(19);await key(19,'new-tab-recommend');await key(22,'new-tab-calendar');await key(22,'new-tab-reservation');await key(23);await wait('!!document.querySelector("#new-reservation-pagination .list-retry")');
   assert.equal(await ev('document.querySelector("#new-reservation-list .list-empty")'),null);
   await key(20,'new-reservation-pagination-retry');await key(19,'new-tab-reservation');await key(20,'new-reservation-pagination-retry');await snap('reservation-retry-540');await key(23);await wait('!!document.querySelector(".new-reservation-row")');assert.equal(hits.reservation,2);
   console.log('Radar refresh, 540p modern and legacy tables, narrow fallback pan, wide columns, all three first-page retries and recovered calendar-day retry passed',hits);
 } finally {
   if(ws)ws.close();server.close();proc.kill();
   await new Promise(r=>setTimeout(r,300));try{fs.rmSync(dir,{recursive:true,force:true});}catch{}
 }
})().catch(e=>{console.error(e);process.exitCode=1});
