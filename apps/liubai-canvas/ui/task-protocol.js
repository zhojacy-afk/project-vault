'use strict';
// Shared response handling. An interrupted request is never a confirmed failure.
(function(root){
 const terminalFailure=new Set(['failed','failure','error','cancelled','canceled','rejected']);
 function inspect(payload){
  if(!payload||typeof payload!=='object')return {kind:'unknown'};
  const parts=payload.candidates?.flatMap(c=>c.content?.parts||[])||[];
  const inline=parts.map(p=>p.inlineData||p.inline_data).filter(p=>p?.data&&/^image\/(png|jpeg|webp)$/.test(p.mimeType||p.mime_type||''));
  if(inline.length)return {kind:'images',images:inline.map(p=>({b64_json:p.data,output_format:(p.mimeType||p.mime_type).split('/')[1]}))};
  if(payload.promptFeedback?.blockReason)return {kind:'failed',message:'服务商未生成图片：'+payload.promptFeedback.blockReason};
  const containers=[payload,payload.data,payload.result,payload.output,payload.data?.result,payload.data?.output].filter(x=>x&&typeof x==='object'&&!Array.isArray(x));
  for(const c of containers){
   for(const list of [c.data,c.images,c.output])if(Array.isArray(list)){
    const images=list.filter(x=>x&&typeof x==='object'&&(typeof x.b64_json==='string'||typeof x.url==='string'));
    if(images.length)return {kind:'images',images:images.map(x=>({...x,output_format:x.output_format||c.output_format||payload.output_format}))};
   }
   if(typeof c.b64_json==='string'||typeof c.url==='string'&&/^https:\/\//.test(c.url))return {kind:'images',images:[c]};
  }
  const task=containers.find(c=>c.task_id||c.taskId)||containers.find(c=>c.id&&(c.status||c.state));
  const status=String(task?.status||task?.state||payload.status||payload.state||'').toLowerCase();
  if(terminalFailure.has(status))return {kind:'failed',message:String(task?.error?.message||task?.message||payload.error?.message||'服务商报告任务失败。')};
  if(task){const id=String(task.task_id||task.taskId||task.id);if(id.length<=512)return {kind:'task',id,status};}
  return {kind:'unknown'};
 }
 function pollURL(base,template,id){
  if(!/^\/(?!\/)[a-zA-Z0-9_\-/{\}]+$/.test(template)||template.includes('..')||(template.match(/\{id\}/g)||[]).length!==1)throw new Error('查询路径需以单个 / 开头，并包含一个 {id}。');
  const clean=base.replace(/\/images\/(generations|edits)$/,'').replace(/\/+$/,'');
  const url=new URL(clean+template.replace('{id}',encodeURIComponent(id)));
  if(url.origin!==new URL(base).origin)throw new Error('任务查询只能使用同一服务商。');
  return url.href;
 }
 function rejectedHTTP(status){return [400,401,403,404,405,413,415,422,429].includes(status);}
 const api={inspect,pollURL,rejectedHTTP};if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.CanvasProtocol=api;
})(globalThis);
