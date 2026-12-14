'use strict';
const upstreamRequest=require('./upstream-request.cjs');
const {rejectedHTTP}=require('./ui/task-protocol.js');
const {createJobStore}=require('./job-store.cjs');

// A local process owns the upstream request; the browser only checks its journal.
// API keys and input image bodies never go to disk. A journal entry is never replayed.
function createBroker({resolveTarget,dir,max=40*1024*1024}){
 const active=new Map(),queues=new Map(),draining=new Set();
 let bufferedBytes=0;const maxBuffered=256*1024*1024;
 const valid=id=>/^[0-9a-f-]{36}$/i.test(id);
 const {save,read}=createJobStore(dir);
 const send=(res,code,data)=>{if(res.destroyed)return;res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
 function upstream(target,headers,body,ms,transport){return new Promise((resolve,reject)=>{
  let done=false,size=0,timer;const chunks=[];
  const finish=(err,value)=>{if(done)return;done=true;clearTimeout(timer);transport.finishedAt=Date.now();transport.responseBytes=size;err?reject(err):resolve(value);};
  const req=upstreamRequest.request(target,{method:'POST',headers},res=>{
   transport.responseStartedAt=Date.now();transport.httpStatus=res.statusCode;
   res.on('end',()=>finish(null,{status:res.statusCode,text:Buffer.concat(chunks).toString('utf8')}));
   res.on('error',e=>finish(e));res.on('aborted',()=>finish(Object.assign(new Error('服务商连接中断。'),{code:'ECONNRESET'})));
   res.on('data',chunk=>{size+=chunk.length;if(size>max){finish(Object.assign(new Error('响应超过 40 MB，已停止接收；服务商可能已经生成。'),{code:'RESPONSE_TOO_LARGE'}));res.destroy();req.destroy();}else chunks.push(chunk);});
  });
  transport.networkStack=req.transportMode;
  req.on('socket',socket=>{const connected=()=>{transport.tlsEstablishedAt=Date.now();};if(socket.encrypted&&!socket.connecting&&socket.secureConnecting===false)connected();else socket.once('secureConnect',connected);});
  req.on('finish',()=>{transport.requestSentAt=Date.now();});
  timer=setTimeout(()=>{finish(Object.assign(new Error('等待已达到设定时长，结果仍未确认。'),{code:'UPSTREAM_TIMEOUT'}));req.destroy();},ms);
  req.on('error',e=>finish(e));req.end(body);
 });}
 async function run(job,target,headers,body,ms){
  const secret=headers['x-goog-api-key']||headers.Authorization?.slice(7),clean=v=>String(v||'').replaceAll(secret,'[Key 已隐藏]').slice(0,1000);
  job.transport={startedAt:Date.now()};
  try{
   const response=await upstream(target,headers,body,ms,job.transport);
   let payload;try{payload=JSON.parse(response.text.replaceAll(secret,'[Key 已隐藏]'));}catch{}
   if(response.status>=200&&response.status<300&&payload){job.status='received';job.payload=payload;job.message='服务商响应已保存在本机。';}
   else{job.status=rejectedHTTP(response.status)?'rejected':'unknown';job.issue={stage:'upstream',code:response.status>=200&&response.status<300?'UNRECOGNIZED_RESPONSE':'HTTP_ERROR',httpStatus:response.status};job.message='HTTP '+response.status+' · '+clean(payload?.error?.message||payload?.message||'未得到可识别的图片结果。');}
  }catch(e){job.status='unknown';job.issue={stage:'upstream',code:clean(e.code)};job.message=clean(e.message)||'连接中断，生成结果未确认。';}
  job.updatedAt=Date.now();
  try{await save(job);}catch{job.storageWarning='结果尚未写入磁盘，请保持本地服务运行并立即取回。';}
  // Keep unsaved results in memory so a disk error does not destroy them.
  active.set(job.id,job);
 }
 function recover(job){
  if(['queued','uploading'].includes(job.status)){
   job.status='rejected';job.issue={stage:'queue',code:'QUEUE_STOPPED'};job.message='本机后台已退出，此任务尚未发往服务商。请重新发起生成。';job.updatedAt=Date.now();return true;
  }
  if(job.status==='running'){
   job.status='unknown';job.issue={stage:'worker',code:'WORKER_STOPPED'};job.message='本地服务曾停止，任务结果未确认；不会自动重新生成。';job.updatedAt=Date.now();return true;
  }
  return false;
 }
 function snapshot(job){
  if(job.status!=='queued')return job;
  const position=(queues.get(job.origin)||[]).findIndex(item=>item.job.id===job.id);
  return {...job,queuePosition:Math.max(1,position+1)};
 }
 async function drain(origin){
  if(draining.has(origin))return;draining.add(origin);
  try{
   const queue=queues.get(origin);
   while(queue?.length){
    const item=queue.shift(),{job,target,headers,body,ms}=item;
    // Persist "running" before any bytes can be sent. On restart this is uncertain,
    // while a durable "queued" entry is proof the request was not sent.
    job.status='running';job.startedAt=Date.now();job.updatedAt=job.startedAt;
    try{
     try{await save(job);}
     catch{
      job.status='rejected';job.issue={stage:'queue',code:'LOCAL_STORAGE'};job.message='请求未提交：本机任务记录保存失败。';
      try{await save(job);}catch{}continue;
     }
     await run(job,target,headers,body,ms);
    }finally{bufferedBytes-=body.length;}
   }
  }finally{draining.delete(origin);queues.delete(origin);}
 }
 return async function handle(req,res,pathname){
  const id=pathname.split('/')[2];if(!valid(id))return send(res,400,{error:{message:'任务编号无效。'}});
  if(req.method==='GET'){
   const job=active.get(id)||await read(id);if(!job)return send(res,404,{error:{message:'本机没有此任务记录。'}});
   if(!active.has(id)&&recover(job))await save(job);
   return send(res,200,snapshot(job));
  }
  if(req.method!=='PUT')return send(res,405,{error:{message:'不支持的请求方法。'}});
  if(!(/^Bearer .+/.test(req.headers.authorization||'')||req.headers['x-goog-api-key']))return send(res,401,{error:{message:'缺少 API Key。'}});
  // Reserve synchronously, including while the disk lookup and upload are pending.
  if(active.has(id))return send(res,200,{id,status:active.get(id).status});
  const reservation={id,status:'uploading',createdAt:Date.now(),updatedAt:Date.now()};active.set(id,reservation);
  let heldBytes=0;
  let existing;
  try{existing=await read(id);}
  catch{active.delete(id);return send(res,500,{error:{message:'既有任务记录无法读取，原记录已保留；此次没有重新提交。'}});}
  if(existing){
   if(recover(existing)){try{await save(existing);}catch{existing.storageWarning='恢复状态尚未写入磁盘，原记录已保留。';}}
   active.set(id,existing);return send(res,200,{id,status:existing.status});
  }
  try{
   const target=await resolveTarget(req.headers['x-canvas-target']);
   const ms=Math.min(60,Math.max(1,Number(req.headers['x-canvas-wait'])||15))*60000;
   await save(reservation);
   let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>max)throw new Error('参考图和请求合计超过 40 MB。');if(bufferedBytes+chunk.length>maxBuffered)throw new Error('后台待处理图片已达容量上限，请等部分任务完成后再提交。');bufferedBytes+=chunk.length;heldBytes+=chunk.length;chunks.push(chunk);}
   reservation.status='queued';reservation.origin=target.url.origin;reservation.updatedAt=Date.now();await save(reservation);
   const headers={'Content-Type':req.headers['content-type']||'application/json',Accept:'application/json'};
   if(req.headers.authorization)headers.Authorization=req.headers.authorization;if(req.headers['x-goog-api-key'])headers['x-goog-api-key']=req.headers['x-goog-api-key'];
   // Acknowledgement is independent of the lifetime of the browser connection.
   if(!queues.has(target.url.origin))queues.set(target.url.origin,[]);
   queues.get(target.url.origin).push({job:reservation,target,headers,body:Buffer.concat(chunks),ms});
   heldBytes=0;
   send(res,202,{id,status:'queued'});
   void drain(target.url.origin);
  }catch(e){bufferedBytes-=heldBytes;reservation.status='rejected';reservation.issue={stage:'submit',code:String(e.code||'').slice(0,60)};reservation.message='请求未提交：'+String(e.message).slice(0,300);try{await save(reservation);}catch{}send(res,400,{error:{message:reservation.message}});}
 };
}
module.exports={createBroker};
