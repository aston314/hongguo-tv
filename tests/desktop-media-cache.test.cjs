const test=require('node:test'),assert=require('node:assert/strict');
const {create,format}=require('../core/cmd/hongguotv/ui/desktop-media-cache.js');
function setup(platform='windows-amd64'){
 const nodes={},calls=[];
 function node(id){return nodes[id]||(nodes[id]={textContent:'',classList:{remove(){},toggle(k,v){this[k]=v}},setAttribute(){},addEventListener(k,fn){this[k]=fn}})}
 let configured='C:/default',current='C:/default',disk=1024*1024;
 const win={HongguoDesktop:{platform},document:{getElementById:node},go:{main:{desktopApp:{
  GetMediaCacheSettings(){return JSON.stringify({ok:true,configured,default:'C:/default'})},
  ChooseMediaCacheDirectory(){configured='D:/HongguoDesktop-media';return JSON.stringify({ok:true})},
  ResetMediaCacheDirectory(){configured='C:/default';return JSON.stringify({ok:true})}
 }}},fetch:async (url,opts)=>{calls.push({url,opts});if(opts.method==='POST')disk=0;return{ok:true,json:async()=>({ok:true,disk_bytes:disk,directory:current,previous_bytes:0})}}};
 return {controller:create(win),nodes,calls,node,win};
}
test('desktop cache controls show actual directory and defer chosen path until restart',async()=>{
 const f=setup();await f.controller.refresh();
 assert.equal(f.node('desktop-cache-used').textContent,'1.0 MiB');
 assert.equal(f.node('desktop-cache-directory').textContent,'C:/default');
 await f.controller.operate('choose');
 assert.equal(f.node('desktop-cache-pending').textContent,'D:/HongguoDesktop-media');
 assert.equal(f.node('desktop-cache-pending-row').classList['is-hidden'],false);
 await f.controller.operate('reset');
 assert.equal(f.node('desktop-cache-pending-row').classList['is-hidden'],true);
 await f.controller.operate('clear');
 assert.equal(f.node('desktop-cache-used').textContent,'0.0 MiB');
 assert.ok(f.calls.some(x=>x.opts.method==='POST'&&x.opts.headers['X-Hongguo-Cache-Action']==='clear-idle'));
});
test('cache config preview does not issue real requests',async()=>{const f=setup('preview');await f.controller.refresh();assert.equal(f.calls.length,0);assert.equal(format(2*1024**3),'2.00 GiB');});
