const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.resolve(__dirname, '..', name), 'utf8');
const startup = read('desktop/frontend/index.html').match(/<script>([\s\S]*?)<\/script>/)[1];
// The Go host injects these exact string pairs into startup HTML.
const messages = {};
for (const match of read('desktop/localization.go').matchAll(/"([^"\n]+)":\s*\{"([^"\n]+)", "([^"\n]+)"\}/g)) messages[match[1]] = [match[2],match[3]];

async function launch(stored, languages, status, failed=false) {
  const calls = [], nodes = { version: {}, retry: {}, message: {} };
  const document = { documentElement: {}, body:{classList:{add(){},toggle(){}}}, getElementById:id=>nodes[id] };
  const context = vm.createContext({
    window: {HongguoDesktop:{version:'0.2.217'},HongguoDesktopHostMessages:messages}, document,
    localStorage:{getItem:()=>stored}, navigator:{languages,language:languages[0]},
    fetch(url, options) {calls.push({url,options});if(url==='/desktop/locale')return Promise.resolve({ok:true});if(failed)return Promise.reject(Error('fixture'));return Promise.resolve({ok:true,json:()=>Promise.resolve(status)});},
    location:{replace(url){calls.push({url});}},setTimeout(){}
  });
  vm.runInContext(startup,context);
  await new Promise(setImmediate);
  return {document,nodes,calls};
}

test('startup honors saved choice before first paint and localizes startup failure/retry', async()=>{
 const result=await launch('zh-TW',['zh-CN'],{ready:false,starting:false,error:'核心服务启动超时，请重试。'});
 assert.equal(result.document.documentElement.lang,'zh-TW');
 assert.equal(result.nodes.message.textContent,'核心服務啟動逾時，請重試。');
 assert.equal(result.nodes.retry.textContent,'重試');
 assert.equal(JSON.parse(result.calls[0].options.body),'zh-TW');
 assert.equal(result.nodes.retry.hidden,false);
});
test('unconfigured startup follows supported system locale and retains readiness path', async()=>{
 const result=await launch(null,['en-US','ja-JP'],{ready:false,starting:true,error:''});
 assert.equal(result.document.documentElement.lang,'ja-JP');
 assert.equal(result.nodes.message.textContent,'Hongguoショートドラマを起動中…');
 const failed=await launch('ja-JP',['zh-CN'],null,true);
 assert.equal(failed.nodes.retry.textContent,'再試行');
 assert.match(failed.nodes.message.textContent,/起動状態を取得できません/);
 const ready=await launch('zh-TW',['ja-JP'],{ready:true});
 assert.ok(ready.calls.some(call=>call.url==='/index.html'));
});
test('unknown system locale maintains simplified Chinese fallback',async()=>{
 const result=await launch(null,['en-US'],{ready:false,starting:true});
 assert.equal(result.document.documentElement.lang,'zh-CN');
 assert.equal(result.nodes.message.textContent,'正在启动红果短剧...');
});
