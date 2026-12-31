const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const app=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'),'utf8');
const html=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/index.html'),'utf8');
test('desktop download path is shown as literal text only when ready, and clears on stale status',()=>{
 let hidden=true;const path={textContent:''};const row={classList:{toggle:(name,hide)=>{assert.equal(name,'is-hidden');hidden=hide}}};
 const c=vm.createContext({document:{getElementById:id=>id==='desktop-update-file'?path:row}});
 vm.runInContext(app.slice(app.indexOf('  function renderDesktopUpdatePath('),app.indexOf('  var appUpdates =')),c);
 const file='D:\\下載 folder\\影片 & <ZIP>.zip';
 c.renderDesktopUpdatePath({desktop:true,state:'ready',file,message:'无法打开文件夹'});assert.equal(hidden,false);assert.equal(path.textContent,file);
 for(const state of ['downloading','available','error','latest']){c.renderDesktopUpdatePath({desktop:true,state,file});assert.equal(hidden,true);assert.equal(path.textContent,'')}
 c.renderDesktopUpdatePath({desktop:false,state:'ready',file});assert.equal(hidden,true);
 assert.match(html,/id="desktop-update-path"[^>]+is-hidden/);assert.match(html,/id="desktop-update-file"/);
});
