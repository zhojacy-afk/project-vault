'use strict';
(() => {
const Refs = CanvasReferences;
const shortcutKey=window.liubaiCredentials?.platform==='darwin'?'Command':'Ctrl';
const $ = id => document.getElementById(id);
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const uid = () => crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
const state = {boardId:uid(),nodes:[], title:'我的灵感画布', view:{x:0,y:0,z:1}, selected:null, tool:'select'};
let config = {profileId:'gpt',family:'gpt',base:'',key:'',model:'gpt-image-2',protocol:'images',geminiSchema:'imageConfig',editPath:'/images/edits',modelsPath:'/models',extra:{},waitMinutes:15,pollPath:'',asyncMode:false};
let undoStack=[], redoStack=[], drag=null, spaceDown=false, db=null, relay=false, toastTimer, saveTimer, saveQueue=Promise.resolve();
let dbReady, initialized=false, storageBlocked=false;
const desktopStorage=window.liubaiStorage;
// Original image strings are immutable. History and pending saves only copy metadata.
const savedImages=new Map();
const cloneNode=n=>n.kind==='image'?{...n}:structuredClone(n);
const cloneContent=value=>({nodes:value.nodes.map(cloneNode),title:value.title});
const cloneBoard=()=>({...board(),...cloneContent(state),view:{...state.view}});
function rememberImages(data,assets){for(const n of data.nodes)if(n.kind==='image'&&assets?.[n.id])savedImages.set(n.id,{src:n.src,assetId:assets[n.id]});}
function pruneImages(){const keep=new Set([state,...undoStack,...redoStack].flatMap(value=>value.nodes.map(n=>n.id)));for(const id of savedImages.keys())if(!keep.has(id))savedImages.delete(id);}
function compactBoard(data){return {...data,nodes:data.nodes.map(n=>{const cached=savedImages.get(n.id);if(n.kind!=='image'||cached?.src!==n.src)return n;const {src,...meta}=n;return {...meta,assetId:cached.assetId};})};}
const preparingChats=new Set();
const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const safeName = () => (state.title || '留白画布').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,60);
const selected = () => selectionIds().length===1?state.nodes.find(n=>n.id===state.selected):undefined;
function toast(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,4500);}
function board(){return {version:3,boardId:state.boardId,title:state.title,nodes:state.nodes,view:state.view};}
function snapshot(){return cloneContent(state);}
function checkpoint(){undoStack.push(snapshot());if(undoStack.length>25)undoStack.shift();redoStack=[];pruneImages();updateHistory();}
function updateHistory(){$('undoButton').disabled=!undoStack.length;$('redoButton').disabled=!redoStack.length;}
function restoreHistory(from,to){if(!from.length)return;closeMentions();to.push(snapshot());Object.assign(state,cloneContent(from.pop()));selectOnly(null);linkSourceId=null;linkSourceAnchor=null;linkDrag=null;wirePress=null;hoverAnchor=null;render();updateHistory();save();}
function changed(){render();save();}
function writeCache(store,key,data){return new Promise((resolve,reject)=>{
 if(!db)return reject(new Error('本地缓存不可用。'));
 const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(data,key);
 tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error||new Error('本地缓存写入失败。'));
});}
function queueBoardSave(data){
 const pending=saveQueue.then(async()=>{
  if(storageBlocked)throw new Error('存档未能安全恢复，已停止覆盖。请先导出当前项目。');
  await dbReady;
  if(desktopStorage){const result=await desktopStorage.saveBoard(compactBoard(data));rememberImages(data,result?.assets);pruneImages();}
  else await writeCache('boards','current',data);
  $('saveState').textContent='已自动保存到本机';
 });
 saveQueue=pending.catch(()=>{$('saveState').textContent='保存失败，请重试或导出项目';});
 return pending;
}
function save(){if(!initialized||storageBlocked)return;clearTimeout(saveTimer);$('saveState').textContent='正在保存…';saveTimer=setTimeout(()=>{if(drag){save();return;}void queueBoardSave(cloneBoard()).catch(e=>toast(e.message));},350);}
function validateBoard(value){
 if(!value||![1,2,3].includes(value.version)||!Array.isArray(value.nodes)||value.nodes.length>200)throw new Error('这不是有效的留白项目文件，最多支持 200 个元素。');
 const seen=new Set();const nodes=value.nodes.map(n=>{
  if(!n||!['image','note','chat'].includes(n.kind)||typeof n.id!=='string'||seen.has(n.id))throw new Error('项目中存在无效或重复元素。');seen.add(n.id);
  if(!['x','y','w','h'].every(k=>Number.isFinite(n[k]))||Math.abs(n.x)>1e6||Math.abs(n.y)>1e6||n.w<40||n.h<40||n.w>8000||n.h>8000)throw new Error('项目中的元素尺寸或坐标无效。');
  const clean={id:n.id,kind:n.kind,x:n.x,y:n.y,w:n.w,h:n.h,title:String(n.title||'未命名').slice(0,100)};
  if(n.kind==='image'){
   if(typeof n.src!=='string'||!/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(n.src))throw new Error('项目图片必须为内嵌的 PNG、JPEG 或 WebP。');
   Object.assign(clean,{src:n.src,prompt:String(n.prompt||'').slice(0,10000)});
  }else if(n.kind==='chat'){Object.assign(clean,{w:clamp(n.w,400,1200),h:clamp(n.h,376,1000),prompt:String(n.prompt||'').slice(0,10000),profileId:Object.hasOwn(defaults,n.profileId)?n.profileId:'gpt',count:clamp(Math.floor(Number(n.count)||1),1,5),...Refs.normalize(n),options:cleanChatOptions(n.options||{}),lastBatchId:typeof n.lastBatchId==='string'?n.lastBatchId:null});
  }else Object.assign(clean,{text:String(n.text||'').slice(0,5000),font:clamp(Number(n.font)||22,12,160),color:/^#[0-9a-f]{6}$/i.test(n.color)?n.color:'#f1eddf'});
  return clean;
 });
 const v=value.view||{};return {boardId:typeof value.boardId==='string'?value.boardId:state.boardId,nodes,title:String(value.title||'我的灵感画布').slice(0,60),view:{x:Number.isFinite(v.x)?clamp(v.x,-1e6,1e6):0,y:Number.isFinite(v.y)?clamp(v.y,-1e6,1e6):0,z:clamp(Number(v.z)||1,.1,4)}};
}
let viewFrame=0,paintedZoom=null;
function scheduleView(){if(!viewFrame)viewFrame=requestAnimationFrame(()=>{viewFrame=0;applyView();});}
function applyView(){
 if(viewFrame){cancelAnimationFrame(viewFrame);viewFrame=0;}
 const v=state.view,world=$('world'),grid=$('canvasGrid'),period=24*v.z;
 world.style.transform=`translate3d(${v.x}px,${v.y}px,0) scale(${v.z})`;
 grid.style.transform=`translate3d(${v.x%period}px,${v.y%period}px,0)`;
 if(paintedZoom!==v.z){paintedZoom=v.z;world.style.setProperty('--inverse-zoom',1/v.z);grid.style.backgroundSize=`${period}px ${period}px`;$('zoomReset').textContent=Math.round(v.z*100)+'%';}
}
function renderInspector(){const n=selected();$('inspector').hidden=!n||n.kind==='chat';if(!n||n.kind==='chat')return;
 $('inspectorType').textContent=n.kind==='image'?'图片属性':'文字属性';$('nodeTitle').value=n.title;
 for(const k of ['x','y','w','h'])$('node'+k.toUpperCase()).value=Math.round(n[k]);
 $('noteFields').hidden=n.kind!=='note';$('imageFields').hidden=n.kind!=='image';
 if(n.kind==='note'){$('noteText').value=n.text;$('noteFont').value=n.font;}else{$('imagePrompt').textContent=n.prompt||'本地上传的图片';}
}
function center(){const r=$('workspace').getBoundingClientRect();return {x:(r.width/2-state.view.x)/state.view.z,y:(r.height/2-state.view.y)/state.view.z};}
function addNote(){if(state.nodes.length>=200)return toast('一个项目最多支持 200 个元素。');checkpoint();const p=center();const n={id:uid(),kind:'note',x:p.x-155,y:p.y-110,w:310,h:220,title:'一个新想法',text:'把灵感写在这里。\n\n每一个好想法，\n都值得一点留白。',font:22,color:'#f1eddf'};state.nodes.push(n);selectOnly(n.id);changed();$('noteText').focus();$('noteText').select();}
function removeNode(){
 const ids=selectionIds();if(!ids.length||marquee)return;
 checkpoint();state.nodes=state.nodes.filter(n=>!ids.includes(n.id));selectOnly(null);
 closeMentions();linkSourceId=null;linkSourceAnchor=null;linkDrag=null;wirePress=null;hoverAnchor=null;
 changed();toast('已删除 '+ids.length+' 个元素，'+shortcutKey+'+Z 可恢复');
}
function duplicate(){const n=selected();if(!n)return;if(state.nodes.length>=200)return toast('一个项目最多支持 200 个元素。');checkpoint();const copy={...cloneNode(n),lastBatchId:null,id:uid(),x:n.x+32,y:n.y+32,title:n.title+' 副本'};const cached=savedImages.get(n.id);if(cached?.src===copy.src)savedImages.set(copy.id,cached);state.nodes.push(copy);selectOnly(copy.id);changed();}
function setTool(t){state.tool=t;$('selectTool').classList.toggle('active',t==='select');$('handTool').classList.toggle('active',t==='hand');$('selectTool').setAttribute('aria-pressed',t==='select');$('handTool').setAttribute('aria-pressed',t==='hand');$('workspace').classList.toggle('panning',t==='hand'||spaceDown);}
function zoomAt(z,cx,cy){const r=$('workspace').getBoundingClientRect();const x=cx??r.width/2,y=cy??r.height/2;const old=state.view.z;z=clamp(z,.1,4);state.view.x=x-(x-state.view.x)/old*z;state.view.y=y-(y-state.view.y)/old*z;state.view.z=z;applyView();save();}
function bounds(nodes=state.nodes){if(!nodes.length)return null;return {left:Math.min(...nodes.map(n=>n.x)),top:Math.min(...nodes.map(n=>n.y)),right:Math.max(...nodes.map(n=>n.x+n.w)),bottom:Math.max(...nodes.map(n=>n.y+n.h))};}
function fit(){const b=bounds();if(!b){state.view={x:0,y:0,z:1};applyView();return;}const r=$('workspace').getBoundingClientRect(),availW=r.width-160,availH=r.height-160;state.view.z=clamp(Math.min(availW/(b.right-b.left+80),availH/(b.bottom-b.top+80)),.1,1.5);state.view.x=r.width/2-(b.left+b.right)/2*state.view.z;state.view.y=r.height/2-(b.top+b.bottom)/2*state.view.z;applyView();save();}
function reader(blob){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(new Error('读取图片失败。'));r.readAsDataURL(blob);});}
function loadImage(src){return new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(new Error('图片无法解码，请检查接口返回内容。'));img.src=src;});}
async function imageNode(src,title,prompt='',offset=0){const img=await loadImage(src);const p=center(),w=Math.min(440,img.naturalWidth),h=w*img.naturalHeight/img.naturalWidth;return {id:uid(),kind:'image',src,title,prompt,x:p.x-w/2+offset,y:p.y-h/2+offset,w:Math.max(40,w),h:Math.max(40,h)};}
async function uploadImages(files,point){const accepted=[...files].filter(f=>['image/png','image/jpeg','image/webp'].includes(f.type));if(!accepted.length)return toast('请选择 PNG、JPG 或 WebP 图片。');if(state.nodes.length+accepted.length>200)return toast('一个项目最多支持 200 个元素。');const items=[];for(const [i,file] of accepted.entries()){try{if(file.size>20*1024*1024)throw new Error(file.name+' 超过 20 MB，请缩小后上传。');const n=await imageNode(await reader(file),file.name.replace(/\.[^.]+$/,''),'',i*32);if(point){n.x=point.x+i*32;n.y=point.y+i*32;}items.push(n);}catch(e){toast(e.message);}}if(items.length){checkpoint();state.nodes.push(...items);selectOnly(items.at(-1).id);changed();toast('已添加 '+items.length+' 张图片');}}
function download(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
async function downloadSelected(){const n=selected();if(n?.kind!=='image')return;const blob=await (await fetch(n.src)).blob();download(blob,n.title.replace(/[<>:"/\\|?*]/g,'_')+'.'+(blob.type.split('/')[1]||'png'));}
async function exportPNG(){
 const exportNodes=state.nodes.filter(n=>n.kind!=='chat'),b=bounds(exportNodes);if(!b)return toast('先添加图片或文字，再导出 PNG。');const btn=$('exportPNG');btn.disabled=true;
 try{const w=b.right-b.left+80,h=b.bottom-b.top+80,s=Math.min(1,8192/w,8192/h,Math.sqrt(24000000/(w*h)));const canvas=document.createElement('canvas');canvas.width=Math.ceil(w*s);canvas.height=Math.ceil(h*s);const ctx=canvas.getContext('2d');ctx.scale(s,s);ctx.fillStyle='#f6f5f1';ctx.fillRect(0,0,w,h);ctx.translate(40-b.left,40-b.top);
 for(const n of exportNodes){if(n.kind==='image'){ctx.drawImage(await loadImage(n.src),n.x,n.y,n.w,n.h);}else{ctx.save();ctx.beginPath();ctx.rect(n.x,n.y,n.w,n.h);ctx.clip();ctx.fillStyle=n.color;ctx.fillRect(n.x,n.y,n.w,n.h);ctx.fillStyle='#292d25';ctx.font=`${n.font}px "Segoe UI", "Microsoft YaHei", sans-serif`;ctx.textBaseline='top';let y=n.y+25;for(const para of n.text.split('\n')){let line='';for(const ch of para){if(ctx.measureText(line+ch).width>n.w-50&&line){ctx.fillText(line,n.x+25,y);y+=n.font*1.5;line=ch;}else line+=ch;}ctx.fillText(line,n.x+25,y);y+=n.font*1.5;}ctx.restore();}}
 const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(!blob)throw new Error('图片导出失败，请缩小画布后重试。');download(blob,safeName()+'.png');toast('PNG 已导出'+(s<1?'（为避免超大文件，已等比缩小）':''));
 }catch(e){toast(e.message);}finally{btn.disabled=false;$('exportMenu').hidden=true;}
}
function parseBase(raw){let url;try{url=new URL(raw.trim());}catch{throw new Error('请输入完整的 API 地址，例如 https://api.example.com/v1。');}if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new Error('API 地址必须为 HTTP(S) 地址，且不能包含账号、查询参数或锚点。');if(url.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(url.hostname))throw new Error('远程 API 请使用 HTTPS，以保护你的 Key。');return url.href.replace(/\/+$/,'');}
function endpoint(c,kind){const base=c.base.replace(/\/images\/(generations|edits)$/,'');return kind==='generate'?(/\/images\/generations$/.test(c.base)?c.base:c.base+'/images/generations'):base+(kind==='edit'?c.editPath:c.modelsPath);}
function setSettingsStatus(msg,error=false){$('settingsStatus').hidden=false;$('settingsStatus').textContent=msg;$('settingsStatus').classList.toggle('error',error);}
function refreshConnection(){const ready=!!(config.base&&config.key&&config.model);$('openSettings').classList.toggle('connected',ready);$('connectionLabel').textContent=ready?'已配置模型':'连接模型';refreshChats();}
async function requestAPI(c,kind,body,signal){const headers=authHeaders(c);if(!(body instanceof FormData)&&body!==undefined)headers['Content-Type']='application/json';const target=endpoint(c,kind);if(relay)headers['X-Canvas-Target']=target;let response;
 try{response=await fetch(relay?'/__api':target,{method:kind==='models'?'GET':'POST',headers,body:body instanceof FormData?body:body===undefined?undefined:JSON.stringify(body),signal,credentials:'omit',cache:'no-store',redirect:'error'});}catch(e){if(e.name==='AbortError'||signal?.aborted)throw new Error('请求已取消或超时。');throw new Error(relay?'无法连接服务商，请检查 API 地址和网络。':'连接失败。请检查地址、网络及服务商的浏览器跨域（CORS）设置；不支持跨域时请使用下载包中的本地运行版。');}
 let data;try{data=await response.json();}catch{throw new Error('接口返回了非 JSON 内容（HTTP '+response.status+'），请检查地址。');}
 if(!response.ok){let reason=String(data.error?.message||data.message||'请求失败').slice(0,500);if(c.key)reason=reason.replaceAll(c.key,'[Key 已隐藏]');throw new Error('HTTP '+response.status+' · '+reason);}
 return data;
}
async function testConnection(){
 let c;try{c=readConfig();}catch(e){return setSettingsStatus(e.message,true);}
 $('testConnection').disabled=true;setSettingsStatus('正在测试连接…');
 const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),20000);
 try{
  const data=await requestAPI(c,'models',undefined,abort.signal);
  if(!Array.isArray(data.models)&&!Array.isArray(data.data))throw new Error('接口已响应，但返回内容无法识别，请核对 API 地址。');
  setSettingsStatus('连接成功。图片生成权限以实际出图为准。');
 }catch(e){setSettingsStatus(e.message.includes('404')?'服务商不支持连接测试，可保存配置后生成图片。':e.message,true);}
 finally{clearTimeout(timer);$('testConnection').disabled=false;}
}
async function responseImage(item,signal){
 if(typeof item.b64_json==='string'){const format=String(item.output_format||'png').replace('jpg','jpeg');const mime=['png','jpeg','webp'].includes(format)?format:'png';return 'data:image/'+mime+';base64,'+item.b64_json.replace(/\s/g,'');}
 if(typeof item.url==='string'){const url=new URL(item.url);if(url.protocol!=='https:')throw new Error('服务商返回的图片链接必须使用 HTTPS。');let res;try{res=await fetch(relay?'/__image':url.href,{headers:relay?{'X-Canvas-Target':url.href}:{},signal,credentials:'omit',redirect:'error'});}catch{throw new Error('图片已生成，但暂时无法下载。可稍后在生成记录中取回图片。');}if(!res.ok)throw new Error('下载生成图片失败（HTTP '+res.status+'）。');const blob=await res.blob();if(blob.size>30*1024*1024)throw new Error('生成图片超过 30 MB，请调低尺寸。');if(!['image/png','image/jpeg','image/webp'].includes(blob.type))throw new Error('返回的图片不是 PNG、JPEG 或 WebP。');return reader(blob);}
 throw new Error('接口未返回 data[].b64_json 或 data[].url 图片数据。');
}
const P=window.CanvasProtocol;
const taskDescription=t=>window.CanvasTaskStatus.describe(t);
let tasks=[];const waitingTasks=new Map();
async function flushBoard(){clearTimeout(saveTimer);if(storageBlocked)throw Object.assign(new Error('存档恢复失败，原文件已保留；当前临时内容尚未保存。'),{code:'STORAGE_RECOVERY_FAILED'});if(!initialized)throw new Error('画布尚未完成恢复，请稍候。');return queueBoardSave(cloneBoard());}
desktopStorage?.onFlush(async()=>{try{await flushBoard();return null;}catch(e){return {message:String(e.message||e),code:e.code||''};}});
async function taskWrite(task){
 if(storageBlocked||(!db&&!desktopStorage))throw new Error('无法保存任务记录，请先恢复本地存储。请求尚未提交。');
 task.updatedAt=Date.now();renderTasks();refreshChats();
 const data=structuredClone(task);
 if(desktopStorage){await desktopStorage.saveTask(data);await writeCache('tasks',task.id,data).catch(()=>{});}
 else await writeCache('tasks',task.id,data);
}
function taskNote(task,message){task.message=message;renderTasks();refreshChats();}
function renderTasks(){
 $('taskCount').textContent=String(tasks.filter(t=>t.status!=='done').length);$('taskList').replaceChildren();
 if(!tasks.length){const p=document.createElement('p');p.className='small-copy';p.textContent='生成记录会保存在这里。断线后可继续查询或取回图片。';$('taskList').append(p);}
 for(const t of [...tasks].sort((a,b)=>b.createdAt-a.createdAt)){
  const card=document.createElement('article');card.className='task-card';card.dataset.taskId=t.id;
  const description=taskDescription(t),head=document.createElement('div');head.className='task-heading';const status=document.createElement('strong');status.textContent=description.label;status.className='task-state '+description.severity;
  const statusLine=document.createElement('div');statusLine.className='task-status-line';const cause=document.createElement('small');cause.className='task-cause';cause.textContent='· '+description.reason;statusLine.append(status,cause);
  const time=document.createElement('small');time.className='task-time';time.textContent=new Date(t.createdAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});head.append(statusLine,time);
  const title=document.createElement('p');title.className='task-prompt';title.textContent=t.prompt;
  const info=document.createElement('p');info.className='small-copy';info.textContent=description.detail+' '+description.action;
  const meta=document.createElement('small');meta.className='task-meta';meta.textContent=t.model+(t.remoteId?' · 任务 '+t.remoteId:'');
  const actions=document.createElement('div');actions.className='task-actions';
  const addAction=(label,fn)=>{const b=document.createElement('button');b.className='button';b.textContent=label;b.disabled=waitingTasks.has(t.id);b.onclick=fn;actions.append(b);};
  if(t.result)addAction(t.status==='done'?'重新加入画布':'取回图片',()=>resumeTask(t));
  else if(description.resumable)addAction('继续查询',()=>resumeTask(t));
  addAction('复用提示词',()=>{$('tasksDialog').close();createChat(center(),t.prompt);});
  const details=document.createElement('details');const summary=document.createElement('summary');summary.textContent='请求记录';const pre=document.createElement('pre');pre.textContent=JSON.stringify({id:t.id,model:t.model,status:t.status,statusDescription:description.label,reason:description.reason,stage:t.issue?.stage||t.stage||null,errorCode:t.issue?.code||null,httpStatus:t.issue?.httpStatus||null,endpoint:t.target,references:t.references||[],createdAt:new Date(t.createdAt).toISOString(),startedAt:t.startedAt?new Date(t.startedAt).toISOString():null,queuePosition:t.queuePosition||null,transport:t.transport||null,remoteId:t.remoteId||null,message:t.message},null,2);details.append(summary,pre);
  card.append(head,title,info,meta,actions,details);$('taskList').append(card);
 }
}
function taskFetch(url,init={},timeout=30000){const abort=new AbortController();const signal=init.signal;const cancel=()=>abort.abort();let timedOut=false;if(signal?.aborted)abort.abort();else signal?.addEventListener('abort',cancel,{once:true});const timer=setTimeout(()=>{timedOut=true;abort.abort();},timeout);return fetch(url,{...init,signal:abort.signal,credentials:'omit',cache:'no-store',redirect:'error'}).catch(e=>{if(timedOut&&!signal?.aborted){const err=new Error('请求等待超时。');err.code='REQUEST_TIMEOUT';throw err;}throw e;}).finally(()=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);});}
function nap(ms,signal){return new Promise((resolve,reject)=>{const stop=()=>{clearTimeout(timer);reject(new DOMException('已暂停','AbortError'));};const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},ms);if(signal.aborted)stop();else signal.addEventListener('abort',stop,{once:true});});}
function startWaiting(t){const controller=new AbortController();delete t.issue;waitingTasks.set(t.id,{controller,task:t});renderTasks();refreshChats();return controller.signal;}
function endWaiting(t){waitingTasks.delete(t.id);renderTasks();refreshChats();save();}
function authHeaders(c){return c.family==='gemini'&&c.protocol!=='images'?{'x-goog-api-key':c.key}:{Authorization:'Bearer '+c.key};}
async function readJSON(res,c){let data;try{data=await res.json();}catch{throw new Error('接口响应无法识别，结果待确认。');}if(!res.ok){const err=new Error('HTTP '+res.status+' · '+String(data.error?.message||data.message||'服务商未返回结果。').replaceAll(c.key||'\0','[Key 已隐藏]').slice(0,500));err.definitive=P.rejectedHTTP(res.status);err.httpStatus=res.status;throw err;}return data;}
async function directRequest(c,target,body,signal,method='POST'){
 const headers=authHeaders(c);if(body!==undefined&&!(body instanceof FormData))headers['Content-Type']='application/json';if(relay)headers['X-Canvas-Target']=target;
 const res=await taskFetch(relay?'/__api':target,{method,headers,body:body instanceof FormData?body:body===undefined?undefined:JSON.stringify(body),signal},method==='POST'?c.waitMinutes*60000:30000);
 return readJSON(res,c);
}
async function collectResult(t,signal,manual=false){
 t.stage='download';
 const resultBoardId=state.boardId;
 if(t.boardId!==state.boardId&&!manual){t.status='ready';taskNote(t,'图片已返回，可在生成记录中加入当前画布。');await taskWrite(t);return;}
 const result=P.inspect(t.result);if(result.kind!=='images')throw new Error('已保存响应，但未找到图片。');
 for(const [index,item]of result.images.entries()){
  const id='result-'+t.id+'-'+index;if(state.nodes.some(n=>n.id===id))continue;
  if(state.nodes.length>=200)throw new Error('画布元素已达上限，图片结果已保留。');
  const src=await responseImage(item,signal);const n=await imageNode(src,t.prompt.slice(0,32),t.prompt,index*35);n.id=id;
  if(state.boardId!==resultBoardId){t.status='ready';taskNote(t,'图片已返回，切换画布后可从记录中取回。');await taskWrite(t);return;}
  if(t.placement){n.x=t.placement.x+index*35;n.y=t.placement.y+index*35;}for(let shift=0;shift<200&&state.nodes.some(other=>n.x<other.x+other.w+24&&n.x+n.w+24>other.x&&n.y<other.y+other.h+24&&n.y+n.h+24>other.y);shift++)n.x+=n.w+45;checkpoint();state.nodes.push(n);changed();
 }
 t.stage='save';await flushBoard();t.status='done';delete t.issue;taskNote(t,'图片已加入画布，原始结果保留在生成记录中。');await taskWrite(t);toast('图片已加入画布');
}
async function handlePayload(t,payload,c,signal,manual){
 const parsed=P.inspect(payload);
 if(parsed.kind==='images'){t.result=payload;t.status='ready';taskNote(t,'图片已返回，正在保存到画布…');await taskWrite(t);await collectResult(t,signal,manual);return true;}
 if(parsed.kind==='failed'){const e=new Error(parsed.message);e.definitive=true;throw e;}
 if(parsed.kind==='task'){t.remoteId=parsed.id;t.status='running';taskNote(t,'服务商已接收任务，正在查询结果。');await taskWrite(t);return false;}
 t.status='unknown';t.issue={code:'UNRECOGNIZED_RESPONSE',stage:'response'};taskNote(t,'服务商返回了未识别的响应。未重新提交生成，请查看服务商记录。');t.responseSummary=JSON.stringify(payload).slice(0,2000);await taskWrite(t);return true;
}
async function followTask(t,c,signal,manual=false){
 let deadline=Date.now()+c.waitMinutes*60000;
 while(!signal.aborted&&(t.status==='queued'||Date.now()<deadline)){
  if(t.result){await collectResult(t,signal,manual);return;}
  if(t.remoteId){
   if(!t.pollPath){t.status='paused';t.issue={code:'POLL_NOT_CONFIGURED',stage:'remote_poll'};taskNote(t,'已保留服务商任务编号。配置异步查询路径后可继续查询，不会重新生成。');await taskWrite(t);return;}
   if(!c.key)throw new Error('请重新填写此服务商的 Key，然后继续查询。');
   t.stage='remote_poll';const payload=await directRequest(c,P.pollURL(t.base,t.pollPath,t.remoteId),undefined,signal,'GET');
   if(await handlePayload(t,payload,c,signal,manual))return;
  }else if(t.local){
   t.stage='local_poll';const res=await taskFetch('/__jobs/'+t.id,{signal});if(!res.ok){const e=new Error('未能读取本机任务记录（HTTP '+res.status+'），请确认本地服务仍在运行。');e.httpStatus=res.status;throw e;}const job=await res.json();
   if(t.status==='queued'||job.status==='queued')deadline=Date.now()+c.waitMinutes*60000;
   t.queuePosition=job.queuePosition||null;t.startedAt=job.startedAt||null;t.transport=job.transport||null;
   if(job.status==='received'){if(await handlePayload(t,job.payload,c,signal,manual))return;}
   else if(['unknown','rejected'].includes(job.status)){const e=new Error(job.message);e.definitive=job.status==='rejected';e.terminal=true;e.issue=job.issue||{stage:'upstream'};throw e;}
   else if(job.status==='queued'){t.status='queued';taskNote(t,'排队中 · 等待第 '+(t.queuePosition||1)+' 位；前一请求结束后自动提交。');}
   else{t.status='running';taskNote(t,'本机正在等待服务商返回。关闭画布窗口后任务仍会继续。');}
  }else return;
  await nap(3500,signal);
 }
 t.status='paused';t.issue={code:'VIEW_WAIT_TIMEOUT',stage:'wait'};taskNote(t,'等待已达到设定时长，任务保留。可稍后继续查询，不会重复生成。');await taskWrite(t);
}
async function taskError(t,e){const manual=e.name==='AbortError'&&t.issue?.code==='MANUAL_PAUSE';t.issue=manual?t.issue:{stage:t.stage,...e.issue,code:e.issue?.code||e.code||'',httpStatus:e.issue?.httpStatus||e.httpStatus||null};t.status=t.result?'ready':e.definitive?'failed':e.terminal?'unknown':t.remoteId||t.local?'paused':'unknown';taskNote(t,manual?'已暂停等待；生成可能仍在继续，可在记录中取回。':e.message||'连接中断，结果待确认。');try{await taskWrite(t);}catch(err){toast(err.message);}}
async function resumeTask(t){if(waitingTasks.has(t.id))return;const profile=(t.profileId?profiles[t.profileId]:Object.values(profiles).find(p=>p.family===t.family&&p.base===t.base&&p.model===t.model))||{...config,key:''};const c={...profile,base:t.base,model:t.model,family:t.family,protocol:t.protocol,waitMinutes:config.waitMinutes||15};if((t.remoteId||!t.local&&!t.result)&&(!c.key||profile.base!==t.base||profile.model!==t.model)){openSettings();return toast('请填回该任务所用接口和 Key。');}if(!t.pollPath&&c.pollPath)t.pollPath=c.pollPath;const signal=startWaiting(t);try{await followTask(t,c,signal,true);}catch(e){await taskError(t,e);}finally{endWaiting(t);}}
async function buildGeneration(c,prompt,references,spec){
 prompt=Refs.composePrompt(prompt,references);
 if(c.family==='gemini'&&c.protocol!=='images'){
  const parts=[{text:prompt}];for(const reference of references){parts.push({text:'参考图 @图'+reference.number+'（'+reference.title+'）'});const match=reference.src.match(/^data:(image\/[^;]+);base64,(.+)$/);if(!match)throw new Error('参考图数据无效。');parts.push({inlineData:{mimeType:match[1],data:match[2]}});}
  const image={aspectRatio:spec.ratio};if(!c.model.includes('2.5'))image.imageSize=spec.resolution;
  const generationConfig={responseModalities:['TEXT','IMAGE']};if(c.geminiSchema==='responseFormat')generationConfig.responseFormat={image};else generationConfig.imageConfig=image;
  return {target:c.base.replace(/\/+$/,'')+'/models/'+encodeURIComponent(c.model)+':generateContent',body:{...c.extra,contents:[{role:'user',parts}],generationConfig},spec};
 }
 const params=c.family==='gpt'?{size:spec.size,quality:spec.quality,output_format:spec.format,...spec.background?{background:spec.background}:{},...(spec.format!=='png'?{output_compression:spec.compression}:{})}:{size:spec.resolution==='4K'?'4096x4096':spec.resolution==='2K'?'2048x2048':'1024x1024',aspect_ratio:spec.ratio};
 let body,kind='generate';if(references.length){kind='edit';body=new FormData();for(const [k,v]of Object.entries({...c.extra,...params,model:c.model,prompt,n:1}))body.append(k,typeof v==='object'?JSON.stringify(v):String(v));for(const reference of references){const blob=await(await fetch(reference.src)).blob();body.append(references.length===1?'image':'image[]',blob,'reference-'+reference.number+'.'+(blob.type.split('/')[1]||'png'));}}else body={...c.extra,...params,model:c.model,prompt,n:1};
 let target=endpoint(c,kind);if(c.asyncMode){const u=new URL(target);u.searchParams.set('async','true');target=u.href;}return {target,body,spec};
}
async function generate(chatId){
 const chat=chatNode(chatId);if(!chat||busyChat(chatId))return;
 if(referenceUploading.has(chatId))return toast('参考图正在载入，请稍后生成。');
 preparingChats.add(chatId);try{
 activateChat(chatId);const c=structuredClone(profiles[chat.profileId]);
 if(!c.key||!c.base||!c.model){openSettings();return;}
 const prompt=chat.prompt.trim();if(!prompt){chatControl(chatId,'prompt')?.focus();return toast('先描述你想生成的画面。');}
 if(!initialized||storageBlocked||(!db&&!desktopStorage))return toast('本地任务记录尚未就绪，请稍后再试。');
 let spec;try{spec=readImageOptions(chat);}catch(e){return toast(e.message);}
 const references=resolvedReferences(chat).map(r=>({imageId:r.imageId,number:r.number,title:r.title,src:r.src}));
 const missing=Refs.missingMentions(prompt,references);
 if(missing.length){updateReferenceState(chatElement(chat.id),chat);chatControl(chatId,'prompt')?.focus();return toast('请先修正已移除的引用：'+missing.map(n=>Number.isSafeInteger(n)?'@图'+n:'无效的超长 @图编号').join('、'));}
 // Check the complete serialized request before any task is submitted.
 const submittedBoardId=state.boardId,total=clamp(Math.floor(chat.count)||1,1,5);refreshChats();
 const probe=await buildGeneration(c,prompt,references,spec);
 const bytes=probe.body instanceof FormData?(await new Response(probe.body).blob()).size:new Blob([JSON.stringify(probe.body)]).size;
 if(state.boardId!==submittedBoardId||chatNode(chatId)!==chat)return toast('画布或对话已变化，请重新生成。');
 if(bytes>40*1024*1024)return toast('参考图和提示词合计超过 40 MB，请缩小图片或减少参考图后再生成。');
 const batchId=uid();chat.lastBatchId=batchId;
 const batch=Array.from({length:total},(_,index)=>({id:uid(),batchId,index,total,chatId,boardId:submittedBoardId,prompt,references:references.map(({src,...r})=>r),model:c.model,profileId:c.profileId,family:c.family,protocol:c.protocol,base:c.base,pollPath:c.pollPath,status:'submitting',createdAt:Date.now(),local:relay,placement:{x:chat.x+chat.w+90+Math.floor(index/2)*490,y:chat.y+(index%2)*510}}));
 tasks.push(...batch);save();await Promise.allSettled(batch.map(t=>generateOne(t,c,references,spec)));
 }catch(e){toast(e.message);}finally{preparingChats.delete(chatId);refreshChats();}
}
async function generateOne(t,c,references,spec){
 const signal=startWaiting(t);
 try{
  t.stage='prepare';const {target,body}=await buildGeneration(c,t.prompt,references,spec);t.target=target;t.spec=spec;await flushBoard();await taskWrite(t);taskNote(t,'正在提交生成请求…');t.stage='submit';
  if(relay){const headers={...authHeaders(c),'X-Canvas-Target':target,'X-Canvas-Wait':String(c.waitMinutes)};if(!(body instanceof FormData))headers['Content-Type']='application/json';
   const res=await taskFetch('/__jobs/'+t.id,{method:'PUT',headers,body:body instanceof FormData?body:JSON.stringify(body),signal},120000);const accepted=await readJSON(res,c);t.status=accepted.status==='queued'?'queued':'running';await taskWrite(t);await followTask(t,c,signal);
  }else{const payload=await directRequest(c,target,body,signal);if(!await handlePayload(t,payload,c,signal,false))await followTask(t,c,signal);}
 }catch(e){await taskError(t,e);}finally{endWaiting(t);}
}
async function initTasks(){
 const cached=db?await new Promise(resolve=>{const r=db.transaction('tasks').objectStore('tasks').getAll();r.onsuccess=()=>resolve(r.result||[]);r.onerror=()=>resolve([]);}):[];
 const durable=desktopStorage?await desktopStorage.loadTasks():[];
 const merged=new Map(cached.map(t=>[t.id,t]));for(const t of durable)merged.set(t.id,t);
 tasks=[...merged.values()];
 if(desktopStorage){const savedIds=new Set(durable.map(t=>t.id));for(const t of cached)if(!savedIds.has(t.id))await desktopStorage.saveTask(t);}
 for(const t of tasks){if(['submitting','queued','running'].includes(t.status)){t.status=t.local||t.remoteId?'paused':'unknown';t.issue={code:'VIEW_REOPENED',stage:'wait'};t.message=t.local?'任务已保留，点继续查询取回本机结果。':'页面曾关闭。生成结果待确认，不会自动重发。';}}
 renderTasks();refreshChats();
}
$('openTasks').onclick=()=>{renderTasks();$('tasksDialog').showModal();};$('closeTasks').onclick=()=>$('tasksDialog').close();

