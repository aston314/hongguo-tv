// Loopback-only, deterministic account fixture. Run with Node 22+ and Chrome; no real login.
const {spawn}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
const chrome=process.env.CHROME_BIN||['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(p=>fs.existsSync(p));if(!chrome)throw Error('Set CHROME_BIN to headless Chrome');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hongguo-scroll-chrome-'));
const proc=spawn(chrome,['--headless=new','--disable-gpu','--disable-dev-shm-usage','--no-sandbox','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+dir,'--window-size=1280,720','about:blank'],{stdio:['ignore','ignore','pipe']});
let chromeLog='';proc.stderr.on('data',chunk=>{chromeLog=(chromeLog+chunk).slice(-8000);});
let ws;
const http=require('node:http'); const root=path.resolve(__dirname,'../core/cmd/hongguotv/ui');
let commentRequests=0, submitted=[];
const comments=Array.from({length:12},(_,i)=>({comment_id:String(1000+i),author:'Fixture '+i,text:i===0?'Hello [捂脸]':'Comment '+i,replies:i===0?1:0,likes:2,created:1}));
const server=http.createServer(async(req,res)=>{let p=new URL(req.url,'http://localhost').pathname;if(p.startsWith('/api/')){res.setHeader('Content-Type','application/json');let data={};
if(p==='/api/v1/account')data={logged_in:false,profiles_supported:true,profiles:[],qr_login_available:false};
if(p==='/api/v1/library')data={owner_id:'',entries:[]};
if(p==='/api/v1/comments'){commentRequests++;data={items:comments,total:149,has_more:true,next_cursor:String(commentRequests)};}
if(p==='/api/v1/replies')data={items:[{comment_id:'9999',author:'Reply fixture',text:'Reply [笑哭]'}],has_more:false};
if(req.method==='POST'&&p==='/api/v1/player/action'){let body='';for await(const chunk of req)body+=chunk;submitted.push(JSON.parse(body));data={};}
res.end(JSON.stringify({ok:true,data}));return;}
p=p==='/'?'/index.html':p;let f=path.join(root,p);if(!fs.existsSync(f)||!fs.statSync(f).isFile()){res.writeHead(404);res.end();return;}res.setHeader('Content-Type',p.endsWith('.js')?'application/javascript':p.endsWith('.css')?'text/css':p.endsWith('.html')?'text/html':p.endsWith('.svg')?'image/svg+xml':'application/octet-stream');
if(p==='/app.js'){let js=fs.readFileSync(f,'utf8'),end=js.lastIndexOf('}());');assert.ok(end>0);js=js.slice(0,end)+"window.__fixtureOpenDiscussion=function(){if(desktopShell){shell.dataset.mode='player';shell.classList.add('is-player');shell.classList.remove('is-controls-hidden');mainSurface.classList.remove('has-placeholder');hero.classList.remove('is-catalog-loading');}activePlayback={item:{series_id:'123'},vid:'456',episode:1};openDiscussion(document.querySelector('.round-action[data-action=comment]'));};window.__fixtureDiscussionLogin=function(){accountData={logged_in:true};};\n"+js.slice(end);res.end(js);return;}res.end(fs.readFileSync(f));});await new Promise(r=>server.listen(0,'127.0.0.1',r));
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

// Drive the real desktop DOM keyboard path, not the Android remote bridge.
const press=async(key,modifiers=0,extra={})=>{
 const keyCode={ArrowUp:38,ArrowDown:40,ArrowLeft:37,ArrowRight:39,Enter:13,Escape:27,Tab:9,Backspace:8}[key];
 const code=key==='Enter'?'Enter':key;
 await c('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:keyCode,nativeVirtualKeyCode:keyCode,modifiers,...extra});
 await c('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:keyCode,nativeVirtualKeyCode:keyCode,modifiers});
};
for(const [width,height] of [[800,450],[1280,800],[1920,1080]]){
 submitted=[];commentRequests=0;
 await c('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 await c('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130 Safari/537.36'});
 await c('Page.navigate',{url:endpoint+'/?platform=desktop'});await until('!!window.__fixtureOpenDiscussion && !!window.HongguoDesktop');await delay(350);
 await ev('window.__fixtureOpenDiscussion()');await until("document.querySelectorAll('.discussion-item').length>=12");
 await ev('window.__fixtureDiscussionLogin()');
 await press('ArrowDown');assert.equal(await focus(),'comment-1000');
 await press('ArrowLeft');assert.equal(await focus(),'discussion-input');
 await c('Input.insertText',{text:'测试评论'});
 await press('ArrowLeft');assert.equal(await focus(),'discussion-input');assert.equal(await ev('document.activeElement.selectionStart'),3);
 await press('Backspace');assert.equal(await ev('document.activeElement.value'),'测试论');
 await press('ArrowDown');assert.equal(await focus(),'discussion-send');
 await press('ArrowUp');assert.equal(await focus(),'discussion-input');
 await press('ArrowUp');assert.equal(await focus(),'comment-1000');
 await press('ArrowLeft');assert.equal(await focus(),'discussion-input');
 await press('Tab');assert.equal(await focus(),'discussion-send');
 await press('Tab');assert.equal(await focus(),'discussion-close','Tab must not leave comment dialog');
 await press('Tab',8);assert.equal(await focus(),'discussion-send');
 await press('ArrowUp');assert.equal(await focus(),'discussion-input');
 // IME confirmation must not send partial text or close the panel.
 const ime=await ev(`(()=>{const el=document.activeElement;let e=new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true});el.dispatchEvent(e);return e.defaultPrevented})()`);
 assert.equal(ime,false);assert.equal(submitted.length,0);
 const imeEsc=await ev(`(()=>{let e=new KeyboardEvent('keydown',{key:'Escape',isComposing:true,bubbles:true,cancelable:true});document.activeElement.dispatchEvent(e);return e.defaultPrevented})()`);
 assert.equal(imeEsc,false);assert.ok(await ev("!document.getElementById('discussion-panel').classList.contains('is-hidden')"));
 await press('Escape');await until("document.getElementById('discussion-panel').classList.contains('is-hidden')");
 assert.equal(await focus(),'hero-comment','Esc returns to the visible comment opener');assert.equal(submitted.length,0);
 await ev('window.__fixtureOpenDiscussion()');await until("document.querySelectorAll('.discussion-item').length>=12");
 await press('ArrowUp');assert.equal(await focus(),'discussion-input');assert.equal(await ev('document.activeElement.value'),'测试论','closing retains draft');
 await ev("document.activeElement.value='第一行';document.activeElement.setSelectionRange(3,3)");
 await press('Enter',8,{text:'\r',unmodifiedText:'\r'});assert.equal(await ev('document.activeElement.value'),'第一行\n');assert.equal(submitted.length,0);
 await c('Input.insertText',{text:'第二行'});
 await press('Enter');await until("document.getElementById('discussion-message').textContent.includes('已发送')");
 assert.equal(submitted.length,1);assert.equal(submitted[0].action,'comment');assert.equal(submitted[0].text,'第一行\n第二行');
 assert.equal(await ev("document.getElementById('discussion-input').value"),'');
 await c('Input.insertText',{text:'通过按钮发送'});
 await press('ArrowDown');assert.equal(await focus(),'discussion-send');
 await press('Enter');await until("document.getElementById('discussion-message').textContent.includes('已发送')");
 assert.equal(submitted.length,2);assert.equal(submitted[1].text,'通过按钮发送');
 // Enter from a reply editor still sends the reply, not a new comment.
 await press('ArrowUp');await press('ArrowRight');await press('ArrowRight');assert.equal(await focus(),'reply-1000');
 await press('Enter');assert.equal(await focus(),'discussion-input');
 await c('Input.insertText',{text:'回复测试'});
 await press('Enter');await until("document.getElementById('discussion-message').textContent.includes('已发送')");
 assert.equal(submitted.length,3);assert.equal(submitted[2].action,'reply');assert.equal(submitted[2].comment_id,'1000');
 await press('Escape');await until("document.getElementById('discussion-panel').classList.contains('is-hidden')");
 console.log(JSON.stringify({width,height,desktopKeyboard:true,ime:true,syntheticSubmissions:submitted.length}));
}
}finally{server.close();if(ws)ws.close();proc.kill();setTimeout(()=>{try{fs.rmSync(dir,{recursive:true,force:true})}catch{}},500)}
})().catch(e=>{console.error(e);process.exitCode=1})
