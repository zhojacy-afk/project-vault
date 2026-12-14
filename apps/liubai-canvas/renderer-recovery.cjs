'use strict';
const fs=require('node:fs');
const path=require('node:path');

function rendererUnavailable(win){return !win||win.isDestroyed()||win.webContents.isDestroyed()||win.webContents.isCrashed();}
function unavailable(){return Object.assign(new Error('画布显示进程已停止，将从最后一次本机存档恢复。'),{code:'RENDERER_UNAVAILABLE'});}
function flushCanvas({win,ipcMain,id,timeout=60000}){
 return new Promise((resolve,reject)=>{
  if(rendererUnavailable(win))return reject(unavailable());
  const wc=win.webContents,frame=wc.mainFrame;
  let settled=false,timer;
  const finish=error=>{
   if(settled)return;settled=true;clearTimeout(timer);
   ipcMain.removeListener('liubai:canvas:flushed',reply);
   wc.removeListener('render-process-gone',gone);wc.removeListener('destroyed',gone);
   error?reject(Object.assign(new Error(error.message||error),{code:error.code||''})):resolve();
  };
  const gone=()=>finish(unavailable());
  const reply=(event,replyId,error)=>{if(event.sender===wc&&event.senderFrame===frame&&replyId===id)finish(error);};
  timer=setTimeout(()=>finish('保存等待超时。请保留窗口，稍后再试或导出项目。'),timeout);
  ipcMain.on('liubai:canvas:flushed',reply);wc.once('render-process-gone',gone);wc.once('destroyed',gone);
  try{wc.send('liubai:canvas:flush',id);}catch(error){finish(rendererUnavailable(win)?unavailable():error);}
 });
}

function attachRendererRecovery({app,win,drain,restart,isQuitting,dialog,logDir,delay=500,windowMs=60000}){
 const wc=win.webContents;
 let reloadPending=null,recoveryTimer=null,promptOpen=false,disposed=false,rendererFailures=[],gpuFailures=[];
 const recent=list=>list.filter(t=>Date.now()-t<windowMs);
 function log(event,details={}){
  // Only process status is recorded; never canvas contents, URLs or credentials.
  try{fs.mkdirSync(logDir,{recursive:true});const file=path.join(logDir,'display-events.jsonl');
   if(fs.existsSync(file)&&fs.statSync(file).size>256*1024)fs.renameSync(file,path.join(logDir,'display-events.previous.jsonl'));
   fs.appendFileSync(file,JSON.stringify({time:new Date().toISOString(),event,...details})+'\n');
  }catch{}
 }
 function reloadSaved(){
  if(reloadPending)return reloadPending;
  clearTimeout(recoveryTimer);recoveryTimer=null;
  reloadPending=(async()=>{await drain();if(!disposed&&!isQuitting()&&!wc.isDestroyed()){log('reload-saved');wc.reload();}})().finally(()=>{reloadPending=null;});
  return reloadPending;
 }
 async function offerRestart(reason){
  if(disposed||isQuitting()||promptOpen)return;
  promptOpen=true;
  try{
   const answer=await dialog.showMessageBox(win,{type:'warning',title:'画布显示异常',message:reason,detail:'可重启画布恢复显示；已保存的图片和画布会保留。重启前会检查正在生成的任务。',buttons:['重启画布','稍后处理'],defaultId:0,cancelId:1});
   if(answer.response===0&&!disposed&&!isQuitting())await restart();
  }catch(error){log('recovery-error',{message:String(error.message).slice(0,200)});}
  finally{promptOpen=false;}
 }
 function rendererGone(_event,details){
  log('renderer-gone',{reason:details.reason,exitCode:details.exitCode});
  if(disposed||isQuitting()||details.reason==='clean-exit')return;
  rendererFailures=recent(rendererFailures);rendererFailures.push(Date.now());
  clearTimeout(recoveryTimer);
  if(rendererFailures.length<=1){
   // Defer until Chromium has finished tearing down the old renderer.
   recoveryTimer=setTimeout(()=>{recoveryTimer=null;void reloadSaved().catch(error=>{log('reload-failed',{message:String(error.message).slice(0,200)});void offerRestart('画布未能重新显示。');});},delay);
  }else void offerRestart('画布显示进程连续异常，自动恢复已暂停。');
 }
 function childGone(_event,details){
  if(details.type!=='GPU')return;
  log('gpu-gone',{reason:details.reason,exitCode:details.exitCode});
  if(disposed||isQuitting()||details.reason==='clean-exit')return;
  gpuFailures=recent(gpuFailures);gpuFailures.push(Date.now());
  if(gpuFailures.length===3)void offerRestart('图形进程连续异常，画布可能无法正常显示。');
 }
 function loaded(){log('page-loaded');}
 function dispose(){disposed=true;clearTimeout(recoveryTimer);wc.removeListener('render-process-gone',rendererGone);wc.removeListener('did-finish-load',loaded);app.removeListener('child-process-gone',childGone);}
 wc.on('render-process-gone',rendererGone);wc.on('did-finish-load',loaded);wc.once('destroyed',dispose);app.on('child-process-gone',childGone);
 return {reloadSaved,dispose,log};
}
module.exports={rendererUnavailable,flushCanvas,attachRendererRecovery};
