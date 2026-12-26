const {test}=require('node:test');
const assert=require('node:assert/strict');
const {create}=require('../core/cmd/hongguotv/ui/reservation-confirmation');
const id='7720663010133412888';
function page(items=[],more=false,offset=0,extra={}) { return {items:items.map(reservation_id=>({reservation_id})),has_more:more,next_offset:offset,offline_total_count:items.length,online_total_count:items.length,...extra}; }
function harness(read,write) {
  let clock=0;const writes=[],reads=[];
  const c=create({now:()=>clock,deadlineMs:40,
    write:async(id,value,signal)=>{writes.push([id,value]);return write?write(id,value,signal):{accepted:true,confirmed:false};},
    read:async(q,signal)=>{reads.push(q);return read(q,signal);}
  });
  return {c,writes,reads,advance:ms=>clock+=ms};
}
test('accepted reservation confirms only on exact cloud ID and carries returned session cursor',async()=>{
  const f=harness(q=>q.offset==='0'?page(['other'],true,20,{session_id:'server',offline_total_count:2}):page([id],false,40,{offline_total_count:2}));
  const x=await f.c.submit(id,true);
  assert.deepEqual(x,{accepted:true,confirmed:true,reserved:true});assert.equal(f.writes.length,1);
  assert.deepEqual(f.reads,[{mode:'upcoming',offset:'0'},{mode:'upcoming',offset:'20',session_id:'server'}]);
  assert.equal(f.c.pending(id),false);
});
test('pending state checks only after cooldown, never repeats the upstream write',async()=>{
  let present=false;const f=harness(q=>page(present&&q.mode==='upcoming'?[id]:[]));
  assert.equal((await f.c.submit(id,true)).confirmed,false);assert.equal(f.c.pending(id),true);
  await f.c.submit(id,true);assert.equal(f.writes.length,1);assert.equal(f.reads.length,2);
  present=true;f.advance(6000);assert.equal((await f.c.submit(id,true)).confirmed,true);
  assert.equal(f.writes.length,1);assert.equal(f.reads.length,3);assert.equal(f.c.pending(id),false);
});
test('cancellation cannot be confirmed by absence from upcoming alone',async()=>{
  const f=harness(q=>q.mode==='upcoming'?page():page([id]));
  assert.equal((await f.c.submit(id,false)).confirmed,false);assert.equal(f.reads.length,2);
  f.advance(61000);const result=await f.c.submit(id,false);assert.equal(result.retryAllowed,true);assert.equal(f.writes.length,1);
  assert.equal(f.c.pending(id),false);
  const g=harness(()=>page());assert.deepEqual(await g.c.submit(id,false),{accepted:true,confirmed:true,reserved:false});
  const partial=harness(()=>({items:[],has_more:false}));
  assert.equal((await partial.c.submit(id,false)).confirmed,false,'missing totals cannot prove absence');
});
test('duplicate rows, unchanged cursor and page cap never prove cancellation',async()=>{
  const duplicate=harness(q=>q.mode==='upcoming'?q.offset==='0'?page(['old'],true,20,{offline_total_count:2}):page(['old'],false,40,{offline_total_count:2}):page());
  assert.equal((await duplicate.c.submit(id,false)).confirmed,false);
  const loop=harness(q=>page(['old'],true,Number(q.offset)+20,{offline_total_count:100}));
  assert.equal((await loop.c.submit(id,false)).confirmed,false);assert.equal(loop.reads.length,4);
  const stalled=harness(q=>page(['old'],true,Number(q.offset)));
  assert.equal((await stalled.c.submit(id,false)).confirmed,false);assert.equal(stalled.reads.length,1);
});
test('double-click and account reset do not create duplicate writes or accept stale readback',async()=>{
  let finish;const f=harness(()=>new Promise(r=>finish=r));
  const first=f.c.submit(id,true);await new Promise(r=>setImmediate(r));
  assert.equal((await f.c.submit(id,true)).confirmed,false);assert.equal(f.writes.length,1);
  f.c.reset();finish(page([id]));assert.equal((await first).confirmed,false);assert.equal(f.c.pending(id),false);
});
test('deadline and ambiguous write errors allow later reads only; definite rejection may retry',async()=>{
  const timeout=harness(()=>new Promise(()=>{}));
  assert.equal((await timeout.c.submit(id,true)).confirmed,false);assert.equal(timeout.reads.length,1);
  const ambiguous=harness(()=>page([id]),()=>{throw Error('network');});
  await assert.rejects(ambiguous.c.submit(id,true),/network/);assert.equal(ambiguous.c.pending(id),true);
  ambiguous.advance(6000);assert.equal((await ambiguous.c.submit(id,true)).confirmed,true);assert.equal(ambiguous.writes.length,1);
  const definite=harness(()=>page(),()=>{throw Object.assign(Error('login'),{status:401});});
  await assert.rejects(definite.c.submit(id,true),/login/);assert.equal(definite.c.pending(id),false);
});
