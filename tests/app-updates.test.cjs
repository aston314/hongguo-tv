const {test} = require('node:test');
const assert = require('node:assert/strict');
const {create} = require('../core/cmd/hongguotv/ui/updates.js');

test('playback keeps update prompts disabled and does not cause repeated bridge calls', () => {
  let allowed=false; const calls=[]; const rendered=[];
  const update=create({bridge:{getStatus:()=>JSON.stringify({state:'available',latest_code:9}),setPromptAllowed:x=>calls.push(x)},canPrompt:()=>allowed,render:x=>rendered.push(x)});
  update.refresh(); update.refresh(); assert.deepEqual(calls,[false]); assert.equal(rendered.length,1);
  allowed=true; update.refresh(); assert.deepEqual(calls,[false,true]);
  allowed=false; update.refresh(); assert.deepEqual(calls,[false,true,false]);
});
test('manual checks set prompt safety before native check', () => {
  const calls=[];
  const update=create({bridge:{getStatus:()=>'{"state":"idle"}',setPromptAllowed:x=>calls.push(x),check:()=>calls.push('check')},canPrompt:()=>true,render:()=>{}});
  update.check(); assert.deepEqual(calls,[true,'check']);
});
test('the update action installs a verified APK and otherwise checks for updates', () => {
  const calls=[];
  let status={state:'ready',desktop:false};
  const update=create({bridge:{getStatus:()=>JSON.stringify(status),setPromptAllowed:()=>{},check:()=>calls.push('check'),install:()=>calls.push('install')},canPrompt:()=>true,render:()=>{}});
  update.activate();
  status={state:'available',desktop:false}; update.activate();
  status={state:'ready',desktop:true}; update.activate();
  assert.deepEqual(calls,['install','check','check']);
});
test('missing native bridge and invalid bridge data fail without breaking browsing', () => {
  const renders=[];
  const browser=create({render:x=>renders.push(x)}); browser.refresh(); browser.check();
  assert.equal(renders[0].supported,false);
  const broken=create({bridge:{getStatus:()=>'<html>proxy error</html>'},render:x=>renders.push(x),canPrompt:()=>true});
  broken.refresh(); assert.equal(renders[1].state,'error');
});

test('foreground hourly check probes are throttled, playback-safe, and resume immediately', () => {
  let now=100, foreground=true, supported=true, calls=0;
  const u=create({bridge:{getStatus:()=>JSON.stringify({supported,state:'available'}),automatic:()=>calls++,setPromptAllowed:()=>{}},now:()=>now,foreground:()=>foreground,canPrompt:()=>false,render:()=>{}});
  u.refresh(); assert.equal(calls,1);
  for(let i=0;i<59;i++){now+=1000;u.refresh();}
  assert.equal(calls,1);
  now+=1000;u.refresh();assert.equal(calls,2);
  foreground=false;now+=3600000;u.refresh();assert.equal(calls,2);
  foreground=true;u.refresh();assert.equal(calls,3);
  now-=2000;u.refresh();assert.equal(calls,4);
  supported=false;now+=3600000;u.refresh();assert.equal(calls,4);
});
test('real app dialog defers during playback, focuses Later, then opens system settings only on explicit confirmation', async () => {
  const fs=require('node:fs'),vm=require('node:vm');
  const source=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'),'utf8');
  const a=source.indexOf('  function showAppUpdateDialog('),b=source.indexOf('  var appUpdates =',a);
  let allowed=false,focused='',category='',page='history';
  const nodes={};
  const node=id=>nodes[id]||(nodes[id]={id,textContent:'',classList:{add(){},remove(){}},setAttribute(){}});
  const ctx=vm.createContext({canShowAppUpdate:()=>allowed,confirmationGeneration:0,confirmOpen:false,
    document:{activeElement:node('original'),getElementById:node,querySelector:()=>node('settings')},
    uiText:(_k,v,p)=>v.replace('{version}',p&&p.version||''),setActionButton:(n,label)=>{n.textContent=label;},
    goFocus:n=>{focused=n.id},pageMode:()=>page,activatePage:()=>{page='settings'},settingsNavigation:{select:v=>{category=v;}},
  });
  vm.runInContext(source.slice(a,b),ctx);
  const data={latest_version:'0.2.303',release_notes:'updated '.repeat(200)};
  assert.equal(ctx.showAppUpdateDialog(data),false);
  assert.equal(ctx.confirmOpen,false);
  allowed=true;assert.equal(ctx.showAppUpdateDialog(data),true);
  assert.equal(ctx.confirmOpen,true);assert.equal(focused,'confirm-cancel');
  assert.match(node('confirm-title').textContent,/0.2.303/);
  assert.ok(node('confirm-copy').textContent.length<=145);
  assert.equal(page,'history');assert.equal(await ctx.confirmOperation(),true);
  ctx.confirmAfterClose();assert.equal(page,'settings');assert.equal(category,'system');assert.equal(focused,'app-check-update');
});