const defaults={
 gpt:{family:'gpt',base:'',key:'',model:'gpt-image-2',protocol:'images'},
 'gpt-alt':{family:'gpt',base:'',key:'',model:'gpt-image-1',protocol:'images'},
 gemini:{family:'gemini',base:'',key:'',model:'gemini-3.1-flash-image',protocol:'native'},
 'gemini-pro':{family:'gemini',base:'',key:'',model:'gemini-3-pro-image',protocol:'native'}
};
let profiles={},settingsDrafts={},settingsProfileId='gpt',settingsSaving=false;
let imageOptions={gpt:{size:'1024x1024',quality:'auto',format:'png',background:'',compression:90},gemini:{ratio:'1:1',resolution:'1K'}};
const commonConfig={editPath:'/images/edits',modelsPath:'/models',extra:{},waitMinutes:15,pollPath:'',asyncMode:false,geminiSchema:'imageConfig'};
const credentials=window.liubaiCredentials;
function persistConfig(){
 profiles[config.profileId]={...config};
 const safe=Object.fromEntries(Object.entries(profiles).map(([k,v])=>{const{key,...rest}=v;return[k,rest];}));
 localStorage.setItem('liubai-profiles',JSON.stringify(safe));localStorage.setItem('liubai-profile',config.profileId);localStorage.setItem('liubai-family',config.family);
 const{key,...rest}=config;localStorage.setItem('liubai-config',JSON.stringify(rest));
}
function useProfile(id){
 if(!defaults[id])return;profiles[config.profileId]={...config};config={...profiles[id],profileId:id,family:defaults[id].family};
 if(activeChat())activeChat().profileId=id;normalizeImageOptions();refreshConnection();refreshOptionsSummary();persistConfig();
}
function refreshProfileChoices(){
 refreshChats();
}
function renderSettingsProfiles(){
 $('settingsProfiles').replaceChildren();
 for(const [id,base]of Object.entries(defaults)){
  const draft=settingsDrafts[id],b=document.createElement('button');b.type='button';b.className='profile-choice';b.setAttribute('aria-pressed',String(id===settingsProfileId));
  const name=document.createElement('strong');name.textContent=draft.model||base.model;
  const status=document.createElement('span');status.textContent=draft.key?(profiles[id]?.key===draft.key&&profiles[id]?.base===draft.base&&profiles[id]?.model===draft.model?'已配置':'待保存'):'待填写 Key';
  b.append(name,status);b.disabled=settingsSaving;
  b.onclick=()=>{try{settingsDrafts[settingsProfileId]=readConfig(false);settingsProfileId=id;populateSettings();}catch(e){setSettingsStatus(e.message,true);}};
  $('settingsProfiles').append(b);
 }
}
async function initProfiles(){
 let stored={},legacy=null;
 try{stored=JSON.parse(localStorage.getItem('liubai-profiles')||'{}');legacy=JSON.parse(localStorage.getItem('liubai-config')||'null');}catch{}
 for(const [id,value]of Object.entries(defaults)){
  const prior=stored?.[id]||(legacy?.family===id?legacy:{});
  profiles[id]={...commonConfig,...value,...prior,profileId:id,family:value.family,key:''};
 }
 let id=localStorage.getItem('liubai-profile')||localStorage.getItem('liubai-family')||'gpt';if(!defaults[id])id='gpt';
 if(credentials){
  try{const saved=await credentials.load();for(const [id,value]of Object.entries(saved)){const c=profiles[id];if(c&&c.base===value.base&&c.model===value.model)c.key=value.key;}}
  catch(e){toast('读取已保存的 Key 失败：'+e.message);}
 }
 try{const opts=JSON.parse(localStorage.getItem('liubai-image-options')||'null');if(opts)imageOptions={...imageOptions,...opts};}catch{}
 for(const [id,value]of Object.entries(defaults))if(!imageOptions[id])imageOptions[id]={...imageOptions[value.family]};
 config={...profiles[id]};refreshProfileChoices();normalizeImageOptions();refreshOptionsSummary();
 $('keyStorageHint').textContent=credentials?'加密保存，下次自动填入':'仅在当前页面内存中使用';
 $('settingsIntro').textContent=credentials?'填写 API 地址、模型 ID 和 Key。保存一次，下次直接使用。':'每个模型单独配置；桌面版可加密记住 Key。';
}
function fillOptions(id,items,value){$(id).replaceChildren();for(const [v,label]of items){const op=document.createElement('option');op.value=v;op.textContent=label;$(id).append(op);}$(id).value=items.some(x=>x[0]===value)?value:(items[0]?.[0]||'');}
function refreshImageOptions(){
 const gemini=config.family==='gemini',opt=chatOptions()[config.profileId];$('gptOptions').hidden=gemini;$('geminiOptions').hidden=!gemini;$('optionsModel').textContent=config.model;
 if(!gemini){const modern=/gpt-image-2/.test(config.model);let sizes=[['auto','自动'],['1024x1024','1:1 · 1024 × 1024'],['1536x1024','3:2 · 1536 × 1024'],['1024x1536','2:3 · 1024 × 1536']];if(modern)sizes.push(['1152x1536','3:4 · 1152 × 1536'],['1536x2048','3:4 · 1536 × 2048'],['1536x864','16:9 · 1536 × 864'],['864x1536','9:16 · 864 × 1536'],['2048x2048','1:1 · 2048 × 2048'],['2560x1440','16:9 · 2560 × 1440'],['1440x2560','9:16 · 1440 × 2560'],['3840x2160','16:9 · 4K（实验）'],['custom','自定义尺寸']);fillOptions('imageSize',sizes,opt.size);
  const qualities=[['auto','自动'],['low','草稿 · low'],['medium','标准 · medium'],['high','精细 · high']];if(/gpt-image-2\.5/.test(config.model))qualities.push(['xhigh','超精细 · xhigh'],['max','最高 · max']);fillOptions('imageQuality',qualities,opt.quality);
  $('imageFormat').value=opt.format;$('imageCompression').value=opt.compression;const background=[['','使用模型默认值'],['opaque','不透明']];if(!/^gpt-image-2(?:-|$)/.test(config.model))background.push(['transparent','透明背景'],['auto','自动']);fillOptions('imageBackground',background,opt.background);updateCustomSize();
 }else{let ratios=['1:1','2:3','3:2','3:4','4:3','4:5','5:4','9:16','16:9','21:9'];if(/3\.1|nano-banana-2/.test(config.model))ratios.push('1:4','4:1','1:8','8:1');fillOptions('geminiRatio',ratios.map(x=>[x,x]),opt.ratio);const resolutions=config.model.includes('2.5')?['1K']:/3\.1.*flash-image/.test(config.model)?['1K','2K','4K','512']:['1K','2K','4K'];fillOptions('geminiResolution',resolutions.map(x=>[x,x==='512'?'0.5K · 512':x]),opt.resolution);}
}
function updateCustomSize(){$('customSizeFields').hidden=$('imageSize').value!=='custom';$('compressionField').hidden=$('imageFormat').value==='png';}
function normalizeImageOptions(){refreshImageOptions();if(config.family==='gpt')Object.assign(chatOptions()[config.profileId],{size:$('imageSize').value,quality:$('imageQuality').value,background:$('imageBackground').value});else Object.assign(chatOptions()[config.profileId],{ratio:$('geminiRatio').value,resolution:$('geminiResolution').value});}
function readImageOptions(chat=activeChat()){
 const profile=chat?profiles[chat.profileId]:config,opt=chatOptions(chat)[profile.profileId];if(profile.family==='gemini')return {...opt};
 let size=opt.size;if(size==='custom'){const w=Number(opt.width),h=Number(opt.height);if(!Number.isInteger(w)||!Number.isInteger(h)||w%16||h%16||Math.max(w,h)>3840||Math.min(w,h)<=0||w/h>3||h/w>3||w*h<655360||w*h>8294400)throw new Error('自定义尺寸须为 16 的倍数，比例在 1:3～3:1，最长边不超过 3840，总像素为 655,360～8,294,400。');size=w+'x'+h;}
 if(opt.background==='transparent'&&opt.format==='jpeg')throw new Error('透明背景请选择 PNG 或 WebP。');return {...opt,size};
}
function refreshOptionsSummary(){refreshChats();}
$('closeImageOptions').onclick=()=>$('imageOptionsDialog').close();
$('imageSize').onchange=$('imageFormat').onchange=updateCustomSize;
$('imageOptionsForm').onsubmit=e=>{e.preventDefault();const old=chatOptions()[config.profileId];chatOptions()[config.profileId]=config.family==='gpt'?{size:$('imageSize').value,quality:$('imageQuality').value,format:$('imageFormat').value,background:$('imageBackground').value,compression:clamp(Number($('imageCompression').value),0,100),width:Number($('customWidth').value),height:Number($('customHeight').value)}:{ratio:$('geminiRatio').value,resolution:$('geminiResolution').value};try{readImageOptions();if(activeChat())save();else localStorage.setItem('liubai-image-options',JSON.stringify(imageOptions));refreshOptionsSummary();$('imageOptionsDialog').close();}catch(err){chatOptions()[config.profileId]=old;toast(err.message);}};
function readConfig(requireKey=true){
 const current=settingsDrafts[settingsProfileId];
 const raw=$('apiBase').value.trim();
 const c={...current,base:raw?parseBase(raw):'',key:$('apiKey').value.trim(),model:$('imageModel').value.trim()};
 if(!c.model||/\s/.test(c.model))throw new Error('请填写有效的模型 ID。');
 if(!c.base){if(!requireKey&&!c.key)return c;throw new Error('请填写 API 地址。');}
 if(requireKey&&!c.key)throw new Error('请填写 API Key。');
 if(new URL(c.base).pathname==='/')c.base+=c.family==='gemini'&&c.protocol==='native'?'/v1beta':'/v1';
 return c;
}
function populateSettings(){
 const c=settingsDrafts[settingsProfileId];
 $('apiBase').value=c.base;$('apiKey').value=c.key;$('imageModel').value=c.model;
 $('settingsStatus').hidden=true;$('apiKey').type='password';$('toggleKey').textContent='显示';$('toggleKey').setAttribute('aria-label','显示密钥');
 renderSettingsProfiles();
}
function openSettings(){
 if(!Object.keys(profiles).length)return toast('正在读取模型配置，请稍候。');
 settingsDrafts=structuredClone(profiles);settingsProfileId=config.profileId;populateSettings();$('settingsDialog').showModal();
}
async function saveSettings(e){
 e.preventDefault();if(settingsSaving)return;
 try{
  settingsDrafts[settingsProfileId]=readConfig();settingsSaving=true;
  $('saveSettings').disabled=true;$('saveSettings').textContent='正在保存…';$('settingsForm').setAttribute('aria-busy','true');renderSettingsProfiles();
  if(credentials)for(const [id,c]of Object.entries(settingsDrafts))await credentials.save(id,{base:c.base,model:c.model,key:c.key});
  profiles=structuredClone(settingsDrafts);config={...profiles[settingsProfileId]};persistConfig();if(activeChat())config={...profiles[activeChat().profileId]};refreshProfileChoices();normalizeImageOptions();refreshOptionsSummary();refreshConnection();
  $('settingsDialog').close();toast(credentials?'模型和 Key 已保存，下次打开自动恢复。':'模型配置已保存，网页版 Key 仅在当前页面有效。');
 }catch(err){setSettingsStatus('保存未完成：'+err.message,true);}
 finally{settingsSaving=false;$('saveSettings').disabled=false;$('saveSettings').textContent='保存并使用';$('settingsForm').removeAttribute('aria-busy');renderSettingsProfiles();}
}

