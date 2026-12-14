'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');

// Keep a complete recovery copy until the primary copy is durable. Some Windows
// filesystems reject same-directory rename with EXDEV; writing in place remains
// safe to recover because readers also validate the staging copy.
function createJobStore(dir){
 const pending=new Map();
 const file=id=>path.join(dir,id+'.json');
 async function writeDurably(filename,text){
  const handle=await fs.open(filename,'w',0o600);
  try{await handle.writeFile(text,'utf8');await handle.sync();}finally{await handle.close();}
 }
 async function persist(job){
  await fs.mkdir(dir,{recursive:true});
  const target=file(job.id),temp=target+'.tmp',text=JSON.stringify(job);
  await writeDurably(temp,text);
  try{await fs.rename(temp,target);}
  catch(e){
   if(e.code!=='EXDEV')throw e;
   // Do not remove/truncate the recovery copy before this write completes.
   await writeDurably(target,text);
   await fs.unlink(temp).catch(()=>{});
  }
 }
 function save(job){
  const snapshot=structuredClone(job),previous=pending.get(job.id)||Promise.resolve();
  const next=previous.catch(()=>{}).then(()=>persist(snapshot));pending.set(job.id,next);
  void next.finally(()=>{if(pending.get(job.id)===next)pending.delete(job.id);}).catch(()=>{});
  return next;
 }
 async function read(id){
  const writing=pending.get(id);if(writing)await writing.catch(()=>{});
  let damaged=false;
  // A valid .tmp is the most recent complete snapshot if saving was interrupted.
  for(const filename of [file(id)+'.tmp',file(id)]){
   let text;try{text=await fs.readFile(filename,'utf8');}catch(e){if(e.code==='ENOENT')continue;throw e;}
   try{const job=JSON.parse(text);if(!job||job.id!==id||typeof job.status!=='string')throw new Error('Invalid job');return job;}catch{damaged=true;}
  }
  if(damaged){const e=new Error('任务记录无法读取；原文件已保留，请勿重新提交同一任务。');e.code='EBADMSG';throw e;}
  return null;
 }
 return {save,read};
}
module.exports={createJobStore};
