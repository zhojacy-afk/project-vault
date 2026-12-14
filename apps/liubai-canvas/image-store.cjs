'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {createJobStore}=require('./job-store.cjs');

const ASSET_ID=/^[0-9a-f]{64}$/;
const IMAGE_SOURCE=/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
function invalid(message,code='EBADMSG'){const error=new Error(message);error.code=code;return error;}
function validAssetId(id){return typeof id==='string'&&ASSET_ID.test(id);}
function validImageSource(src){return typeof src==='string'&&IMAGE_SOURCE.test(src);}
function assetIdFor(src){return createHash('sha256').update(src,'utf8').digest('hex');}

// Store the exact data URL, including its MIME type and original base64 spelling.
// No decoding, resizing, colour conversion or re-encoding is involved.
function createImageStore(boardDir){
 const dir=path.join(boardDir,'images'),store=createJobStore(dir),verified=new Set();
 async function checkDirectory(){
  let stat;try{stat=await fs.lstat(dir);}catch(error){if(error.code==='ENOENT')return;throw error;}
  if(!stat.isDirectory()||stat.isSymbolicLink())throw invalid('画布图片资源目录无效；原文件已保留。');
 }
 async function checkFiles(id){
  if(!validAssetId(id))throw invalid('画布图片资源编号无效。','EINVAL');
  await checkDirectory();
  for(const suffix of ['.json','.json.tmp']){
   let stat;try{stat=await fs.lstat(path.join(dir,id+suffix));}catch(error){if(error.code==='ENOENT')continue;throw error;}
   if(!stat.isFile()||stat.isSymbolicLink())throw invalid('画布图片资源文件无效；原文件已保留。');
  }
 }
 async function read(id){
  await checkFiles(id);
  const saved=await store.read(id);
  if(!saved)throw invalid('画布图片资源缺失；拒绝覆盖存档，请先恢复原图。');
  if(saved.status!=='image'||!validImageSource(saved.src)||assetIdFor(saved.src)!==id)throw invalid('画布图片资源已损坏；原文件和画布存档已保留。');
  verified.add(id);return saved.src;
 }
 async function ensure(id){
  if(!validAssetId(id))throw invalid('画布图片资源编号无效。','EINVAL');
  if(!verified.has(id))await read(id);
  return id;
 }
 async function put(src,expectedId){
  if(!validImageSource(src))throw invalid('画布图片必须包含完整的内嵌图片数据。','EINVAL');
  const id=assetIdFor(src);
  if(expectedId!==undefined&&(!validAssetId(expectedId)||expectedId!==id))throw invalid('画布图片与资源编号不一致。','EINVAL');
  if(verified.has(id))return id;
  await checkFiles(id);
  const saved=await store.read(id);
  if(saved){
   if(saved.status!=='image'||!validImageSource(saved.src)||assetIdFor(saved.src)!==id)throw invalid('画布图片资源已损坏；拒绝覆盖原文件。');
  }else{
   // job-store syncs the complete staging file before publishing it, and keeps
   // that recovery copy if either rename or its EXDEV fallback fails.
   await store.save({id,status:'image',src});
  }
  verified.add(id);return id;
 }
 function invalidate(){verified.clear();}
 return {put,read,ensure,invalidate};
}
module.exports={createImageStore,validAssetId,validImageSource};
