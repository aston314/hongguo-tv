const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const app=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'),'utf8');
test('webOS badge includes verified total, defaults to pure text and respects off mode',()=>{
 assert.match(app,/webos_episode_badge = "bottom-left"; playbackPreferences.webos_badge_background = false/);
 let writes=0;const attrs={},classes={},badge={textContent:'',getAttribute(k){return attrs[k]},setAttribute(k,v){writes++;attrs[k]=v},classList:{toggle(k,v){classes[k]=v}}};
 const c=vm.createContext({webosShell:true,document:{getElementById:()=>badge},playbackPreferences:{webos_episode_badge:'bottom-left',webos_badge_background:false},uiText:(key,fb,params)=>fb.replace(/\{(\w+)\}/g,(_,k)=>params[k]),Number,Math});
 vm.runInContext(app.slice(app.indexOf('  function updateWebOSBadge('),app.indexOf('  function initWebOSExtras(')),c);
 c.updateWebOSBadge({started:true,episode:3,item:{episode_count:80}});
 assert.equal(badge.textContent,'第 3 集 / 共 80 集');assert.equal(attrs['data-background'],'false');assert.equal(classes['is-hidden'],false);
 c.updateWebOSBadge({started:true,episode:3,item:{}});assert.equal(badge.textContent,'第3集');assert.equal(writes,2,'unchanged badge attributes are not rewritten');
 c.playbackPreferences.webos_episode_badge='off';c.updateWebOSBadge({started:true,episode:3,item:{episode_count:80}});assert.equal(classes['is-hidden'],true);
});
