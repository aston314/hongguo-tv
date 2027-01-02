const {test}=require('node:test'),assert=require('node:assert/strict'),M=require('../core/cmd/hongguotv/ui/my-series.js');
const id=n=>String(1000000000000000000n+BigInt(n));
const item=(n,s,extra={})=>({series_id:id(n),reservation_id:id(1000+n),title:'Title '+n,season_index:s,episode_count:20,playable:true,...extra});
const booked=(n,s,extra={})=>item(n,s,{reserved:true,...extra});
const rows=[item(1,1),item(2,2),item(3,3,{upcoming:true,playable:false,episode_count:0}),item(4,4,{upcoming:true,playable:false,reservation_id:'',episode_count:0})];
const now=100000000;
test('only actual personal reservations anchor later seasons; already reserved, unrelated and earlier seasons excluded',async()=>{
 const result=await M.resolve(id(1),async()=>({items:rows}));
 const records={};M.storeResult(records,id(1),result,now);
 const g=M.groups([booked(1,1),booked(3,3)],records)[0];
 assert.equal(g.state,'new');assert.equal(g.target.series_id,id(2));assert.equal(g.availableCount,1);assert.equal(g.upcomingCount,1);
 assert.equal(M.groups([booked(3,3)],records)[0].target.series_id,id(4),'never suggest earlier season');
 assert.equal(M.groups([{drama:item(1,1),last_played_at:now,episode:20}],records).length,0,'history never qualifies');
 assert.equal(M.due([{drama:item(1,1),last_played_at:now}],{},now,false).length,0);
 assert.equal(M.groups([booked(1,1),booked(2,2),booked(3,3),booked(4,4)],records).length,0);
 assert.equal(M.groups([booked(1,1),booked(3,3)],records,x=>x.series_id===id(2))[0].target.series_id,id(4),'pending/override excluded');
});
test('official reservation ID and server reserved flag both exclude a season even with different series identity',()=>{
 const r={};M.storeResult(r,id(1),[item(1,1),item(2,2,{reserved:true}),item(3,3),item(4,4)],now);
 const groups=M.groups([booked(1,1),booked(99,3,{reservation_id:id(1003)})],r);
 assert.equal(groups[0].target.series_id,id(4));assert.equal(groups[0].availableCount,1);
});
test('reservation lists must finish both categories and exact account totals; preserve opaque session cursor',async()=>{
 const calls=[];
 const read=async(mode,offset,session)=>{calls.push([mode,offset,session]);return {items:mode==='online'?(offset===0?[booked(1,1)]:[booked(2,2)]):[booked(3,3)],online_total_count:2,offline_total_count:1,has_more:mode==='online'&&offset===0,next_offset:20,session_id:'cursor-1'}};
 assert.equal((await M.readReservations(read)).length,3);
 const noReservationID=await M.readReservations(async mode=>({items:mode==='online'?[booked(1,1,{reservation_id:''})]:[],online_total_count:1,offline_total_count:0,has_more:false}));assert.equal(M.due(noReservationID,{},now,false).length,1);
 assert.deepEqual(calls,[['online',0,''],['online',20,'cursor-1'],['upcoming',0,'']]);
 await assert.rejects(M.readReservations(async()=>({items:[booked(1,1)],online_total_count:2,has_more:false})),/incomplete/);
 await assert.rejects(M.readReservations(async()=>({items:[booked(1,1)],online_total_count:2,has_more:true,next_offset:0})),/stalled/);
 await assert.rejects(M.readReservations(async(mode)=>({items:[booked(1,1)],online_total_count:1,offline_total_count:1,has_more:false})),/moved/);
 await assert.rejects(M.readReservations(async(mode)=>({items:[],online_total_count:mode==='online'?0:1,offline_total_count:0,has_more:false})),/changed/);
});
test('observed live pagination reports 108/34 totals on initial pages and zero on continuation, still requires exact counts',async()=>{
 const calls=[];
 const fetch=async(mode,offset,session)=>{
   const total=mode==='online'?108:34,base=mode==='online'?2000:3000,chunk=Math.min(20,total-offset);
   calls.push([mode,offset,session]);
   return {items:Array.from({length:chunk},(_,i)=>booked(base+offset+i,1)),online_total_count:offset?0:108,offline_total_count:offset?0:34,has_more:offset+chunk<total,next_offset:offset+chunk,session_id:'snapshot-'+mode};
 };
 const all=await M.readReservations(fetch);assert.equal(all.length,142);assert.deepEqual(calls.map(x=>x.slice(0,2)),[['online',0],['online',20],['online',40],['online',60],['online',80],['online',100],['upcoming',0],['upcoming',20]]);
 await assert.rejects(M.readReservations(async(mode,offset,session)=>{const data=await fetch(mode,offset,session);if(mode==='online'&&offset===100)data.items.pop();return data;}),/incomplete/);
 await assert.rejects(M.readReservations(async(mode,offset,session)=>{const data=await fetch(mode,offset,session);if(mode==='online'&&offset===20)data.online_total_count=109;return data;}),/changed/);
 await assert.rejects(M.readReservations(async(mode,offset,session)=>{const data=await fetch(mode,offset,session);if(mode==='upcoming'&&offset===0)data.offline_total_count=35;return data;}),/changed/);
});
test('missing requested season needs reciprocal proof of membership; invalid catalog does not match',async()=>{
 assert.deepEqual((await M.resolve(id(1),async x=>({items:x===id(1)?[item(2,2)]:[item(1,1)]}))).map(x=>x.series_id),[id(1),id(2)]);
 await assert.rejects(M.resolve(id(1),async()=>({items:[item(2,2)]})),/reciprocal/);
 await assert.rejects(M.resolve(id(1),async()=>({items:[item(1,1),item(2,1)]})),/conflicting/);
 await assert.rejects(M.resolve(id(1),async()=>({items:rows,source:'random'})),/unverified/);
 assert.equal((await M.resolve(id(1),async()=>({items:rows,source:'webos-plan'}))).length,4);
});
test('fresh reservation anchors deduplicate by verified siblings and failure cannot claim new seasons',()=>{
 const records={};M.storeResult(records,id(1),rows,now);
 const reservations=[booked(1,1),booked(2,2)];
 assert.equal(M.due(reservations,records,now,false).length,0);
 assert.equal(M.knownRefresh(reservations,records,now).length,1);
 M.storeResult(records,id(2),rows,now+1);
 assert.equal(Object.keys(records).length,1);assert.equal(M.groups(reservations,records).length,1);
 M.storeFailure(records,id(1),now+2);assert.equal(M.groups(reservations,records).length,0);
 assert.equal(M.knownRefresh(reservations,records,now).length,1);
 assert.equal(Object.keys(M.prune(records,[])).length,0);
 const raw=JSON.stringify({owner:'a',records});assert.equal(Object.keys(M.load(raw,'a')).length,1);assert.equal(Object.keys(M.load(raw,'b')).length,0);
});
test('3928 non-reservation history entries do not enter the scan queue; 142 reservations do',()=>{
 const base=2000,r={},entries=Array.from({length:142},(_,i)=>booked(base+i,1));
 const history=Array.from({length:3928},(_,i)=>({drama:item(10000+i,1),last_played_at:now}));
 assert.equal(M.due(entries.concat(history),r,now,false).length,142);
 assert.equal(M.batch(entries.concat(history),r,now).length,8);
 M.storeResult(r,id(base),[item(base,1),item(base+1,2)],now);
 assert.equal(M.stillDue(r,id(base+1),0,now),false);
 M.storeFailure(r,id(base+2),now);
 assert.ok(M.manualRefresh(entries,r,now).includes(id(base+2)));
});
