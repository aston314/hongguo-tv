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
let active=A, saved=[B], qrStarts=0, completeQR=false, followItems=[];
const state=()=>({logged_in:!!active,profile:active,qr_login_available:true,phase:active?'logged_in':'phone',profiles_supported:true,profiles:(active?[{...active,active:true}]:[]).concat(saved.map(p=>({...p,active:false}))),sync:{state:active?'pending':'idle',pending:active?1:0}});
const server=http.createServer(async(req,res)=>{let p=new URL(req.url,'http://localhost').pathname;if(p.startsWith('/api/')){res.setHeader('Content-Type','application/json');
let body={}; if(req.method==='POST'){let buf='';for await(const chunk of req)buf+=chunk;body=JSON.parse(buf||'{}');}
if(p==='/api/v1/account/switch'){let selected=saved.find(x=>x.uid===body.uid)||null; if(active)saved.push(active); saved=saved.filter(x=>x.uid!==body.uid); active=selected;}
if(p==='/api/v1/account/forget'){saved=saved.filter(x=>x.uid!==body.uid);}
let data=state();
if(p==='/api/v1/account/qr/start') qrStarts++;
if(p==='/api/v1/account/qr/status'&&completeQR){active={uid:'1234567890123456799',name:'Fixture New',phone:'***99'};completeQR=false;data=state();}
if(p.includes('/account/qr/')) data.qr_login={id:'fixture',state:'pending',image:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAAWUlEQVR4nO3RuQ0AIAwEweu/aZNAATzSIISTizzJpjYvH+hAkj5TexOw8DyMZwBfwQO+ggd8BQ/4Ch7wFTzgK3jAV/CAr+ABX8EDvoIHfAUP+AongNX7QFUD+bZESQkXV5sAAAAASUVORK5CYII=',expires_at:Date.now()+90000};
if(p==='/api/v1/library') data={owner_id:active?active.uid:'',entries:[]};
if(p==='/api/v1/follow') data={items:followItems,has_more:false};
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
 active=A;saved=[B];qrStarts=0;completeQR=false;followItems=[];
 await c('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 await c('Network.setUserAgentOverride',{userAgent:desktop?'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36':'Mozilla/5.0 (Linux; Android 11; Xiaomi TV) AppleWebKit/537.36 Chrome/100.0.0.0 Safari/537.36 HongguoTV-Android'});
 await c('Page.navigate',{url:endpoint+'/'+(desktop?'?platform=desktop':'')});
 await until('!!window.HongguoTV');await delay(500);
 const enter=()=>ev("document.querySelector('.side-item[data-page=account]').click()");
 const manager=()=>until("document.getElementById('account-page').classList.contains('is-account-manager')");
 const onPage=mode=>until(`document.querySelector('.app-shell').dataset.mode===${JSON.stringify(mode)}`);
 const visibleFocus=()=>ev(`(()=>{const p=document.getElementById('account-page'),r=document.activeElement.getBoundingClientRect(),v=p.getBoundingClientRect();return r.top>=v.top+3&&r.bottom<=v.bottom-3;})()`);
 await enter();await manager();await until("document.getElementById('account-name').textContent==='Fixture A' && !!document.querySelector('[data-focus=account-switch-1234567890123456782]')");
 assert.equal(await focus(),'account-switch-'+B.uid);
 await key(23);await onPage('recommend');assert.equal(active.uid,B.uid);
 await enter();await manager();await until("document.getElementById('account-name').textContent==='Fixture B'");
 assert.equal(await focus(),'account-switch-'+A.uid);
 await key(22);assert.equal(await focus(),'account-forget-'+A.uid);
 await key(23);await until("!document.getElementById('confirm-modal').classList.contains('is-hidden')");
 await ev("document.getElementById('confirm-accept').click()");await until("!document.querySelector('[data-focus=account-switch-1234567890123456781]') && document.getElementById('confirm-modal').classList.contains('is-hidden')");
 // Explicit Add starts login, not the default guest/management view.
 await ev("document.getElementById('account-add-profile').click()");
 await until("document.getElementById('account-profile').classList.contains('is-hidden') && document.getElementById('account-profiles').classList.contains('is-hidden')");
 if(desktop){await until("!document.getElementById('account-login-form').classList.contains('is-hidden')");await ev("document.getElementById('account-login-back').click()")}
 else {await until("document.getElementById('account-login-qr-image').naturalWidth>0");const dimensions=await ev("(()=>{let q=document.querySelector('.account-login-qr-box').getBoundingClientRect();return[q.top,q.bottom]})()");assert.ok(dimensions[0]>=0&&dimensions[1]<=height,JSON.stringify(dimensions));await ev("document.getElementById('account-qr-cancel').click()");}
 await manager();await until("document.getElementById('account-name').textContent==='Fixture B'");assert.equal(active.uid,B.uid);
 // Guest is independent: no automatic QR, return to original start page.
 const previousQr=qrStarts;await ev("document.getElementById('account-use-guest').click()");await onPage('recommend');assert.equal(active,null);
 await enter();await manager();assert.equal(qrStarts,previousQr);assert.ok(await ev("document.getElementById('account-qr-panel').classList.contains('is-hidden')"));
 // Stress a full vault and exercise D-pad rather than DOM clicks for rows.
 saved=[B,...Array.from({length:14},(_,i)=>({uid:String(2000000000+i),name:'Fixture '+i,phone:'***'+i}))];
 await c('Page.navigate',{url:endpoint+'/'+(desktop?'?platform=desktop':'')});await until('!!window.HongguoTV');await delay(500);await onPage('recommend');await enter();await manager();
 await until("document.querySelectorAll('.account-profile-row').length===15");
 await until("document.activeElement.classList.contains('account-profile-switch')");
 assert.ok(await visibleFocus());for(let i=0;i<15;i++){await key(20);await delay(50);assert.ok(await visibleFocus(),JSON.stringify({focus:await focus(),i,width,height}));}
 assert.equal(await focus(),'account-add-profile');
 const bottom=await ev("(()=>{let p=document.getElementById('account-page');return [p.scrollTop,p.scrollHeight-p.clientHeight,document.querySelector('#account-profiles .account-footnote').getBoundingClientRect().bottom]})()");assert.ok(bottom[0]>0&&Math.abs(bottom[0]-bottom[1])<=2&&bottom[2]<=height,JSON.stringify(bottom));
 for(let i=0;i<15;i++)await key(19);assert.equal(await focus(),'account-switch-'+B.uid);assert.ok(await visibleFocus());assert.equal(await ev("document.getElementById('account-page').scrollTop"),0);
 // Closing and reopening via the background path uses the configured page without changing the active guest.
 await ev('window.HongguoTV.pauseForBackground();window.HongguoTV.resumeFromBackground()');await onPage('recommend');assert.equal(active,null);
 if(!desktop){await enter();await manager();await ev("document.getElementById('account-add-profile').click()");await until("document.getElementById('account-login-qr-image').naturalWidth>0");completeQR=true;await onPage('recommend');assert.equal(active.name,'Fixture New');}
 // Simulate both update/announcement markers in the category, without changing release metadata.
 await ev("document.querySelector('.side-item[data-page=settings]').click();document.getElementById('update-system-badge').classList.remove('is-hidden');document.getElementById('settings-announcement-badge').classList.remove('is-hidden')");
 const badge=await ev(`(()=>{document.getElementById('update-system-badge').classList.remove('is-hidden');document.getElementById('settings-announcement-badge').classList.remove('is-hidden');let b=document.querySelector('[data-settings-category=system]'),label=b.firstElementChild,r=b.getBoundingClientRect(),l=label.getBoundingClientRect(),els=[document.getElementById('settings-announcement-badge'),document.getElementById('update-system-badge')];return {labelRight:l.right,buttonRight:r.right,centery:(r.top+r.bottom)/2,items:els.map(x=>{let q=x.getBoundingClientRect();return [q.left,q.right,(q.top+q.bottom)/2]})}})()`);
 assert.ok(badge.items.every(x=>x[0]>=badge.labelRight&&x[1]<badge.buttonRight&&Math.abs(x[2]-badge.centery)<3),JSON.stringify(badge));
 assert.ok(badge.items[0][1]<badge.items[1][0],JSON.stringify(badge));
 // Shared record empty state is one short phrase, no decorative border.
 await ev("document.querySelector('.side-item[data-page=follows]').click();document.getElementById('follow-tab-follow').click()");
 await until("!!document.querySelector('#follow-grid .record-empty-state')");
 const empty=await ev(`(()=>{let e=document.querySelector('#follow-grid .record-empty-state');return{border:getComputedStyle(e).borderTopStyle,text:e.innerText,paragraphs:e.querySelectorAll('p').length}})()`);
 assert.equal(empty.border,'none');assert.equal(empty.paragraphs,0);assert.ok(empty.text.length<20,JSON.stringify(empty));
 // A populated follow list uses the exact library grid density, portrait
 // poster and compact text rather than a fixed-height opaque card.
 active=A;followItems=[{series_id:'1234567890123456789',title:'清风问道',episode_count:30,latest_watched_episode:30,has_watched_latest_episode:true,series_status:'ongoing',following_update:true},{series_id:'1234567890123456790',title:'这是一部需要显示两行完整剧名的测试短剧',episode_count:20,latest_watched_episode:8,series_status:'ongoing',following_update:true}];
 await c('Page.navigate',{url:endpoint+'/'+(desktop?'?platform=desktop':'')});await until('!!window.HongguoTV');await delay(500);await onPage('recommend');
 await ev("document.querySelector('.side-item[data-page=follows]').click();document.getElementById('follow-tab-follow').click()");
 await until("document.querySelectorAll('#follow-grid .follow-card').length===2");
 const follow=await ev(`(()=>{const g=document.getElementById('follow-grid'),l=document.getElementById('library-grid'),c=g.querySelector('.follow-card'),p=c.querySelector('.drama-poster'),t=c.querySelector('strong'),m=c.querySelector('.follow-card-copy > span'),r=p.getBoundingClientRect(),d=getComputedStyle(c);return {columns:getComputedStyle(g).gridTemplateColumns.split(' ').length,gap:getComputedStyle(g).columnGap,libraryStyle:getComputedStyle(l).columnGap,ratio:r.height/r.width,background:d.backgroundColor,titleHeight:t.getBoundingClientRect().height,line:parseFloat(getComputedStyle(t).lineHeight),metaGap:m.getBoundingClientRect().top-t.getBoundingClientRect().bottom,footer:document.getElementById('follow-pagination').innerText,text:c.innerText};})()`);
 assert.equal(follow.columns,width<=1400?5:7,JSON.stringify(follow));
 assert.equal(follow.background,'rgba(0, 0, 0, 0)');
 assert.ok(Math.abs(follow.ratio-1.5)<.035,JSON.stringify(follow));
 assert.ok(Math.abs(follow.titleHeight-follow.line)<2&&follow.metaGap<=6,JSON.stringify(follow));
 assert.equal(follow.footer,'');assert.match(follow.text,/已看第30集/);assert.match(follow.text,/已追平/);
 await ev("document.documentElement.classList.add('legacy-grid','legacy-aspect')");
 const legacy=await ev(`(()=>{const g=document.getElementById('follow-grid'),c=g.querySelector('.follow-card'),r=c.querySelector('.drama-poster').getBoundingClientRect(),s=getComputedStyle(c);return{ratio:r.height/r.width,columns:Math.round(g.clientWidth/(c.offsetWidth+parseFloat(s.marginRight))),bg:s.backgroundColor};})()`);
 assert.ok(Math.abs(legacy.ratio-1.5)<.04&&legacy.columns===(width<=1400?5:7),JSON.stringify(legacy));
 assert.equal(legacy.bg,'rgba(0, 0, 0, 0)');
 await ev("document.documentElement.classList.remove('legacy-grid','legacy-aspect')");
 await key(20);assert.equal(await focus(),'follow-1234567890123456789');
 await key(22);assert.equal(await focus(),'follow-1234567890123456790');
 await key(21);assert.equal(await focus(),'follow-1234567890123456789');
 const ring=await ev(`(()=>{const a=document.activeElement,p=a.querySelector('.drama-poster'),r=p.getBoundingClientRect(),b=document.getElementById('follow-page').getBoundingClientRect(),s=getComputedStyle(p);return {visible:r.left-4>=b.left&&r.right+4<=b.right&&r.top-4>=b.top,shadow:s.boxShadow,outer:getComputedStyle(a).boxShadow};})()`);
 assert.ok(ring.visible&&ring.shadow.includes('rgb(255, 255, 255)')&&ring.outer==='none',JSON.stringify(ring));
 if(width===960&&process.env.FOLLOW_LAYOUT_SCREENSHOT){await delay(150);fs.writeFileSync(process.env.FOLLOW_LAYOUT_SCREENSHOT,Buffer.from((await c('Page.captureScreenshot',{format:'png'})).data,'base64'));}



 // The support page is not a scrolling card list: both QR cards, their
 // focus ring and the final copy must fit on short TV viewports.
 await ev("document.querySelector('.side-item[data-page=support]').click()");
 await until("!document.getElementById('support-page').classList.contains('is-hidden')");
 await ev("document.querySelector('[data-focus=support-wechat]').focus()");
 await delay(150);
 const tip=await ev(`(()=>{let page=document.getElementById('support-page'),r=page.getBoundingClientRect(),f=page.querySelector('.support-thanks').getBoundingClientRect(),cards=[...page.querySelectorAll('.support-card')].map(x=>x.getBoundingClientRect());return {footer:f.bottom,edge:Math.min(r.bottom,innerHeight),cards:cards.map(x=>[x.left,x.right,x.top,x.bottom]),page:[r.left,r.right,r.top,r.bottom]}})()`);
 assert.ok(tip.footer<=tip.edge-4&&tip.cards.every(x=>x[0]-3>=tip.page[0]&&x[1]+3<=tip.page[1]&&x[2]-3>=tip.page[2]&&x[3]+3<=tip.edge),JSON.stringify(tip));
 if(width===960&&process.env.SUPPORT_LAYOUT_SCREENSHOT){fs.writeFileSync(process.env.SUPPORT_LAYOUT_SCREENSHOT,Buffer.from((await c('Page.captureScreenshot',{format:'png'})).data,'base64'));}
 console.log(JSON.stringify({width,height,desktop,scrollBottom:bottom[0],focus:await focus(),qrStarts}));
}
}finally{server.close();if(ws)ws.close();proc.kill();setTimeout(()=>{try{fs.rmSync(dir,{recursive:true,force:true})}catch{}},500)}
})().catch(e=>{console.error(e);process.exitCode=1})