// Movable generation nodes. Only canvas data is persisted; credentials stay in profiles.
let activeChatId=null,linkDrag=null,linkSourceId=null,linkSourceAnchor=null,hoverAnchor=null,wirePress=null,lastWireAction=0;
const chatElement=id=>[...$('world').querySelectorAll('.node.chat')].find(el=>el.dataset.id===id);
const chatNode=id=>state.nodes.find(n=>n.id===id&&n.kind==='chat');
const activeChat=()=>chatNode(activeChatId);
const chatControl=(id,role)=>chatElement(id)?.querySelector('[data-role="'+role+'"]');
function chatOptions(n=activeChat()){return n?n.options:imageOptions;}
function cleanChatOptions(raw={}){
 const result={};
 for(const [id,d]of Object.entries(defaults)){
  const source=raw[id]||{},base=imageOptions[id]||imageOptions[d.family];
  result[id]={...base};
  for(const k of Object.keys(base)){
   if(typeof base[k]==='number'&&Number.isFinite(source[k]))result[id][k]=source[k];
   else if(typeof base[k]==='string'&&typeof source[k]==='string'&&source[k].length<40)result[id][k]=source[k];
  }
  for(const k of ['width','height'])if(Number.isFinite(source[k]))result[id][k]=source[k];
 }
 return result;
}
function activateChat(id){const n=chatNode(id);if(!n)return;activeChatId=id;config={...profiles[n.profileId]};selectOnly(id);refreshConnection();paintSelection();}
function createChat(point=center(),prompt=''){
 if(!initialized)return toast('画布正在加载，请稍候。');if(state.nodes.length>=200)return toast('一个项目最多支持 200 个元素。');
 checkpoint();const n={id:uid(),kind:'chat',x:point.x-240,y:point.y-55,w:480,h:376,title:'图片对话',prompt,profileId:config.profileId,count:1,references:[],nextReferenceNumber:1,options:cleanChatOptions(),lastBatchId:null};
 state.nodes.push(n);activateChat(n.id);changed();chatControl(n.id,'prompt')?.focus();return n;
}
function optionsLabel(n){const o=n.options[n.profileId],c=profiles[n.profileId];return c.family==='gemini'?`${o.ratio} · ${o.resolution}`:`${o.size==='custom'?'自定义':o.size} · ${{auto:'自动',low:'草稿',medium:'标准',high:'精细',xhigh:'超精细',max:'最高'}[o.quality]||'自动'}`;}
function chatTasks(n){return tasks.filter(t=>t.boardId===state.boardId&&t.chatId===n.id&&t.batchId===n.lastBatchId);}
function busyChat(id){return preparingChats.has(id)||[...waitingTasks.values()].some(w=>w.task.chatId===id&&w.task.boardId===state.boardId);}
function updateChat(el,n){
 const q=role=>el.querySelector('[data-role="'+role+'"]');
 q('title').textContent=n.title;q('prompt').setAttribute('aria-label',n.title+'的提示词');
 if(document.activeElement!==q('prompt'))q('prompt').value=n.prompt;
 const select=q('profile');if([...select.options].map(o=>o.textContent).join('|')!==Object.values(profiles).map(p=>p.model).join('|')){
  select.replaceChildren();for(const [id,c]of Object.entries(profiles)){const o=document.createElement('option');o.value=id;o.textContent=c.model;select.append(o);}
 }
 select.value=n.profileId;q('count').value=String(n.count);q('options').textContent=optionsLabel(n);
 updateReferenceState(el,n);
 const group=chatTasks(n),busy=busyChat(n.id),done=group.filter(t=>t.status==='done').length,failed=group.filter(t=>t.status==='failed').length,queued=group.filter(t=>t.status==='queued').length;
 q('generate').disabled=busy||referenceUploading.has(n.id);q('generate').textContent=referenceUploading.has(n.id)?'载入参考图…':busy?'生成中…':`生成 ${n.count} 张`;q('pause').hidden=!busy;
 const descriptions=group.map(taskDescription),resumable=group.some((t,i)=>['paused','unknown','ready'].includes(t.status)&&descriptions[i].resumable);
 q('resume').hidden=busy||!resumable;
 q('progress').textContent=group.length?(busy?`已完成 ${done} / ${group.length} 张${queued?' · '+queued+' 张排队中':' · 正在生成'}`:done===group.length?`${done} 张图片已加入画布`:failed===group.length?'生成未成功，请查看记录':`已完成 ${done} / ${group.length} 张${failed?' · '+failed+' 张未成功':resumable?' · 其余可继续查询':' · 其余结果待确认，请查看记录'}`):shortcutKey+' + Enter 生成 · 拖动标题可移动';
 q('progress').classList.toggle('error',!!failed);q('status').textContent=group.length?group.map((t,i)=>`${t.index+1}/${t.total} ${descriptions[i].label}：${descriptions[i].reason}`).join(' · '):'';q('status').title=q('status').textContent;
}
function refreshChats(){for(const n of state.nodes.filter(n=>n.kind==='chat')){const el=chatElement(n.id);if(el)updateChat(el,n);}}
function cleanReferenceAnchor(value){return {side:value?.side==='left'?'left':'right',ratio:Number.isFinite(value?.ratio)?clamp(value.ratio,0,1):.5};}
function sourcePoint(ref,anchor){const a=cleanReferenceAnchor(anchor);return {x:ref.x+(a.side==='left'?0:ref.w),y:ref.y+ref.h*a.ratio,side:a.side};}
function followAnchor(button,e){
 const el=button.closest('.node.image'),rect=el.getBoundingClientRect();
 const anchor={side:button.dataset.side,ratio:clamp((e.clientY-rect.top)/rect.height,0,1)};
 button.style.setProperty('--anchor-y',(anchor.ratio*100)+'%');button.dataset.ratio=anchor.ratio;
 hoverAnchor={sourceId:el.dataset.id,...anchor};return anchor;
}
// Stable reference numbers belong to a conversation, never to its current array index.
function resolvedReferences(n){return n.references.map(r=>{const image=state.nodes.find(i=>i.id===r.imageId&&i.kind==='image');return image?{...image,...r}:null;}).filter(Boolean);}
function chatHeight(n){return Math.max(n.h,n.references.length>5?572:n.references.length?490:406);}
let mention=null,referenceUploading=new Set();
function updateReferenceState(el,n){
 if(!el)return;
 const refs=resolvedReferences(n),grid=el.querySelector('[data-role="referenceGrid"]');
 el.classList.toggle('has-reference',!!refs.length);
 el.querySelector('[data-role="referenceCount"]').textContent='参考图 '+refs.length+' / '+Refs.MAX;
 el.querySelector('[data-role="uploadReferences"]').disabled=refs.length>=Refs.MAX||referenceUploading.has(n.id);
 el.querySelector('[data-role="referenceHelp"]').hidden=!!refs.length;
 grid.hidden=!refs.length;
 const signature=JSON.stringify(refs.map(r=>[r.imageId,r.number,r.title,r.src.length]));
 if(grid.dataset.signature!==signature){
  grid.dataset.signature=signature;grid.replaceChildren();
  for(const ref of refs){
   const card=document.createElement('div');card.className='reference-card';card.dataset.number=ref.number;
   const insert=document.createElement('button');insert.type='button';insert.dataset.role='insertReference';insert.dataset.number=ref.number;insert.className='reference-insert';insert.title='点击插入 @图'+ref.number+' · '+ref.title;insert.setAttribute('aria-label',insert.title);
   const img=document.createElement('img');img.src=ref.src;img.alt=ref.title;img.draggable=false;
   const number=document.createElement('b');number.textContent='@图'+ref.number;
   const name=document.createElement('span');name.textContent=ref.title;
   insert.append(img,number,name);
   const remove=document.createElement('button');remove.type='button';remove.dataset.role='disconnect';remove.dataset.imageId=ref.imageId;remove.className='reference-remove';remove.textContent='×';remove.title='移除 @图'+ref.number;remove.setAttribute('aria-label',remove.title);
   card.append(insert,remove);grid.append(card);
  }
 }
 const mentioned=Refs.mentionNumbers(n.prompt),missing=Refs.missingMentions(n.prompt,refs);
 for(const card of grid.children)card.classList.toggle('mentioned',mentioned.includes(Number(card.dataset.number)));
 const error=el.querySelector('[data-role="referenceError"]');
 error.textContent=missing.length?'引用不可用：'+missing.map(number=>Number.isSafeInteger(number)?'@图'+number:'无效的超长 @图编号').join('、'):'点击缩略图也可插入引用';
 error.classList.toggle('error',!!missing.length);
 const input=el.querySelector('[data-role="prompt"]');error.id='ref-error-'+n.id;input.setAttribute('aria-describedby',error.id);input.setAttribute('aria-invalid',String(!!missing.length));
}
function clearLink(){linkSourceId=null;linkSourceAnchor=null;linkDrag=null;renderConnections();}
function connectReference(sourceId,targetId,anchor=linkSourceAnchor){
 const source=state.nodes.find(n=>n.id===sourceId&&n.kind==='image'),n=chatNode(targetId);if(!source||!n)return;
 const existing=n.references.find(r=>r.imageId===sourceId);
 if(existing){clearLink();return toast('这张图片已连接为 @图'+existing.number);}
 if(n.references.length>=Refs.MAX){clearLink();return toast('每个任务最多添加 10 张参考图。');}
 checkpoint();n.references.push({imageId:sourceId,number:n.nextReferenceNumber++,anchor:cleanReferenceAnchor(anchor)});
 clearLink();closeMentions();activateChat(n.id);changed();toast('已添加 @图'+n.references.at(-1).number+'，输入 @ 或点击缩略图引用');
}
function disconnectReference(id,imageId){
 const n=chatNode(id),ref=n?.references.find(r=>r.imageId===imageId);if(!ref)return;
 checkpoint();n.references=n.references.filter(r=>r!==ref);clearLink();closeMentions();changed();toast('@图'+ref.number+' 已移除，其余编号保持不变；可撤销恢复');
}
function qReferenceUpload(n){chatControl(n.id,'referenceUpload').click();}
async function uploadReferences(files,chatId){
 const chat=chatNode(chatId);if(!chat||referenceUploading.has(chatId))return;
 const accepted=[...files].filter(f=>['image/png','image/jpeg','image/webp'].includes(f.type));
 if(!accepted.length)return toast('请选择 PNG、JPG 或 WebP 图片。');
 if(chat.references.length+accepted.length>Refs.MAX)return toast('每个任务最多 10 张，还可添加 '+(Refs.MAX-chat.references.length)+' 张。请重新选择。');
 if(state.nodes.length+accepted.length>200)return toast('画布元素已达上限。');
 const boardId=state.boardId;referenceUploading.add(chatId);refreshChats();
 try{
  const items=[];
  for(const [i,file] of accepted.entries()){
   if(file.size>20*1024*1024)throw Error(file.name+' 超过 20 MB，请缩小后上传。');
   const n=await imageNode(await reader(file),file.name.replace(/\.[^.]+$/,''));
   const decoded=await loadImage(n.src),scale=Math.min(180/decoded.naturalWidth,140/decoded.naturalHeight);
   n.w=Math.max(40,decoded.naturalWidth*scale);n.h=Math.max(40,decoded.naturalHeight*scale);
   n.x=chat.x-250-(Math.floor(i/5)*220);n.y=chat.y+(i%5)*185;items.push(n);
  }
  // Decode asynchronously, then validate again: another connection or project may have changed.
  if(state.boardId!==boardId||chatNode(chatId)!==chat)throw Error('对话已变化，请在当前对话重新添加。');
  if(chat.references.length+items.length>Refs.MAX||state.nodes.length+items.length>200)throw Error('可用位置已变化，请减少图片后重新添加。');
  checkpoint();
  for(const n of items){state.nodes.push(n);chat.references.push({imageId:n.id,number:chat.nextReferenceNumber++,anchor:cleanReferenceAnchor()});}
  closeMentions();activateChat(chatId);changed();toast('已添加 '+items.length+' 张参考图，输入 @ 选择引用');
 }catch(e){toast(e.message);}finally{referenceUploading.delete(chatId);refreshChats();}
}
function closeMentions(){
 if(mention){const input=chatControl(mention.chatId,'prompt'),menu=chatControl(mention.chatId,'mentionMenu');if(menu)menu.hidden=true;if(input){input.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');}}
 mention=null;
}
function updateMentions(input){
 const n=chatNode(input.closest('.chat').dataset.id),left=input.value.slice(0,input.selectionStart);
 const match=left.match(/(?<![A-Za-z0-9_@])@([^@\s，。！？、：；（）]{0,40})$/u);
 if(!match||input.selectionStart!==input.selectionEnd){closeMentions();return;}
 const query=match[1].toLocaleLowerCase();
 const choices=resolvedReferences(n).filter(r=>('图'+r.number).startsWith(query)||r.title.toLocaleLowerCase().includes(query));
 const previous=mention;closeMentions();
 mention={chatId:n.id,start:input.selectionStart-match[0].length,end:input.selectionStart,choices,index:previous?.chatId===n.id&&previous.start===input.selectionStart-match[0].length?Math.min(previous.index,Math.max(0,choices.length-1)):0};
 const menu=chatControl(n.id,'mentionMenu');menu.replaceChildren();menu.id='references-'+n.id;input.setAttribute('aria-controls',menu.id);menu.hidden=false;input.setAttribute('aria-expanded','true');
 if(!choices.length){const empty=document.createElement('p');empty.textContent=n.references.length?'没有匹配的参考图':'先添加参考图，再输入 @ 引用';menu.append(empty);}
 for(const [i,ref] of choices.entries()){
  const row=document.createElement('button');row.type='button';row.dataset.role='mentionOption';row.dataset.number=ref.number;row.id=menu.id+'-'+ref.number;row.setAttribute('role','option');row.tabIndex=-1;
  const img=document.createElement('img');img.src=ref.src;img.alt='';const text=document.createElement('span');text.textContent='@图'+ref.number+' · '+ref.title;row.append(img,text);menu.append(row);
 }
 highlightMention();
}
function highlightMention(){
 if(!mention)return;const menu=chatControl(mention.chatId,'mentionMenu'),input=chatControl(mention.chatId,'prompt');
 for(const [i,row]of [...menu.querySelectorAll('[role="option"]')].entries()){row.setAttribute('aria-selected',String(i===mention.index));if(i===mention.index){input.setAttribute('aria-activedescendant',row.id);row.scrollIntoView({block:'nearest'});}}
}
function insertReference(chatId,number,range){
 const n=chatNode(chatId),input=chatControl(chatId,'prompt');if(!n?.references.some(r=>r.number===number)||!input)return;
 const start=range?.start??input.selectionStart,end=range?.end??input.selectionEnd;
 const token='@图'+number+' ';
 if(input.value.length-(end-start)+token.length>10000)return toast('提示词最多 10000 字，请先删减。');
 checkpoint();input.focus();input.setRangeText(token,start,end,'end');n.prompt=input.value;closeMentions();updateReferenceState(chatElement(chatId),n);save();
}
function chooseMention(number){if(mention)insertReference(mention.chatId,number,mention);}
function handleMentionKey(e){
 if(!e.target.matches('[data-role="prompt"]')||!mention||e.isComposing||e.keyCode===229)return false;
 if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeMentions();return true;}
 if((e.key==='ArrowDown'||e.key==='ArrowUp')&&mention.choices.length){e.preventDefault();mention.index=(mention.index+(e.key==='ArrowDown'?1:-1)+mention.choices.length)%mention.choices.length;highlightMention();return true;}
 if((e.key==='Enter'||e.key==='Tab')&&!e.ctrlKey&&!e.metaKey&&mention.choices.length){e.preventDefault();chooseMention(mention.choices[mention.index].number);return true;}
 return false;
}
$('world').addEventListener('change',e=>{if(e.target.matches('[data-role="referenceUpload"]')){void uploadReferences(e.target.files,e.target.closest('.chat').dataset.id);e.target.value='';}});
$('world').addEventListener('compositionstart',e=>{if(e.target.matches('[data-role="prompt"]'))closeMentions();});
$('world').addEventListener('compositionend',e=>{if(e.target.matches('[data-role="prompt"]'))updateMentions(e.target);});
$('world').addEventListener('keyup',e=>{if(e.target.matches('[data-role="prompt"]')&&['ArrowLeft','ArrowRight','Home','End'].includes(e.key))updateMentions(e.target);});
$('world').addEventListener('click',e=>{if(e.target.matches('[data-role="prompt"]'))updateMentions(e.target);});
$('world').addEventListener('focusout',e=>{if(e.target.matches('[data-role="prompt"]'))setTimeout(()=>{if(!document.activeElement?.closest('.mention-menu'))closeMentions();},0);});
$('world').addEventListener('pointerdown',e=>{if(e.target.closest('[data-role="mentionOption"],[data-role="insertReference"]')){e.preventDefault();e.stopPropagation();}});
document.addEventListener('pointerdown',e=>{if(!e.target.closest('.prompt-shell'))closeMentions();});

function worldPoint(x,y){const r=$('workspace').getBoundingClientRect();return{x:(x-r.left-state.view.x)/state.view.z,y:(y-r.top-state.view.y)/state.view.z};}
function connectionPath(a,b){const bend=Math.max(70,Math.abs(b.x-a.x)*.45);return `M ${a.x} ${a.y} C ${a.x+(a.side==='left'?-bend:bend)} ${a.y}, ${b.x+(b.side==='right'?bend:-bend)} ${b.y}, ${b.x} ${b.y}`;}
function renderConnections(){
 const layer=$('connections');layer.replaceChildren();
 const svg=tag=>document.createElementNS('http://www.w3.org/2000/svg',tag);
 const path=(a,b,chat=null,reference=null)=>{
  const d=connectionPath(a,b),group=svg('g'),p=svg('path');group.setAttribute('class','wire-connection');p.setAttribute('d',d);p.setAttribute('class',chat?'wire':'wire preview');group.append(p);
  if(chat){const hit=svg('path');hit.setAttribute('d',d);hit.setAttribute('class','wire-hit');hit.dataset.chatId=chat.id;hit.dataset.imageId=reference.imageId;hit.setAttribute('role','button');hit.setAttribute('tabindex','0');hit.setAttribute('aria-label','断开'+chat.title+'的 @图'+reference.number+' 连线');const title=svg('title');title.textContent='@图'+reference.number+' · 点击断开连线 · 可撤销恢复';hit.append(title);group.append(hit);}
  layer.append(group);
 };
 for(const n of state.nodes.filter(n=>n.kind==='chat')){for(const [index,ref] of resolvedReferences(n).entries()){const a=sourcePoint(ref,ref.anchor),right=a.x>n.x+n.w/2;if(index===0)chatElement(n.id)?.classList.toggle('input-on-right',right);path(a,{x:n.x+(right?n.w:0),y:n.y+72+index*7,side:right?'right':'left'},n,ref);}}
 if(linkDrag){const ref=state.nodes.find(n=>n.id===linkDrag.sourceId);if(ref)path(sourcePoint(ref,linkDrag.sourceAnchor),linkDrag.point);}
 for(const el of $('world').querySelectorAll('.node.chat'))el.classList.toggle('link-target',el.dataset.id===linkDrag?.targetId||!!linkSourceId);
}
// Selection is transient UI state: do not persist it in projects or task snapshots.
let multiSelection=[],marquee=null,lastMarqueeAction=0;
function selectionIds(){
 const ids=multiSelection.length?multiSelection:state.selected?[state.selected]:[];
 return ids.filter(id=>state.nodes.some(n=>n.id===id));
}
function selectOnly(id){multiSelection=[];state.selected=id;}
function selectMany(ids){multiSelection=[...new Set(ids)];state.selected=multiSelection.at(-1)||null;}
function paintSelection(){
 const ids=selectionIds();
 for(const el of $('world').querySelectorAll(':scope > .node'))el.classList.toggle('selected',ids.includes(el.dataset.id));
 $('selectionActions').hidden=!ids.length;
 $('selectionCount').textContent='已选 '+ids.length+' 个';
 // Multi-selection must not leave a single-node resize handle or inspector active.
 if(ids.length>1)for(const handle of $('world').querySelectorAll('.resize-handle'))handle.remove();
 renderInspector();
}
function selectionEnd(e,cancel=false){
 if(!marquee||e&&e.pointerId!==marquee.pointerId)return;
 const previous=marquee;marquee=null;
 if(cancel||!previous.moved)selectMany(previous.before);
 else lastMarqueeAction=Date.now();
 $('selectionRect').hidden=true;$('workspace').classList.remove('selecting');
 if($('workspace').hasPointerCapture(previous.pointerId))$('workspace').releasePointerCapture(previous.pointerId);
 render();
}
function selectionMove(e){
 if(!marquee||e.pointerId!==marquee.pointerId)return;
 const r=$('workspace').getBoundingClientRect();
 const x=clamp(e.clientX,r.left,r.right),y=clamp(e.clientY,r.top,r.bottom);
 if(!marquee.moved&&Math.hypot(x-marquee.clientX,y-marquee.clientY)<4)return;
 marquee.moved=true;
 const current=worldPoint(x,y),left=Math.min(marquee.start.x,current.x),top=Math.min(marquee.start.y,current.y),right=Math.max(marquee.start.x,current.x),bottom=Math.max(marquee.start.y,current.y);
 const ids=state.nodes.filter(n=>n.x<right&&n.x+n.w>left&&n.y<bottom&&n.y+(n.kind==='chat'?chatHeight(n):n.h)>top).map(n=>n.id);
 selectMany(ids);
 Object.assign($('selectionRect').style,{left:Math.min(marquee.clientX,x)-r.left+'px',top:Math.min(marquee.clientY,y)-r.top+'px',width:Math.abs(x-marquee.clientX)+'px',height:Math.abs(y-marquee.clientY)+'px'});
 $('selectionRect').hidden=false;paintSelection();e.preventDefault();
}
// Capture before anchor and thumbnail handlers: Shift-drag always starts a selection.
$('workspace').addEventListener('pointerdown',e=>{
 if(e.button!==0||!e.shiftKey||e.ctrlKey||e.metaKey||e.altKey||spaceDown||marquee)return;
 if(e.target.closest('input,textarea,select,[contenteditable]')||e.target.closest('button:not(.output-anchor):not(.input-anchor),.welcome-actions'))return;
 const before=selectionIds();closeMentions();linkSourceId=null;linkSourceAnchor=null;linkDrag=null;wirePress=null;drag=null;
 marquee={pointerId:e.pointerId,start:worldPoint(e.clientX,e.clientY),clientX:e.clientX,clientY:e.clientY,before,moved:false};
 $('workspace').focus({preventScroll:true});window.getSelection()?.removeAllRanges();$('workspace').classList.add('selecting');renderConnections();
 $('workspace').setPointerCapture(e.pointerId);e.preventDefault();e.stopPropagation();
},true);
$('workspace').addEventListener('pointermove',e=>{if(marquee){selectionMove(e);e.stopPropagation();}},true);
for(const type of ['pointerup','pointercancel','lostpointercapture'])$('workspace').addEventListener(type,e=>{
 if(marquee?.pointerId===e.pointerId){if(type==='pointerup')selectionMove(e);selectionEnd(e,type!=='pointerup');e.stopPropagation();}
},true);
$('deleteSelected').onclick=()=>{removeNode();$('workspace').focus({preventScroll:true});};
$('clearSelection').onclick=()=>{selectOnly(null);render();$('workspace').focus({preventScroll:true});};
window.addEventListener('blur',()=>selectionEnd(null,true));

function render(){
 for(const n of state.nodes.filter(n=>n.kind==='chat')){n.references=n.references.filter(r=>state.nodes.some(x=>x.id===r.imageId&&x.kind==='image'));}
 const present=new Map([...$('world').querySelectorAll(':scope > .node')].map(el=>[el.dataset.id,el]));
 for(const n of state.nodes){
  let el=present.get(n.id);present.delete(n.id);
  if(el&&!el.classList.contains(n.kind)){el.remove();el=null;}
  if(!el){el=n.kind==='chat'?$('chatTemplate').content.firstElementChild.cloneNode(true):document.createElement('div');el.dataset.id=n.id;el.tabIndex=0;$('world').append(el);}
  el.className='node '+n.kind+(selectionIds().includes(n.id)?' selected':'');el.setAttribute('aria-label',n.title+'，按方向键移动，X 或 Delete 删除');
  Object.assign(el.style,{left:n.x+'px',top:n.y+'px',width:n.w+'px',height:(n.kind==='chat'?chatHeight(n):n.h)+'px'});
  if(n.kind==='chat')updateChat(el,n);
  else{
   if(n.kind==='image'){
    let img=el.querySelector(':scope > img');if(!img){img=document.createElement('img');img.draggable=false;el.append(img);}
    if(img.canvasSource!==n.src){img.src=n.src;img.canvasSource=n.src;}img.alt=n.title;
    let label=el.querySelector('.node-label');if(!label){label=document.createElement('span');label.className='node-label';el.append(label);}label.textContent=n.title;
    for(const side of ['left','right']){let anchor=el.querySelector('.output-anchor[data-side="'+side+'"]');if(!anchor){anchor=document.createElement('button');anchor.className='output-anchor';anchor.dataset.side=side;anchor.title='沿图片边缘移动，按住拖到对话框';el.append(anchor);}anchor.setAttribute('aria-label',n.title+(side==='left'?'左侧':'右侧')+'：连接到对话框');const connected=state.nodes.filter(c=>c.kind==='chat').flatMap(c=>c.references).find(r=>r.imageId===n.id&&r.anchor.side===side);const point=hoverAnchor?.sourceId===n.id&&hoverAnchor.side===side?hoverAnchor:connected?.anchor;anchor.dataset.ratio=point?.ratio??.5;anchor.style.setProperty('--anchor-y',((point?.ratio??.5)*100)+'%');}
   }else{if(el.firstChild?.nodeType!==Node.TEXT_NODE)el.prepend(document.createTextNode(''));el.firstChild.textContent=n.text;el.style.background=n.color;el.style.fontSize=n.font+'px';}
   const handle=el.querySelector('.resize-handle');
   if(n.id===state.selected&&selectionIds().length===1){if(!handle){const h=document.createElement('div');h.className='resize-handle';h.setAttribute('aria-hidden','true');el.append(h);}}else handle?.remove();
  }
 }
 for(const el of present.values())el.remove();
 $('welcome').hidden=!!state.nodes.length;$('objectCount').textContent=state.nodes.length+' 个元素';$('projectTitle').value=state.title;
 if(!activeChat())activeChatId=null;applyView();renderConnections();paintSelection();
}
$('world').addEventListener('focusin',e=>{const el=e.target.closest('.chat');if(!el)return;activateChat(el.dataset.id);if(e.target.matches('[data-role="prompt"]'))checkpoint();});
$('world').addEventListener('input',e=>{if(!e.target.matches('[data-role="prompt"]'))return;const n=chatNode(e.target.closest('.chat').dataset.id);n.prompt=e.target.value;updateReferenceState(chatElement(n.id),n);if(!e.isComposing)updateMentions(e.target);save();});
$('world').addEventListener('change',e=>{
 const el=e.target.closest('.chat');if(!el)return;const n=chatNode(el.dataset.id),value=e.target.value;activateChat(n.id);
 if(e.target.matches('[data-role="profile"]')){checkpoint();n.profileId=value;useProfile(n.profileId);changed();}
 if(e.target.matches('[data-role="count"]')){checkpoint();n.count=clamp(Number(value)||1,1,5);changed();}
});
$('world').addEventListener('click',e=>{
 const el=e.target.closest('.chat');if(!el)return;const n=chatNode(el.dataset.id),role=e.target.closest('[data-role]')?.dataset.role;
 if(role==='delete'){selectOnly(n.id);removeNode();return;}
 if(role==='disconnect')return disconnectReference(n.id,e.target.closest('[data-image-id]').dataset.imageId);
 if(role==='insertReference')return insertReference(n.id,Number(e.target.closest('[data-number]').dataset.number));
 if(role==='mentionOption')return chooseMention(Number(e.target.closest('[data-number]').dataset.number));
 if(role==='uploadReferences')return qReferenceUpload(n);
 if(role==='mentionTrigger'){const input=chatControl(n.id,'prompt');input.focus();input.setRangeText('@',input.selectionStart,input.selectionEnd,'end');n.prompt=input.value;save();updateMentions(input);return;}
 if(role==='anchor'&&linkSourceId)return connectReference(linkSourceId,n.id);
 if(role==='options'){activateChat(n.id);refreshImageOptions();$('imageOptionsDialog').showModal();}
 if(role==='generate')generate(n.id);
 if(role==='pause')for(const w of waitingTasks.values())if(w.task.chatId===n.id&&w.task.boardId===state.boardId){w.task.issue={code:'MANUAL_PAUSE',stage:w.task.stage};w.controller.abort();}
 if(role==='resume')for(const t of chatTasks(n))if(['paused','unknown','ready'].includes(t.status)&&taskDescription(t).resumable)void resumeTask(t);
 if(role==='history'){$('tasksDialog').showModal();renderTasks();}
});
$('world').addEventListener('keydown',e=>{
 if(e.target.matches('.wire-hit')&&!e.isComposing&&e.keyCode!==229&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&['Enter',' ','Delete','Backspace'].includes(e.key)){e.preventDefault();e.stopPropagation();disconnectReference(e.target.dataset.chatId,e.target.dataset.imageId);return;}
 if(handleMentionKey(e))return;
 if(e.target.matches('[data-role="prompt"]')&&!e.isComposing&&(e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();generate(e.target.closest('.chat').dataset.id);}
 if(e.target.matches('.output-anchor')&&['Enter',' '].includes(e.key)){e.preventDefault();e.stopPropagation();linkSourceId=e.target.closest('.image').dataset.id;linkSourceAnchor=cleanReferenceAnchor({side:e.target.dataset.side,ratio:Number(e.target.dataset.ratio)});renderConnections();toast('点击对话框完成连接，Esc 取消');}
});
$('addChat').onclick=$('welcomeChat').onclick=()=>createChat();

// Capture a held anchor immediately so dragging feels like drawing a wire.
$('workspace').addEventListener('pointerdown',e=>{
 if(e.button!==0&&e.button!==1)return;if(e.target.closest('.welcome-actions'))return;
 const el=e.target.closest('.node'),n=el&&state.nodes.find(n=>n.id===el.dataset.id);
 const linking=e.button===0&&!spaceDown&&state.tool!=='hand',wire=e.target.closest('.wire-hit'),anchor=e.target.closest('.output-anchor');
 if(linking&&wire){wirePress={pointerId:e.pointerId,chatId:wire.dataset.chatId,imageId:wire.dataset.imageId,x:e.clientX,y:e.clientY,moved:false};$('workspace').setPointerCapture(e.pointerId);e.preventDefault();return;}
 if(linking&&anchor){const sourceAnchor=followAnchor(anchor,e);linkSourceId=null;linkSourceAnchor=null;linkDrag={pointerId:e.pointerId,sourceId:n.id,sourceAnchor,point:worldPoint(e.clientX,e.clientY),start:{x:e.clientX,y:e.clientY},moved:false,targetId:null};renderConnections();$('workspace').setPointerCapture(e.pointerId);e.preventDefault();return;}
 if(e.button===0&&linkSourceId&&n?.kind==='chat'){connectReference(linkSourceId,n.id);e.preventDefault();return;}
 if(n?.kind==='chat'&&e.button===0&&!spaceDown&&state.tool!=='hand'){
  activateChat(n.id);render();if(e.target.closest('button,input,textarea,select')||!e.target.closest('.chat-heading'))return;
 }
 const pan=e.button===1||spaceDown||state.tool==='hand'||!n;
 clearTimeout(saveTimer);
 $('workspace').focus({preventScroll:true});
 drag={id:e.pointerId,kind:pan?'pan':e.target.classList.contains('resize-handle')?'resize':'move',clientX:e.clientX,clientY:e.clientY,view:{...state.view},node:n?{...n}:null,moved:false};
 if(!pan){selectOnly(n.id);render();}else if(!n&&state.selected){selectOnly(null);render();}
 $('workspace').setPointerCapture(e.pointerId);$('workspace').classList.toggle('dragging',pan);e.preventDefault();
});
$('workspace').addEventListener('pointermove',e=>{
 if(wirePress?.pointerId===e.pointerId){wirePress.moved ||= Math.hypot(e.clientX-wirePress.x,e.clientY-wirePress.y)>4;return;}
 if(linkDrag&&linkDrag.pointerId===e.pointerId){linkDrag.point=worldPoint(e.clientX,e.clientY);linkDrag.moved ||= Math.hypot(e.clientX-linkDrag.start.x,e.clientY-linkDrag.start.y)>4;linkDrag.targetId=document.elementFromPoint(e.clientX,e.clientY)?.closest('.node.chat')?.dataset.id;renderConnections();return;}
 if(!drag){const anchor=e.target.closest('.output-anchor');if(anchor&&!spaceDown&&state.tool!=='hand')followAnchor(anchor,e);}
 if(!drag||drag.id!==e.pointerId)return;const dx=e.clientX-drag.clientX,dy=e.clientY-drag.clientY;if(!drag.moved&&Math.abs(dx)+Math.abs(dy)<3)return;
 if(!drag.moved){drag.moved=true;if(drag.kind!=='pan')checkpoint();}
 if(drag.kind==='pan'){state.view.x=drag.view.x+dx;state.view.y=drag.view.y+dy;scheduleView();return;}
 const n=state.nodes.find(n=>n.id===drag.node.id);if(!n)return;const z=state.view.z;
 if(drag.kind==='move'){n.x=drag.node.x+dx/z;n.y=drag.node.y+dy/z;}
 else{n.w=clamp(drag.node.w+dx/z,40,8000);n.h=clamp(drag.node.h+dy/z,40,8000);if(n.kind==='image'&&!e.shiftKey){const ratio=drag.node.h/drag.node.w;n.w=clamp(n.w,Math.max(40,40/ratio),Math.min(8000,8000/ratio));n.h=n.w*ratio;}}
 const nodeEl=[...$('world').children].find(el=>el.dataset.id===n.id);if(nodeEl)Object.assign(nodeEl.style,{left:n.x+'px',top:n.y+'px',width:n.w+'px',height:n.h+'px'});renderConnections();renderInspector();
});
function endDrag(e){
 if(wirePress?.pointerId===e.pointerId){const pressed=wirePress;wirePress=null;if(e.type==='pointerup'&&!pressed.moved){lastWireAction=Date.now();disconnectReference(pressed.chatId,pressed.imageId);}return;}
 if(linkDrag?.pointerId===e.pointerId){const wire=linkDrag;linkDrag=null;if(e.type==='pointerup'){if(wire.targetId)connectReference(wire.sourceId,wire.targetId,wire.sourceAnchor);else if(!wire.moved){linkSourceId=wire.sourceId;linkSourceAnchor=wire.sourceAnchor;toast('点击对话框完成连接，Esc 取消');}}renderConnections();return;}
 if(!drag||e.pointerId!==drag.id)return;drag=null;applyView();$('workspace').classList.remove('dragging');save();
}
$('workspace').addEventListener('pointerup',endDrag);$('workspace').addEventListener('pointercancel',endDrag);$('workspace').addEventListener('lostpointercapture',endDrag);
$('workspace').addEventListener('dblclick',e=>{
 if(e.shiftKey||Date.now()-lastMarqueeAction<500||e.target.closest('button,input,textarea,select,.welcome-actions,.wire-hit')||Date.now()-lastWireAction<500)return;
 const el=e.target.closest('.node');if(!el){createChat(worldPoint(e.clientX,e.clientY));return;}
 selectOnly(el.dataset.id);if(selected()?.kind==='note'){render();$('noteText').focus();$('noteText').select();}
});
$('workspace').addEventListener('wheel',e=>{
 if(marquee){e.preventDefault();return;}
 if(!e.ctrlKey&&!e.metaKey&&e.target.closest('textarea,select,.mention-menu,.reference-grid'))return;
 e.preventDefault();if(e.ctrlKey||e.metaKey){const r=$('workspace').getBoundingClientRect();zoomAt(state.view.z*Math.exp(-e.deltaY*.002),e.clientX-r.left,e.clientY-r.top);}
 else{state.view.x-=e.deltaX;state.view.y-=e.deltaY;scheduleView();save();}
},{passive:false});

async function droppedImage(e){e.preventDefault();const r=$('workspace').getBoundingClientRect(),point={x:(e.clientX-r.left-state.view.x)/state.view.z,y:(e.clientY-r.top-state.view.y)/state.view.z};if(e.dataTransfer.files.length){const chat=e.target.closest('.chat');return chat?uploadReferences(e.dataTransfer.files,chat.dataset.id):uploadImages(e.dataTransfer.files,point);}let raw='';const html=e.dataTransfer.getData('text/html');if(html)raw=new DOMParser().parseFromString(html,'text/html').querySelector('img')?.getAttribute('src')||'';raw=raw||e.dataTransfer.getData('text/uri-list').split('\n').find(x=>x&&!x.startsWith('#'))||'';if(!raw)return toast('没有读到图片。也可以复制图片后按 Ctrl+V 粘贴。');try{let src;if(/^data:image\/(png|jpeg|webp);base64,/.test(raw))src=raw;else src=await responseImage({url:raw},AbortSignal.timeout(60000));const n=await imageNode(src,'拖入的图片');n.x=point.x;n.y=point.y;if(state.nodes.length>=200)throw new Error('画布元素已达上限。');checkpoint();state.nodes.push(n);changed();}catch(err){toast('无法读取这张图片：'+err.message);}}
$('workspace').addEventListener('dragover',e=>{e.preventDefault();e.dataTransfer.dropEffect='copy';});$('workspace').addEventListener('drop',droppedImage);
document.addEventListener('keydown',e=>{
 if(marquee){if(e.key==='Escape'){e.preventDefault();selectionEnd(null,true);}return;}
 if(e.isComposing||e.keyCode===229)return;
 if(e.key==='Escape'&&(linkDrag||linkSourceId||wirePress)){e.preventDefault();linkSourceId=null;linkSourceAnchor=null;linkDrag=null;wirePress=null;renderConnections();return;}if(e.target.closest('input,textarea,select,[contenteditable]')||document.querySelector('dialog[open]'))return;if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='a'){e.preventDefault();selectMany(state.nodes.map(n=>n.id));render();return;}if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();e.shiftKey?restoreHistory(redoStack,undoStack):restoreHistory(undoStack,redoStack);return;}if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='d'){e.preventDefault();duplicate();return;}if(e.key===' '){e.preventDefault();spaceDown=true;setTool(state.tool);}if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&['Delete','Backspace','x'].includes(e.key.length===1?e.key.toLowerCase():e.key)){e.preventDefault();removeNode();return;}if(e.key==='Escape'){linkSourceId=null;linkSourceAnchor=null;linkDrag=null;wirePress=null;hoverAnchor=null;selectOnly(null);changed();}if(e.key.toLowerCase()==='v')setTool('select');if(e.key.toLowerCase()==='h')setTool('hand');if(e.key.toLowerCase()==='t')addNote();if(e.key.toLowerCase()==='n')createChat();const n=selected();if(n&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();if(!e.repeat)checkpoint();const step=e.shiftKey?10:1;if(e.key==='ArrowLeft')n.x-=step;if(e.key==='ArrowRight')n.x+=step;if(e.key==='ArrowUp')n.y-=step;if(e.key==='ArrowDown')n.y+=step;changed();}});
