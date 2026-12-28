const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),zlib=require('node:zlib');
const {fillTransparentCorners}=require('../scripts/webos_icon_corners.cjs');
test('edge extension preserves opaque center and fills every alpha channel',()=>{
 const p=Buffer.alloc(5*5*4);p.set([219,65,30,255],(2*5+2)*4);p.set([219,65,30,128],(2*5+1)*4);
 const a=fillTransparentCorners(p,5,5);for(let i=0;i<a.length;i+=4)assert.deepEqual([...a.subarray(i,i+4)],[219,65,30,255]);
 assert.equal(p[3],0);assert.throws(()=>fillTransparentCorners(Buffer.alloc(4),1,1),/opaque/);
});
function pngRGBA(path){
 const bytes=fs.readFileSync(path),w=bytes.readUInt32BE(16),h=bytes.readUInt32BE(20),chunks=[];
 assert.equal(bytes[24],8);assert.equal(bytes[25],6);assert.equal(bytes[28],0);
 for(let off=8;off<bytes.length;){const len=bytes.readUInt32BE(off),type=bytes.subarray(off+4,off+8).toString();if(type==='IDAT')chunks.push(bytes.subarray(off+8,off+8+len));off+=len+12;}
 const input=zlib.inflateSync(Buffer.concat(chunks)),out=Buffer.alloc(w*h*4),stride=w*4;
 function paeth(a,b,c){const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;}
 for(let y=0;y<h;y++){const f=input[y*(stride+1)];for(let x=0;x<stride;x++){const i=y*stride+x,a=x>=4?out[i-4]:0,b=y?out[i-stride]:0,c=y&&x>=4?out[i-stride-4]:0,add=[0,a,b,Math.floor((a+b)/2),paeth(a,b,c)][f];out[i]=(input[y*(stride+1)+1+x]+add)&255;}}
 return {w,h,out};
}
test('committed launcher icons are opaque full-bleed at original sizes',()=>{
 for(const [name,size] of [['icon.png',80],['largeIcon.png',130]]){
  const {w,h,out}=pngRGBA(require.resolve('../webos/resources/'+name));assert.equal(w,size);assert.equal(h,size);
  for(let i=3;i<out.length;i+=4)assert.equal(out[i],255);
  assert.ok(Math.abs(out[0]-219)<=2&&Math.abs(out[1]-65)<=2&&Math.abs(out[2]-30)<=2);assert.equal(out[3],255);
 }
 assert.equal(require('../webos/appinfo.json').iconColor,'#101014');
});
