"use strict";

// Pure pixel operations; no Photoshop, DOM or network dependencies.
function planCapture(selection, width, height, paddingPercent = 25) {
  if (![width, height].every(v => Number.isInteger(v) && v > 0)) throw new Error("画布尺寸无效。");
  if (!selection || ![selection.left, selection.top, selection.right, selection.bottom].every(Number.isFinite)) throw new Error("请先在 Photoshop 中建立选区。");
  const clip = {
    left: Math.max(0, Math.floor(selection.left)), top: Math.max(0, Math.floor(selection.top)),
    right: Math.min(width, Math.ceil(selection.right)), bottom: Math.min(height, Math.ceil(selection.bottom))
  };
  const sw = clip.right - clip.left, sh = clip.bottom - clip.top;
  if (sw <= 0 || sh <= 0) throw new Error("选区位于画布外，请重新选择。");
  if (!Number.isFinite(paddingPercent) || paddingPercent < 0 || paddingPercent > 100) throw new Error("周边参考范围应在 0–100% 之间。");
  const side = Math.ceil(Math.max(sw, sh) * (1 + 2 * paddingPercent / 100));
  if (side > 4096) throw new Error("本版单次取景最大 4096 像素，请缩小选区或减少周边参考范围。");
  // Shift toward the document where possible; pad if the square cannot fit.
  const left = Math.floor(Math.max(Math.min(0, width - side), Math.min((clip.left + clip.right - side) / 2, Math.max(0, width - side))));
  const top = Math.floor(Math.max(Math.min(0, height - side), Math.min((clip.top + clip.bottom - side) / 2, Math.max(0, height - side))));
  return {left, top, right: left + side, bottom: top + side, side,
    clip: {left: Math.max(0, left), top: Math.max(0, top), right: Math.min(width, left + side), bottom: Math.min(height, top + side)}};
}

function padRaster(data, width, height, components, sourceBounds, targetBounds) {
  const tw = targetBounds.right - targetBounds.left, th = targetBounds.bottom - targetBounds.top;
  if (![width, height, tw, th, components].every(Number.isInteger) || width < 1 || height < 1 || tw < 1 || th < 1 || ![1,3,4].includes(components) || data.length !== width * height * components) throw new Error("像素数据尺寸不匹配。");
  if (sourceBounds.right - sourceBounds.left !== width || sourceBounds.bottom - sourceBounds.top !== height) throw new Error("像素坐标与数据尺寸不匹配。");
  const out = new Uint8Array(tw * th * components);
  const x0 = Math.max(sourceBounds.left, targetBounds.left), x1 = Math.min(sourceBounds.right, targetBounds.right);
  const y0 = Math.max(sourceBounds.top, targetBounds.top), y1 = Math.min(sourceBounds.bottom, targetBounds.bottom);
  for (let y = y0; y < y1 && x1 > x0; y++) {
    const from = ((y - sourceBounds.top) * width + x0 - sourceBounds.left) * components;
    const to = ((y - targetBounds.top) * tw + x0 - targetBounds.left) * components;
    out.set(data.subarray(from, from + (x1 - x0) * components), to);
  }
  return {data: out, width: tw, height: th, components};
}

// Bilinear sampling uses premultiplied alpha to avoid dark transparent fringes.
function resize(data, width, height, tw, th, components) {
  if (![width,height,tw,th].every(n=>Number.isInteger(n)&&n>0) || data.length !== width*height*components) throw new Error("缩放像素尺寸不匹配。");
  if (width===tw && height===th) return new Uint8Array(data);
  const out = new Uint8Array(tw * th * components);
  for (let y=0; y<th; y++) {
    const sy=Math.max(0,Math.min(height-1,(y+.5)*height/th-.5)), y0=Math.floor(sy), y1=Math.min(height-1,y0+1), fy=sy-y0;
    for(let x=0;x<tw;x++) {
      const sx=Math.max(0,Math.min(width-1,(x+.5)*width/tw-.5)), x0=Math.floor(sx), x1=Math.min(width-1,x0+1), fx=sx-x0;
      const indexes=[(y0*width+x0)*components,(y0*width+x1)*components,(y1*width+x0)*components,(y1*width+x1)*components];
      const weights=[(1-fx)*(1-fy),fx*(1-fy),(1-fx)*fy,fx*fy], dest=(y*tw+x)*components;
      if (components===4) {
        let a=0; const rgb=[0,0,0];
        for(let i=0;i<4;i++) {const wa=weights[i]*data[indexes[i]+3];a+=wa;for(let c=0;c<3;c++)rgb[c]+=wa*data[indexes[i]+c];}
        out[dest+3]=Math.round(a);for(let c=0;c<3;c++)out[dest+c]=a>0?Math.round(rgb[c]/a):0;
      } else {let v=0;for(let i=0;i<4;i++)v+=weights[i]*data[indexes[i]];out[dest]=Math.round(v);}
    }
  }
  return out;
}
const resizeRGBA=(data,w,h,tw,th)=>resize(data,w,h,tw,th,4);
const resizeGray=(data,w,h,tw,th)=>resize(data,w,h,tw,th,1);