document.addEventListener('keyup',e=>{if(e.key===' '){spaceDown=false;setTool(state.tool);}});window.addEventListener('blur',()=>{spaceDown=false;setTool(state.tool);});
$('selectTool').onclick=()=>setTool('select');$('handTool').onclick=()=>setTool('hand');$('uploadButton').onclick=$('welcomeUpload').onclick=()=>$('imageInput').click();$('addNote').onclick=addNote;
$('imageInput').onchange=e=>{uploadImages(e.target.files);e.target.value='';};$('undoButton').onclick=()=>restoreHistory(undoStack,redoStack);$('redoButton').onclick=()=>restoreHistory(redoStack,undoStack);
$('zoomIn').onclick=()=>zoomAt(state.view.z*1.2);$('zoomOut').onclick=()=>zoomAt(state.view.z/1.2);$('zoomReset').onclick=()=>zoomAt(1);$('fitCanvas').onclick=fit;
$('closeInspector').onclick=()=>{selectOnly(null);render();};$('deleteNode').onclick=removeNode;$('duplicateNode').onclick=duplicate;$('downloadImage').onclick=downloadSelected;
$('nodeTitle').onchange=e=>{if(!selected())return;checkpoint();selected().title=e.target.value||'未命名';changed();};
for(const k of ['x','y','w','h'])$('node'+k.toUpperCase()).onchange=e=>{const n=selected();if(!n)return;const val=Number(e.target.value);if(!Number.isFinite(val))return renderInspector();checkpoint();n[k]=['w','h'].includes(k)?clamp(val,40,8000):clamp(val,-1e6,1e6);changed();};
$('noteText').onchange=e=>{if(selected()?.kind!=='note')return;checkpoint();selected().text=e.target.value;changed();};$('noteFont').onchange=e=>{if(selected()?.kind!=='note')return;checkpoint();selected().font=clamp(Number(e.target.value)||22,12,160);changed();};
document.querySelectorAll('[data-color]').forEach(b=>b.onclick=()=>{if(selected()?.kind!=='note')return;checkpoint();selected().color=b.dataset.color;changed();});
$('projectTitle').onchange=e=>{checkpoint();state.title=e.target.value.trim()||'未命名画布';changed();};
$('exportMenuButton').onclick=()=>{const hidden=!$('exportMenu').hidden;$('exportMenu').hidden=hidden;$('exportMenuButton').setAttribute('aria-expanded',String(!hidden));};document.addEventListener('click',e=>{if(!e.target.closest('#exportMenu,#exportMenuButton')){$('exportMenu').hidden=true;$('exportMenuButton').setAttribute('aria-expanded','false');}});
$('exportProject').onclick=()=>{download(new Blob([JSON.stringify(board(),null,2)],{type:'application/json'}),safeName()+'.json');$('exportMenu').hidden=true;};$('exportPNG').onclick=exportPNG;$('importProject').onclick=()=>$('projectInput').click();
$('projectInput').onchange=async e=>{const file=e.target.files[0];e.target.value='';if(!file)return;try{if(file.size>100*1024*1024)throw new Error('项目文件超过 100 MB。');const clean=validateBoard(JSON.parse(await file.text()));closeMentions();checkpoint();selectOnly(null);Object.assign(state,clean,{selected:null});activeChatId=null;changed();toast('项目已打开，可通过撤销回到原画布。');}catch(err){toast('打开失败：'+err.message);}};
$('openSettings').onclick=openSettings;$('closeSettings').onclick=()=>$('settingsDialog').close();$('toggleKey').onclick=()=>{const show=$('apiKey').type==='password';$('apiKey').type=show?'text':'password';$('toggleKey').textContent=show?'隐藏':'显示';$('toggleKey').setAttribute('aria-label',show?'隐藏密钥':'显示密钥');};$('testConnection').onclick=testConnection;
$('apiBase').addEventListener('input',()=>{
 const prev=settingsDrafts[settingsProfileId]?.base;
 if(prev&&$('apiBase').value.trim()!==prev)$('apiKey').value='';
});
$('settingsForm').onsubmit=saveSettings;
async function init(){
 if(shortcutKey==='Command'){
  document.querySelectorAll('[title],[aria-label]').forEach(el=>{for(const attr of ['title','aria-label'])if(el.hasAttribute(attr))el.setAttribute(attr,el.getAttribute(attr).replaceAll('Ctrl','Command'));});
  const hint=document.querySelector('.bottom-hint');if(hint)for(const child of hint.childNodes)if(child.nodeType===3)child.textContent=child.textContent.replaceAll('Ctrl','Command');
 }
 await initProfiles();
 let durableBoard=null;
 try{if(desktopStorage)durableBoard=await desktopStorage.loadBoard();}
 catch(e){storageBlocked=true;$('saveState').textContent='存档恢复失败，已停止自动覆盖';toast('本地存档未能完整恢复，原文件已保留。'+e.message);render();return;}
 dbReady=new Promise(resolve=>{try{const req=indexedDB.open('liubai-canvas',2);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('boards'))req.result.createObjectStore('boards');if(!req.result.objectStoreNames.contains('tasks'))req.result.createObjectStore('tasks');};req.onsuccess=()=>{db=req.result;resolve();};req.onerror=()=>resolve();req.onblocked=()=>{if(durableBoard)resolve();else $('saveState').textContent='等待其他窗口释放本地存储…';};}catch{resolve();}});
 await dbReady;
 try{
  let saved=durableBoard;
  if(!saved&&db)saved=await new Promise((resolve,reject)=>{const req=db.transaction('boards').objectStore('boards').get('current');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
  if(saved){Object.assign(state,validateBoard(saved));if(durableBoard)rememberImages(durableBoard,Object.fromEntries(durableBoard.nodes.filter(n=>n.assetId).map(n=>[n.id,n.assetId])));if(desktopStorage&&!durableBoard){const result=await desktopStorage.saveBoard(board());rememberImages(board(),result?.assets);}}
  await initTasks();initialized=true;
  $('saveState').textContent=saved?'已自动保存到本机':db||desktopStorage?'尚未添加内容':'自动保存不可用，请导出项目';
 }catch(e){storageBlocked=true;$('saveState').textContent='存档恢复失败，已停止自动覆盖';toast('本地存档未能完整恢复，原文件已保留。'+e.message);}
 render();refreshConnection();
 if(['localhost','127.0.0.1'].includes(location.hostname)){try{const res=await fetch('/__health');const data=await res.json();if(data.liubaiRelay===true&&data.jobs===true){relay=true;$('privacyText').textContent='本地转发已启用。Key 仅在当前页面和请求中使用。';}}catch{}}
 if(credentials)$('privacyText').textContent='Key 使用 Windows 加密保存在本机，下次自动填入。';
}
document.addEventListener('dragover',e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();});document.addEventListener('drop',e=>{e.preventDefault();if(!e.target.closest('#workspace')&&e.dataTransfer.files.length)uploadImages(e.dataTransfer.files);});document.addEventListener('paste',e=>{if(e.target.closest('input,textarea'))return;const files=[...(e.clipboardData?.items||[])].filter(x=>x.kind==='file'&&x.type.startsWith('image/')).map(x=>x.getAsFile());if(files.length){e.preventDefault();uploadImages(files);}});
window.ClaudeAgentUI?.mount({getImages:()=>state.nodes.filter(n=>n.kind==='image').map(n=>({id:n.id,title:n.title,src:n.src})),toast});
init();
})();
