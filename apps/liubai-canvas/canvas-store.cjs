'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createJobStore}=require('./job-store.cjs');
const {createImageStore,validAssetId,validImageSource}=require('./image-store.cjs');

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BOARD_FIELDS=new Set(['version','boardId','title','nodes','view']);
const TASK_FIELDS=new Set(['id','boardId','batchId','index','total','chatId','prompt','references','model','profileId','family','protocol','base','pollPath','status','createdAt','local','placement','target','spec','updatedAt','message','result','stage','queuePosition','startedAt','transport','remoteId','issue','responseSummary']);
const PRIVATE_FIELD=/^(key|api[_-]?key|authorization|credentials?|config|profiles|headers)$/i;
function invalid(message,code='EINVAL'){const error=new Error(message);error.code=code;return error;}
function record(value){return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function safeData(value,seen=new Set(),depth=0){
 if(depth>80)throw invalid('存档嵌套过深。');
 if(value===null||typeof value==='string'||typeof value==='boolean'||value===undefined)return;
 if(typeof value==='number'&&Number.isFinite(value))return;
 if(typeof value!=='object'||seen.has(value)||(!Array.isArray(value)&&Object.getPrototypeOf(value)!==Object.prototype))throw invalid('存档必须为普通 JSON 数据。');
 seen.add(value);
 for(const [key,child]of Object.entries(value)){if(PRIVATE_FIELD.test(key))throw invalid('画布存档不能包含密钥或完整模型配置。');safeData(child,seen,depth+1);}
 seen.delete(value);
}
function validateBoard(board){
 if(!record(board)||![1,2,3].includes(board.version)||!Array.isArray(board.nodes)||board.nodes.length>200||typeof board.title!=='string')throw invalid('画布数据无效，最多支持 200 个元素。');
 if(Object.keys(board).some(key=>!BOARD_FIELDS.has(key))||(board.boardId!==undefined&&typeof board.boardId!=='string'))throw invalid('画布包含未知字段。');
 if(!record(board.view)||!['x','y','z'].every(key=>Number.isFinite(board.view[key]))||board.view.z<=0)throw invalid('画布视图无效。');
 const ids=new Set();
 for(const node of board.nodes){
  if(!record(node)||!['image','note','chat'].includes(node.kind)||typeof node.id!=='string'||!node.id||ids.has(node.id)||!['x','y','w','h'].every(key=>Number.isFinite(node[key]))||node.w<=0||node.h<=0)throw invalid('画布元素无效或重复。');
  ids.add(node.id);
  if(node.kind==='image'){
   if(node.src!==undefined&&!validImageSource(node.src))throw invalid('画布图片必须包含完整的内嵌图片数据。');
   if(node.assetId!==undefined&&!validAssetId(node.assetId))throw invalid('画布图片资源编号无效。');
   if(node.src===undefined&&node.assetId===undefined)throw invalid('画布图片缺少原图或资源编号。');
  }
 }
 safeData(board);return board;
}
function validateTask(task){
 if(!record(task)||typeof task.id!=='string'||!UUID.test(task.id)||typeof task.status!=='string'||!task.status||Object.keys(task).some(key=>!TASK_FIELDS.has(key)))throw invalid('生成记录无效或包含未知字段。');
 safeData(task);return task;
}
function validateSnapshot(value){
 if(!value||value.id!=='current'||value.status!=='saved'||!Number.isSafeInteger(value.revision)||value.revision<1||!Number.isFinite(value.updatedAt))throw invalid('画布存档结构已损坏。','EBADMSG');
 try{validateBoard(value.board);}catch{throw invalid('画布存档已损坏；原文件和上一份存档已保留，请先恢复存档。','EBADMSG');}
 return value;
}

function createCanvasStore(dir){
 const boardStore=createJobStore(dir),taskDir=path.join(dir,'tasks'),taskStore=createJobStore(taskDir),imageStore=createImageStore(dir);
 let queue=Promise.resolve(),current=null,boardLoaded=false;
 function enqueue(work){const next=queue.catch(()=>{}).then(work);queue=next;return next;}
 async function readCurrent(){
  if(!boardLoaded){
   // read() recovers a valid staging file before the primary file. A damaged
   // primary with no valid staging copy is an error, never an empty board.
   const stored=await boardStore.read('current');
   current=stored?validateSnapshot(stored):null;
   if(!current){
    const previous=await boardStore.read('previous');
    if(previous)throw invalid('当前画布存档缺失；上一份存档已保留，请先恢复存档。','EBADMSG');
   }
   boardLoaded=true;
  }
  return current;
 }
 async function hydrate(board){
  const hydrated=structuredClone(board),sources=new Map();
  for(const node of hydrated.nodes){
   if(node.kind!=='image')continue;
   if(node.src!==undefined){
    // Legacy loads materialise images only. Neither board snapshot is rewritten
    // until an explicit save, so the existing previous revision stays intact.
    node.assetId=await imageStore.put(node.src,node.assetId);
   }else{
    if(!sources.has(node.assetId))sources.set(node.assetId,await imageStore.read(node.assetId));
    node.src=sources.get(node.assetId);
   }
  }
  return hydrated;
 }
 function loadBoard(){return enqueue(async()=>{
  imageStore.invalidate();
  try{const saved=await readCurrent();return saved?await hydrate(saved.board):null;}
  catch(error){boardLoaded=false;current=null;imageStore.invalidate();throw error;}
 });}
 function saveBoard(board){
  let snapshot;try{snapshot=structuredClone(validateBoard(board));}catch(error){return Promise.reject(error);}
  return enqueue(async()=>{
   const previous=await readCurrent(),assets={};
   try{
    // A newly opened store must not replace a snapshot whose image resources
    // are missing or damaged, even when the incoming edit deletes those nodes.
    if(previous)for(const node of previous.board.nodes)if(node.kind==='image'&&node.src===undefined)await imageStore.ensure(node.assetId);
    // Finish every immutable image write before publishing metadata that refers
    // to it. Known IDs use the verification cache, without rereading image data.
    for(const node of snapshot.nodes){
     if(node.kind!=='image')continue;
     node.assetId=node.src!==undefined?await imageStore.put(node.src,node.assetId):await imageStore.ensure(node.assetId);
     delete node.src;Object.defineProperty(assets,node.id,{value:node.assetId,enumerable:true});
    }
    const saved={id:'current',status:'saved',revision:(previous?.revision||0)+1,updatedAt:Date.now(),board:snapshot};
    if(previous)await boardStore.save({...previous,id:'previous'});
    await boardStore.save(saved);current=saved;boardLoaded=true;
    return {revision:saved.revision,updatedAt:saved.updatedAt,assets};
   }catch(error){boardLoaded=false;current=null;imageStore.invalidate();throw error;}
  });
 }
 function loadTasks(){return enqueue(async()=>{
  let names;try{names=await fs.readdir(taskDir);}catch(error){if(error.code==='ENOENT')return [];throw error;}
  const ids=[...new Set(names.map(name=>name.replace(/\.json(?:\.tmp)?$/,'')).filter(id=>UUID.test(id)))].sort();
  const tasks=[];
  for(const id of ids){const task=await taskStore.read(id);if(task){try{validateTask(task);}catch{throw invalid('生成记录存档已损坏；原文件已保留。','EBADMSG');}tasks.push(task);}}
  return tasks;
 });}
 function saveTask(task){
  let snapshot;try{snapshot=structuredClone(validateTask(task));}catch(error){return Promise.reject(error);}
  return enqueue(async()=>{
   const stored=await taskStore.read(snapshot.id);
   if(stored){try{validateTask(stored);}catch{throw invalid('生成记录存档已损坏；拒绝覆盖原文件。','EBADMSG');}}
   await taskStore.save(snapshot);return true;
  });
 }
 return {loadBoard,saveBoard,loadTasks,saveTask,drain:()=>queue};
}

function registerCanvasIPC({ipcMain,dir,getWindow,origin}){
 const store=createCanvasStore(dir);
 function check(event){
  const win=getWindow();let source;
  try{source=new URL(event.senderFrame?.url).origin;}catch{}
  if(!win||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame||source!==origin)throw invalid('不允许访问画布存档。','EACCES');
 }
 ipcMain.handle('liubai:canvas:load',event=>{check(event);return store.loadBoard();});
 ipcMain.handle('liubai:canvas:save',(event,board)=>{check(event);return store.saveBoard(board);});
 ipcMain.handle('liubai:tasks:load',event=>{check(event);return store.loadTasks();});
 ipcMain.handle('liubai:tasks:save',(event,task)=>{check(event);return store.saveTask(task);});
 return store;
}
module.exports={createCanvasStore,registerCanvasIPC};
