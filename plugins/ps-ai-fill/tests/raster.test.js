const test=require('node:test');
const assert=require('node:assert/strict');
const {PNG}=require('pngjs');
const {randomBytes}=require('node:crypto');
const {planCapture,padRaster,resizeRGBA,resizeGray,encodePNG,toBase64}=require('../plugin/raster');

test('PNG lossless round-trip preserves all RGBA samples including partial alpha',()=>{
  for(const [w,h] of [[1,1],[17,29],[257,67]]){
    const pixels=randomBytes(w*h*4),encoded=encodePNG(pixels,w,h),decoded=PNG.sync.read(Buffer.from(encoded));
    assert.equal(decoded.width,w);assert.equal(decoded.height,h);assert.deepEqual(decoded.data,pixels);
  }
});
test('PNG uses compressed deflate and valid CRC/adler for flat masks',()=>{
  const pixels=new Uint8Array(1024*1024*4).fill(255),encoded=encodePNG(pixels,1024,1024);
  assert.ok(encoded.length<60000,`mask should compress; got ${encoded.length}`);
  assert.deepEqual(PNG.sync.read(Buffer.from(encoded)).data,Buffer.from(pixels));
});
test('selection square includes selection at all four document edges',()=>{
  for(const s of [{left:0,top:0,right:30,bottom:80},{left:870,top:600,right:900,bottom:700},{left:100,top:150,right:700,bottom:500}]){
    const p=planCapture(s,900,700,25);assert.equal(p.right-p.left,p.bottom-p.top);
    assert.ok(p.left<=s.left&&p.top<=s.top&&p.right>=s.right&&p.bottom>=s.bottom);
    assert.ok(p.clip.left>=0&&p.clip.right<=900&&p.clip.top>=0&&p.clip.bottom<=700);
  }
});
test('wide selection pads square beyond short document without changing aspect',()=>{
  const p=planCapture({left:0,top:0,right:800,bottom:200},800,200,0);assert.equal(p.side,800);assert.deepEqual(p.clip,{left:0,top:0,right:800,bottom:200});
});
test('out of canvas, empty and oversized selections fail before allocating',()=>{
  assert.throws(()=>planCapture(null,100,100));assert.throws(()=>planCapture({left:200,top:0,right:300,bottom:40},100,100));
  assert.throws(()=>planCapture({left:0,top:0,right:4000,bottom:4000},5000,5000,25),/4096/);
});
test('trimmed source is placed at document coordinates, with black around mask',()=>{
  const padded=padRaster(new Uint8Array([0,128,200,255]),2,2,1,{left:9,top:12,right:11,bottom:14},{left:8,top:11,right:12,bottom:15});
  assert.deepEqual(Array.from(padded.data),[0,0,0,0,0,0,128,0,0,200,255,0,0,0,0,0]);
});
test('sampling premultiplied transparency avoids black fringes',()=>{
  const out=resizeRGBA(new Uint8Array([255,0,0,255,0,0,0,0]),2,1,1,1);assert.deepEqual(Array.from(out),[255,0,0,128]);
  assert.deepEqual(Array.from(resizeGray(new Uint8Array([0,255]),2,1,1,1)),[128]);
});
test('base64 handles all remainders and large payload without argument stack overflow',()=>{
  for(const size of [0,1,2,3,8193,200001]){const data=randomBytes(size);assert.equal(toBase64(data),data.toString('base64'));}
});
