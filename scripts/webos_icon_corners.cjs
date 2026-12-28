'use strict';

// Adapt the #392 launcher technique: expand opaque edge colors toward
// transparent/antialiased corners one ring at a time. Keep the opaque artwork
// in precisely its original position; LG applies the outer corner mask.
function fillTransparentCorners(input, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || input.length !== width * height * 4) throw Error('Invalid RGBA icon');
  const out = Buffer.from(input), solid = new Uint8Array(width * height);
  let remaining = solid.length;
  for (let i=0; i<solid.length; i++) if (out[i*4+3]>=245) {solid[i]=1; remaining--;}
  if (remaining===solid.length) throw Error('Icon has no opaque artwork');
  while (remaining) {
    const next=[];
    for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
      const i=y*width+x;if(solid[i])continue;
      let red=0,green=0,blue=0,count=0;
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
        if(!dx&&!dy)continue;
        const nx=x+dx,ny=y+dy;
        if(nx<0||ny<0||nx>=width||ny>=height||!solid[ny*width+nx])continue;
        const offset=(ny*width+nx)*4;
        red+=out[offset];green+=out[offset+1];blue+=out[offset+2];count++;
      }
      if(count)next.push([i,Math.floor(red/count),Math.floor(green/count),Math.floor(blue/count)]);
    }
    if(!next.length)throw Error('Cannot extend icon border');
    for(const [i,r,g,b] of next){solid[i]=1;out[i*4]=r;out[i*4+1]=g;out[i*4+2]=b;remaining--;}
  }
  for(let i=3;i<out.length;i+=4)out[i]=255;
  return out;
}
module.exports={fillTransparentCorners};
