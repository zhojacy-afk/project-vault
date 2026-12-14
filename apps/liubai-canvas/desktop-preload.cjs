'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('liubaiCredentials',Object.freeze({
 platform:process.platform,
 load:()=>ipcRenderer.invoke('liubai:credentials:load'),
 save:(id,value)=>ipcRenderer.invoke('liubai:credentials:save',id,value)
}));
contextBridge.exposeInMainWorld('liubaiStorage',Object.freeze({
 loadBoard:()=>ipcRenderer.invoke('liubai:canvas:load'),
 saveBoard:board=>ipcRenderer.invoke('liubai:canvas:save',board),
 loadTasks:()=>ipcRenderer.invoke('liubai:tasks:load'),
 saveTask:task=>ipcRenderer.invoke('liubai:tasks:save',task),
 onFlush:handler=>{ipcRenderer.removeAllListeners('liubai:canvas:flush');ipcRenderer.on('liubai:canvas:flush',async(_event,id)=>{
  try{const error=await handler();ipcRenderer.send('liubai:canvas:flushed',id,error||null);}
  catch(e){ipcRenderer.send('liubai:canvas:flushed',id,{message:String(e.message||e),code:e.code||''});}
 });}
}));
