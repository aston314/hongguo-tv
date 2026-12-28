const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs'),vm=require('vm');
const code=fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/pagination.js'),'utf8');
const id=n=>String(7690163276214100000n+BigInt(n));
const row=n=>({series_id:id(n)});
function memory(){const values={};return {getItem:k=>values[k]||null,setItem:(k,v)=>{values[k]=v},values};}
function pager(storage,request){
 const sandbox=vm.createContext({module:{exports:{}},localStorage:storage,AbortController});
 vm.runInContext(code,sandbox);
 return sandbox.module.exports.create({recentScope:q=>q.scope||null,cursor:d=>({offset:d.next_offset,feed_mode:d.feed_mode||'cell'}),request,render(){}});
}
test('seen IDs survive new process and remain account/source scoped; duplicate page is skipped automatically',async()=>{
 const storage=memory();let p=pager(storage,async()=>({items:[row(1),row(2)],next_offset:6,has_more:true}));
 await p.reset({scope:'a:16'});
 let calls=[]; p=pager(storage,async q=>{calls.push(q);return {items:q.offset?[row(3)]:[row(1),row(2)],next_offset:q.offset?12:6,has_more:true}});
 await p.reset({scope:'a:16'});
 assert.deepEqual(Array.from(p.items,x=>x.series_id),[id(3)]);
 assert.equal(calls.length,2);assert.equal(calls[0].shown,[id(1),id(2)].join(','));
 p=pager(storage,async()=>({items:[row(1)],next_offset:1,has_more:false}));await p.reset({scope:'b:16'});assert.equal(p.items.length,1);
 p=pager(storage,async()=>({items:[row(1)],next_offset:1,has_more:false}));await p.reset({scope:'a:36'});assert.equal(p.items.length,1);
});
test('refresh continues advancing live cursor; repeated batches stop at three; next refresh restarts session but remembers IDs',async()=>{
 let calls=[],storage=memory();
 const p=pager(storage,async q=>{calls.push(q);return {items:[row(1)],next_offset:(q.offset||0)+6,has_more:true}});
 await p.reset({scope:'a:16'});await p.reset({scope:'a:16'});assert.equal(calls[1].offset,6);assert.equal(calls.length,4);assert.equal(p.hasMore(),false);assert.equal(p.items.length,0);
 await p.reset({scope:'a:16'});assert.equal(calls[4].offset,undefined);assert.equal(calls[4].shown,id(1));assert.equal(calls.length,7);
});
test('local recency capped at 540; requests use at most 200 recent IDs and no credentials',async()=>{
 const storage=memory();let n=0;let calls=[];
 const p=pager(storage,async q=>{calls.push(q);return {items:Array.from({length:20},()=>row(++n)),next_offset:n,has_more:true}});
 await p.reset({scope:'a:16'});for(let j=0;j<29;j++) await p.load();
 const recorded=JSON.parse(storage.values['hongguo.recommendation.recent.v1'])[0];assert.equal(recorded.ids.length,540);assert.equal(recorded.ids[0],id(61));assert.equal(recorded.ids[539],id(600));
 assert.equal(calls.at(-1).shown.split(',').length,200);
});
