const {test}=require('node:test'),assert=require('node:assert/strict'),M=require('../core/cmd/hongguotv/ui/my-series.js');
const id=n=>String(1000000000000000000n+BigInt(n));
const item=(n,s,extra={})=>({series_id:id(n),title:'Title '+n,season_index:s,episode_count:20,playable:true,...extra});
const entry=(n,s,ep,last=100)=>({drama:item(n,s),episode:ep,last_played_at:last,completed:true});
const rows=[item(1,1),item(2,2),item(3,3,{upcoming:true,playable:false,episode_count:0})];
const now=100000000;
test('series discovery from a formerly single-season watched drama includes available later seasons and unavailable reservation',async()=>{
 const calls=[];const result=await M.resolve(id(1),async x=>{calls.push(x);return{items:rows}});assert.equal(calls.length,1);
 const records={};M.storeResult(records,id(1),result,now);
 const g=M.groups([entry(1,1,20)],records)[0];assert.equal(g.state,'new');assert.equal(g.target.series_id,id(2));assert.equal(g.count,3);
 assert.equal(M.groups([entry(1,1,20),entry(2,2,5)],records)[0].state,'progress');assert.equal(M.groups([entry(1,1,20),entry(2,2,5)],records)[0].episode,6);
 assert.equal(M.groups([entry(1,1,20),entry(2,2,20)],records)[0].state,'waiting');
 assert.equal(M.groups([],records).length,0);
});
test('omitted requested season requires reciprocal proof; unknown or conflicting relations are not grouped',async()=>{
 assert.deepEqual((await M.resolve(id(1),async x=>({items:x===id(1)?[item(2,2)]:[item(1,1)]}))).map(x=>x.series_id),[id(1),id(2)]);
 await assert.rejects(M.resolve(id(1),async()=>({items:[item(2,2)]})),/reciprocal/);
 await assert.rejects(M.resolve(id(1),async()=>({items:[item(1,1),item(2,1)]})),/conflicting/);
 await assert.rejects(M.resolve(id(1),async()=>({items:rows,source:'random'})),/unverified/);
 assert.equal((await M.resolve(id(1),async()=>({items:rows,source:'webos-plan'}))).length,3);
});
test('fresh positive aliases deduplicate scan, stale failure retains old grouping without a new season claim',()=>{
 const records={};M.storeResult(records,id(1),rows,now);
 const history=[entry(1,1,20),entry(2,2,5)];
 assert.equal(M.due(history,records,now,false).length,0);
 assert.equal(M.due(history,records,now,true).length,1);
 M.storeResult(records,id(2),rows,now+1);assert.equal(Object.keys(records).length,1);assert.equal(M.groups(history,records).length,1);
 M.storeFailure(records,id(1),now+2);assert.equal(M.groups(history,records)[0].state,'failed');
 assert.equal(M.due(history,records,now+2,false).length,0);
 M.storeResult(records,id(1),[],now+3);assert.equal(M.groups(history,records)[0].state,'failed');
 assert.equal(Object.keys(M.prune(records,[])).length,0);
});
test('account cache is isolated, corrupt and cross-owner records discarded, unviewed or favorites omitted',()=>{
 const records={};M.storeResult(records,id(1),rows,now);
 const raw=JSON.stringify({owner:'a',records});assert.equal(Object.keys(M.load(raw,'a')).length,1);assert.equal(Object.keys(M.load(raw,'b')).length,0);assert.equal(Object.keys(M.load('{','a')).length,0);
 assert.equal(M.groups([{drama:item(1,1),favorite_at:now}],records).length,0);
 assert.equal(M.groups([entry(2,2,20)],records)[0].state,'available','older unseen season is not a new season'); 
});