const CRC_TABLE=new Uint32Array(256);
for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;CRC_TABLE[n]=c>>>0;}
function crc32(bytes){let c=0xffffffff;for(const b of bytes)c=CRC_TABLE[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
function u32(out,p,v){out[p]=(v>>>24)&255;out[p+1]=(v>>>16)&255;out[p+2]=(v>>>8)&255;out[p+3]=v&255;}
function concat(parts){const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let at=0;for(const p of parts){out.set(p,at);at+=p.length;}return out;}
function chunk(type, data){const out=new Uint8Array(data.length+12);u32(out,0,data.length);for(let i=0;i<4;i++)out[i+4]=type.charCodeAt(i);out.set(data,8);u32(out,out.length-4,crc32(out.subarray(4,out.length-4)));return out;}

// RFC1950/RFC1951 fixed-Huffman deflate with RLE. Genuine lossless compression,
// especially effective on masks; deliberately small enough for UXP without Node.
function deflate(bytes) {
  const output=[];let bits=0, count=0;
  const put=(value,n)=>{bits|=value<<count;count+=n;while(count>=8){output.push(bits&255);bits>>>=8;count-=8;}};
  const reverse=(value,n)=>{let r=0;for(let i=0;i<n;i++){r=(r<<1)|(value&1);value>>>=1;}return r;};
  const symbol=n=>{if(n<=143)put(reverse(0x30+n,8),8);else if(n<=255)put(reverse(0x190+n-144,9),9);else if(n<=279)put(reverse(n-256,7),7);else put(reverse(0xc0+n-280,8),8);};
  const bases=[3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  const extras=[0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  put(1,1);put(1,2); // final block, fixed Huffman
  for(let i=0;i<bytes.length;){
    let run=0;if(i>0&&bytes[i]===bytes[i-1]){while(run<258&&i+run<bytes.length&&bytes[i+run]===bytes[i-1])run++;}
    if(run>=3){let k=0;while(k<28&&bases[k+1]<=run)k++;symbol(257+k);put(run-bases[k],extras[k]);put(0,5);i+=run;}
    else symbol(bytes[i++]);
  }
  symbol(256);if(count)output.push(bits&255);
  let s1=1,s2=0;for(let i=0;i<bytes.length;i++){s1=(s1+bytes[i])%65521;s2=(s2+s1)%65521;}
  const check=new Uint8Array(4);u32(check,0,((s2<<16)|s1)>>>0);
  return concat([new Uint8Array([0x78,0x01]),Uint8Array.from(output),check]);
}
function encodePNG(rgba,width,height) {
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||rgba.length!==width*height*4)throw new Error("PNG 像素尺寸不匹配。");
  const raw=new Uint8Array(height*(width*4+1));
  // Sub filter improves compression of flat masks and gradual photo areas.
  for(let y=0;y<height;y++){const row=y*(width*4+1);raw[row]=1;for(let x=0;x<width*4;x++){const i=y*width*4+x;raw[row+1+x]=(rgba[i]-(x>=4?rgba[i-4]:0)+256)&255;}}
  const header=new Uint8Array(13);u32(header,0,width);u32(header,4,height);header[8]=8;header[9]=6;
  return concat([new Uint8Array([137,80,78,71,13,10,26,10]),chunk("IHDR",header),chunk("sRGB",new Uint8Array([0])),chunk("IDAT",deflate(raw)),chunk("IEND",new Uint8Array(0))]);
}
function toBase64(bytes){const chars="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";const parts=[];let s="";for(let i=0;i<bytes.length;i+=3){const a=bytes[i],b=bytes[i+1],c=bytes[i+2],v=(a<<16)|((b||0)<<8)|(c||0);s+=chars[(v>>>18)&63]+chars[(v>>>12)&63]+(b===undefined?"=":chars[(v>>>6)&63])+(c===undefined?"=":chars[v&63]);if(s.length>=8192){parts.push(s);s="";}}parts.push(s);return parts.join("");}
module.exports={planCapture,padRaster,resizeRGBA,resizeGray,encodePNG,toBase64};
