const {test}=require('node:test'); const assert=require('node:assert/strict');
const b=require('../core/cmd/hongguotv/ui/playback-buffer.js');
const ranges=(values)=>({length:values.length,start:i=>values[i][0],end:i=>values[i][1]});
const video=(position=10, duration=100, spans=[[0,15],[30,90]])=>({currentTime:position,duration,buffered:ranges(spans)});
test('only the actual continuous range covering the play clock is drawn; future disjoint ranges are ignored',()=>{
 assert.deepEqual(b.geometry(video()),{left:'10%',width:'5%'});
 assert.equal(b.geometry(video(20)),null);
 assert.deepEqual(b.geometry(video(50)),{left:'50%',width:'40%'});
 assert.deepEqual(b.geometry(video(99,100,[[90,200]])),{left:'99%',width:'1%'});
});
test('unknown, stale, invalid, seeking and ended measurements are hidden, not forged from file bytes',()=>{
 for(const v of [null,{...video(),seeking:true},{...video(),ended:true},{...video(),duration:NaN},{...video(),buffered:null},{...video(),buffered:ranges([])},{...video(),buffered:{length:1,start(){throw Error('stale');}}}]) assert.equal(b.geometry(v),null);
 assert.equal(b.geometry(video(),{unsupported:true}),null);
 assert.equal(b.geometry(video(),{end:()=>null}),null);
 assert.deepEqual(b.geometry(video(),{end:()=>16}),{left:'10%',width:'6%'});
});
test('repeat ticks do not write unchanged geometry, and an unknown source clears the old bar',()=>{
 let count=0;const raw={};const style=new Proxy(raw,{set(o,k,v){count++;o[k]=v;return true;}}); const element={style};
 b.render(element,video());assert.equal(count,2);b.render(element,video());assert.equal(count,2);
 b.render(element,{...video(),seeking:true});assert.equal(raw.left,'0%');assert.equal(raw.width,'0%');
});
