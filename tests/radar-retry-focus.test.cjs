const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const app=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'),'utf8');
function extract(name){const m=app.match(new RegExp('  function '+name+'\\([^]*?\\n  \\}'));assert.ok(m,name);return m[0];}
test('narrow radar pan preserves its selected row and yields left only at the actual start',()=>{
 const c=vm.createContext({});vm.runInContext(extract('panRadarTable'),c);
 const table={clientWidth:500,scrollWidth:700,scrollLeft:0},row={closest:s=>s==='.radar-table'?table:null};
 assert.equal(c.panRadarTable(row,'left'),false);
 assert.equal(c.panRadarTable(row,'right'),true);assert.equal(table.scrollLeft,200);
 assert.equal(c.panRadarTable(row,'right'),false);
 assert.equal(c.panRadarTable(row,'left'),true);assert.equal(table.scrollLeft,0);
 assert.equal(c.panRadarTable(row,'left'),false);
 table.scrollWidth=500;assert.equal(c.panRadarTable(row,'right'),false);
});
test('initial list failure clears stale loading but pagination error preserves existing rows',()=>{
 let removed=0,retry={disabled:false},text={textContent:''},status={querySelector:s=>s==='span'?text:retry,setAttribute(){}};
 const c=vm.createContext({document:{getElementById:()=>status},uiText:(key,fallback,args)=>fallback.replace('{error}',args&&args.error||'')});vm.runInContext(extract('listStatus'),c);
 const p={loaded:false,error:'HTTP 503',busy:false,container:{querySelectorAll:s=>s==='.list-empty'?[{remove(){removed++}}]:[]}};
 c.listStatus(p,'status');assert.equal(removed,1);assert.match(text.textContent,/HTTP 503/);assert.equal(retry.disabled,false);
 p.loaded=true;c.listStatus(p,'status');assert.equal(removed,1,'already loaded cards and their status stay intact');
});
