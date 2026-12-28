'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const remux = require('./fmp4-remux').remuxMp4ToFmp4;
function u32(...xs) { const b=Buffer.alloc(4*xs.length); xs.forEach((x,i)=>b.writeUInt32BE(x,i*4)); return b; }
function box(type,...parts) { const data=Buffer.concat(parts); return Buffer.concat([u32(data.length+8),Buffer.from(type),data]); }
function fixture(count=2, offset=8) {
  const mdat=box('mdat',Buffer.from([1,2,3,4,5,6,7,8]));
  const tkhd=Buffer.alloc(84); tkhd.writeUInt32BE(640*65536,76);tkhd.writeUInt32BE(360*65536,80);
  const mdhd=Buffer.alloc(24);mdhd.writeUInt32BE(1000,12);mdhd.writeUInt32BE(2000,16);
  const hdlr=Buffer.alloc(24);hdlr.write('vide',8);
  const stsd=box('stsd',u32(0,1),box('avc1',Buffer.alloc(78),box('avcC',Buffer.from([1,66,0,30]))));
  const stbl=box('stbl',stsd,box('stsz',u32(0,4,count)),box('stco',u32(0,1,offset)),
    box('stsc',u32(0,1,1,2,1)),box('stts',u32(0,1,2,1000)),box('stss',u32(0,1,1)));
  return Buffer.concat([mdat,box('moov',box('trak',box('tkhd',tkhd),box('mdia',box('mdhd',mdhd),box('hdlr',hdlr),box('minf',stbl))))]);
}
test('lossless remux retains sample payload, stream metadata and fMP4 layout',()=>{
  const result=remux(fixture());
  assert.equal(result.info.duration,2);
  assert.equal(result.info.width,640);
  assert.match(result.info.mime,/avc1\.42001E/i);
  assert(result.buffer.includes(Buffer.from('moof')));
  assert(result.buffer.includes(Buffer.from([1,2,3,4,5,6,7,8])));
  assert.equal(remux(fixture()).info.codecKey,result.info.codecKey);
});
test('malformed tables and out-of-bounds sample data reject safely',()=>{
  assert.throws(()=>remux(fixture(1000000)),/sample count/);
  assert.throws(()=>remux(fixture(2,0xffffffff)),/sample span/);
  assert.throws(()=>remux(Buffer.alloc(8)),/moov/);
});
