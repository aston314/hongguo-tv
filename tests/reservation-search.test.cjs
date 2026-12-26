const {test}=require('node:test');
const assert=require('node:assert/strict');
const search=require('../core/cmd/hongguotv/ui/reservation-search');
const item=(id,title='持械入宋：第十三季')=>({series_id:String(id),reservation_id:String(id),title,upcoming:true});
test('exact title, punctuation, partial title and display variant match',()=>{
  const list=[item(111),item(222,'万妖图录传第十七季')];
  assert.deepEqual(search.match(list,'持械入宋第十三季').map(x=>x.series_id),['111']);
  assert.equal(search.match(list,'持械入宋').length,1);
  assert.equal(search.match(list,'：').length,0);
  assert.equal(search.match(list,'萬妖圖錄傳',s=>s.replace(/万妖图录传/g,'萬妖圖錄傳')).length,1);
});
test('5-page bounded cache shared with chart and concurrent queries, isolated consumer state',async()=>{
  const calls=[];let now=0;
  const c=search.create({now:()=>now,request:async offset=>{calls.push(offset);return {items:[item(offset+1),item(99),{...item(777),upcoming:false},{...item(555),reservation_id:''}],has_more:offset<80,next_offset:offset+20}}});
  const page=await c.getPage(0);page.items[0].reserved=true;
  const [a,b]=await Promise.all([c.load(),c.load()]);
  assert.equal(a.partial,false);assert.equal(a.items.length,6);assert.equal(a.items[0].reserved,false);
  assert.deepEqual(calls,[0,20,40,60,80]);assert.deepEqual(a,b);
  await c.load();assert.equal(calls.length,5);
  now=300001;await c.load();assert.equal(calls.length,10);
});
test('failure, stuck cursor and beyond chart cap return partial not complete',async()=>{
  let calls=0;
  const c=search.create({request:async offset=>{calls++;if(offset)throw Error('offline');return {items:[item(1)],has_more:true,next_offset:20}}});
  assert.deepEqual((await c.load()).items.map(x=>x.series_id),['1']);assert.equal((await c.load()).partial,true);assert.equal(calls,3);
  const stuck=search.create({request:async()=>({items:[item(1)],has_more:true,next_offset:0})});
  assert.equal((await stuck.load()).partial,true);
  const long=search.create({request:async offset=>({items:[item(offset+1)],has_more:true,next_offset:offset+20})});
  assert.equal((await long.load()).partial,true);
});
test('stalled network has a bounded independent search deadline',async()=>{
  const c=search.create({request:()=>new Promise(()=>{}),pageTimeout:25,searchTimeout:10});
  const data=await c.load();assert.equal(data.partial,true);assert.equal(data.items.length,0);
});
