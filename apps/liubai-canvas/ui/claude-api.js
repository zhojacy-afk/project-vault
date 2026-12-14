'use strict';
(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.ClaudeAPI=api;
})(typeof globalThis==='object'?globalThis:this,function(){
 const DEFAULT_MODEL='claude-sonnet-4-6';
 const MAX_REQUEST_BYTES=32*1024*1024;
 const MAX_IMAGE_BYTES=5*1024*1024;
 function fail(message,code){const error=new Error(message);if(code)error.code=code;return error;}
 function validateConfig(value){
  if(!value||typeof value!=='object')throw fail('请先配置 Claude 的 API 地址、Key 和模型。');
  let url;try{url=new URL(String(value.base||'').trim());}catch{throw fail('请输入完整的 Claude API 地址。');}
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw fail('API 地址不能包含账号、查询参数或锚点。');
  if(url.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(url.hostname))throw fail('远程 API 请使用 HTTPS。');
  let base=url.href.replace(/\/+$/,'').replace(/\/(?:messages|chat\/completions)$/,'');
  if(new URL(base).pathname==='/')base+='/v1';
  const key=typeof value.key==='string'?value.key.trim():'';
  const model=typeof value.model==='string'?value.model.trim():'';
  if(!key||key.length>8192||/[\r\n\u0000]/.test(key))throw fail('请填写有效的 Claude API Key。');
  if(!model||model.length>200||/[\s\u0000-\u001f]/.test(model))throw fail('请填写服务商提供的完整模型 ID。');
  const protocol=value.protocol||'native';
  if(!['native','openai'].includes(protocol))throw fail('请选择 Claude 原生接口或 OpenAI 兼容接口。');
  const apiVersion=value.apiVersion||'2023-06-01';
  if(!['2023-06-01','2026-10-21'].includes(apiVersion))throw fail('Claude API 版本无效。');
  return {base,key,model,protocol,apiVersion};
 }
 function headersFor(config){
  if(config.protocol==='openai')return {Authorization:'Bearer '+config.key};
  return {'anthropic-version':config.apiVersion,...(config.apiVersion==='2026-10-21'?{Authorization:'Bearer '+config.key}:{'x-api-key':config.key})};
 }
 function imageData(image){
  const src=typeof image==='string'?image:image?.src;
  const match=typeof src==='string'&&/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(src);
  if(!match||match[2].length%4===1)throw fail('参考图必须为内嵌的 PNG、JPEG、WebP 或 GIF 图片。');
  const bytes=Math.floor(match[2].length*3/4)-(match[2].endsWith('==')?2:match[2].endsWith('=')?1:0);
  if(bytes>MAX_IMAGE_BYTES)throw fail('单张 Claude 参考图不能超过 5 MB，请先缩小图片。');
  return {src,mediaType:match[1],data:match[2]};
 }
 function buildRequest(value,input){
  const config=validateConfig(value),messages=input?.messages;
  if(!Array.isArray(messages)||!messages.length)throw fail('先输入要发送给 Claude 的内容。');
  if(messages.length>200)throw fail('当前对话已达到 200 条消息，请新建对话后继续。');
  if(messages[0]?.role!=='user'||messages.at(-1)?.role!=='user')throw fail('对话必须由用户消息开始，并以待发送的用户消息结束。');
  let imageCount=0;
  const converted=messages.map((message,index)=>{
   if(!message||!['user','assistant'].includes(message.role)||typeof message.text!=='string')throw fail('第 '+(index+1)+' 条对话内容无效。');
   const images=message.images===undefined?[]:message.images;
   if(!Array.isArray(images))throw fail('参考图列表无效。');
   if(message.role==='assistant'&&images.length)throw fail('Claude 回复中不能包含待上传的参考图。');
   if(!message.text.trim()&&!images.length)throw fail('对话包含空白消息，请先输入内容。');
   if(images.length>10)throw fail('每条消息最多添加 10 张参考图。');
   imageCount+=images.length;if(imageCount>100)throw fail('当前对话的参考图总数超过 100 张，请新建对话后继续。');
   const content=[];
   for(const item of images){
    const image=imageData(item);
    if(config.protocol==='native')content.push({type:'image',source:{type:'base64',media_type:image.mediaType,data:image.data}});
    else content.push({type:'image_url',image_url:{url:image.src}});
   }
   if(message.text.trim())content.push({type:'text',text:message.text});
   return {role:message.role,content:config.protocol==='openai'&&!images.length?message.text:content};
  });
  const maxTokens=input.maxTokens===undefined?4096:Number(input.maxTokens);
  if(!Number.isInteger(maxTokens)||maxTokens<1||maxTokens>32768)throw fail('回复长度必须为 1 至 32768 之间的整数。');
  const body={model:config.model,messages:converted,max_tokens:maxTokens,stream:false};
  if(new TextEncoder().encode(JSON.stringify(body)).byteLength>MAX_REQUEST_BYTES)throw fail('当前对话超过 32 MB，请新建对话或减少参考图。');
  return {target:config.base+(config.protocol==='native'?'/messages':'/chat/completions'),method:'POST',headers:{...headersFor(config),'Content-Type':'application/json'},body};
 }
 function parseResponse(data,protocol='native'){
  if(!data||typeof data!=='object')throw fail('Claude 返回内容无法识别。');
  if(data.error)throw fail(String(data.error.message||data.message||'Claude 返回了错误。'));
  let text='',stopReason='';
  if(protocol==='native'){
   if(!Array.isArray(data.content))throw fail('没有收到 Claude 文字回复，请核对接口类型和模型。');
   text=data.content.filter(block=>block?.type==='text'&&typeof block.text==='string').map(block=>block.text).join('\n');
   stopReason=String(data.stop_reason||'');
  }else{
   const choice=data.choices?.[0],content=choice?.message?.content;
   if(typeof content==='string')text=content;
   else if(Array.isArray(content))text=content.filter(block=>block?.type==='text'&&typeof block.text==='string').map(block=>block.text).join('\n');
   stopReason=String(choice?.finish_reason||'');
  }
  if(!text.trim())throw fail('接口未返回可显示的文字；请确认模型支持文本对话。');
  return {text,stopReason,truncated:['max_tokens','length','model_context_window_exceeded'].includes(stopReason)};
 }
 function safeReason(message,key){
  let text=String(message||'请求失败。');if(key)text=text.split(key).join('[Key 已隐藏]');return text.slice(0,700);
 }
 async function send(config,spec,options={}){
  const controller=new AbortController();let timedOut=false;
  const abort=()=>controller.abort();
  if(options.signal?.aborted)controller.abort();else options.signal?.addEventListener('abort',abort,{once:true});
  const timeoutMs=Number.isFinite(options.timeoutMs)?Math.max(1,options.timeoutMs):(spec.method==='GET'?20000:180000);
  const timer=setTimeout(()=>{timedOut=true;controller.abort();},timeoutMs);
  const headers={...spec.headers};
  if(options.relay)headers['X-Canvas-Target']=spec.target;
  else if(config.protocol==='native'&&new URL(config.base).hostname==='api.anthropic.com')headers['anthropic-dangerous-direct-browser-access']='true';
  try{
   const response=await fetch(options.relay?'/__api':spec.target,{method:spec.method,headers,body:spec.body===undefined?undefined:JSON.stringify(spec.body),signal:controller.signal,credentials:'omit',cache:'no-store',redirect:'error'});
   let data;try{data=await response.json();}catch(error){if(controller.signal.aborted)throw error;throw fail('接口返回非 JSON 内容（HTTP '+response.status+'），请检查 API 地址。');}
   if(!response.ok||data?.error){const reason=safeReason(data?.error?.message||data?.message||'请求失败',config.key);throw fail('HTTP '+response.status+' · '+reason,'HTTP_'+response.status);}
   if(controller.signal.aborted)throw fail('请求已停止。','ABORTED');
   return data;
  }catch(error){
   if(controller.signal.aborted)throw fail(timedOut?'等待 Claude 超时。请求可能已处理，未自动重发。':'已停止等待。请求可能已处理，未自动重发。',timedOut?'TIMEOUT':'ABORTED');
   if(error instanceof TypeError)throw fail('无法连接 Claude 服务商。请检查地址、网络和接口设置；未自动重发。','NETWORK');
   const clean=fail(safeReason(error?.message,config.key),error?.code);throw clean;
  }finally{clearTimeout(timer);options.signal?.removeEventListener('abort',abort);}
 }
 async function request(value,input,options){
  const config=validateConfig(value),spec=buildRequest(config,input);
  const data=await send(config,spec,options);
  try{return parseResponse(data,config.protocol);}catch(error){throw fail(safeReason(error.message,config.key),error.code);}
 }
 async function testConnection(value,options){
  const config=validateConfig(value);
  const data=await send(config,{target:config.base+'/models',method:'GET',headers:headersFor(config)},options);
  const list=Array.isArray(data.data)?data.data:Array.isArray(data.models)?data.models:null;
  if(!list)throw fail('接口已响应，但模型列表格式无法识别。');
  return {models:list.map(item=>typeof item==='string'?item:item?.id||item?.name).filter(id=>typeof id==='string'&&id.length<=200)};
 }
 return Object.freeze({DEFAULT_MODEL,validateConfig,buildRequest,parseResponse,request,testConnection});
});
