'use strict';
const {app,BrowserWindow,Menu,Tray,nativeImage,dialog,shell,ipcMain,safeStorage}=require('electron');
const path=require('node:path');
const fs=require('node:fs/promises');
const {flushCanvas,attachRendererRecovery}=require('./renderer-recovery.cjs');
// Keep this source build separate from any existing desktop installation.
app.setName('留白画布');
app.setPath('userData',path.join(app.getPath('appData'),'liubai-canvas-source'));
if(process.platform==='win32')app.setAppUserModelId('local.liubai.canvas.source');
function trayMark(){
 const pixels=Buffer.alloc(16*16*4);
 for(let y=1;y<15;y++)for(let x=1;x<15;x++){
  const stroke=(x>=4&&x<=5&&y>=4&&y<=11)||(x>=4&&x<=11&&y>=10&&y<=11);
  pixels.writeUInt32LE(stroke?0xffffffff:0xff1b6554,(16*y+x)*4);
 }
 return nativeImage.createFromBitmap(pixels,{width:16,height:16});
}
if(!app.requestSingleInstanceLock()){app.quit();}else{
 let win,tray,quitting=false,quitPending=false,restartPending=false,server,canvasStore,recovery;
 let flushId=0;
 function flushWindow(){return flushCanvas({win,ipcMain,id:++flushId});}
 async function reload(){try{await flushWindow();await recovery.reloadSaved();}catch(e){if(e.code==='RENDERER_UNAVAILABLE'){try{await recovery.reloadSaved();}catch(error){dialog.showErrorBox('画布未能恢复',error.message);}}else if(e.code==='STORAGE_RECOVERY_FAILED'){const answer=dialog.showMessageBoxSync(win,{type:'question',title:'重新读取存档',message:'重试读取原存档？',detail:'原存档会保留。当前临时内容如需保留，请先导出项目。',buttons:['返回导出','重新读取'],defaultId:0,cancelId:0});if(answer===1)await recovery.reloadSaved();}else dialog.showErrorBox('画布尚未保存',e.message);}}
 async function restart(){
  if(restartPending||quitPending||quitting)return;restartPending=true;
  try{
   const jobDir=path.join(app.getPath('userData'),'generation-data','jobs');let names=[];
   try{names=await fs.readdir(jobDir);}catch(error){if(error.code!=='ENOENT')throw error;}
   let active=0;for(const name of names){if(!name.endsWith('.json'))continue;const job=JSON.parse(await fs.readFile(path.join(jobDir,name),'utf8'));if(['queued','running','uploading'].includes(job.status))active++;}
   if(active){const answer=dialog.showMessageBoxSync(win,{type:'warning',title:'重启画布',message:'仍有 '+active+' 项生成任务正在进行。',detail:'重启会中断这些请求。已保存的图片和记录会保留，重开后可在生成记录中检查结果。',buttons:['继续等待','仍然重启'],defaultId:0,cancelId:0});if(answer!==1)return;}
   try{await flushWindow();}catch(error){if(error.code!=='RENDERER_UNAVAILABLE')throw error;}
   await canvasStore.drain();await win.webContents.session.flushStorageData();
   recovery.log('app-relaunch');quitting=true;recovery.dispose();app.relaunch();app.exit(0);
  }catch(error){dialog.showErrorBox('暂时无法重启画布',error.message);}
  finally{restartPending=false;}
 }
 function show(){if(win){win.show();if(win.isMinimized())win.restore();win.focus();}}
 app.on('second-instance',show);app.on('activate',show);
 app.whenReady().then(async()=>{
  app.commandLine.appendSwitch('disable-features','AutofillServerCommunication');
  process.env.CANVAS_DATA_DIR=path.join(app.getPath('userData'),'generation-data');
  process.env.CLAUDE_AGENT_DATA_DIR=path.join(app.getPath('userData'),'claude-agent');
  const backend=require('./server.cjs');server=backend.server;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(4319,'127.0.0.1',resolve);});
  const origin='http://127.0.0.1:4319';
  require('./credential-store.cjs').registerCredentialIPC({ipcMain,safeStorage,dir:path.join(app.getPath('userData'),'credentials'),getWindow:()=>win,origin});
  canvasStore=require('./canvas-store.cjs').registerCanvasIPC({ipcMain,dir:path.join(app.getPath('userData'),'canvas-data'),getWindow:()=>win,origin});
  win=new BrowserWindow({width:1440,height:960,minWidth:850,minHeight:650,backgroundColor:'#f6f5f1',title:'留白画布',show:false,webPreferences:{preload:path.join(__dirname,'desktop-preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true}});
  recovery=attachRendererRecovery({app,win,drain:()=>canvasStore.drain(),restart,isQuitting:()=>quitting||quitPending||restartPending,dialog,logDir:path.join(app.getPath('userData'),'logs')});
  win.webContents.session.setPermissionRequestHandler((_wc,_p,cb)=>cb(false));
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',(event,url)=>{if(new URL(url).origin!==origin)event.preventDefault();});
  win.webContents.session.on('will-download',(_event,item)=>{item.setSaveDialogOptions({title:'保存文件',defaultPath:path.join(app.getPath('downloads'),item.getFilename())});});
  const appMenu=[{label:'生成记录与画布',click:show},{label:'打开数据文件夹',click:()=>shell.openPath(app.getPath('userData'))},{type:'separator'}];
  if(process.platform==='darwin')appMenu.push({role:'services',label:'服务'},{type:'separator'},{role:'hide',label:'隐藏留白画布'},{role:'hideOthers',label:'隐藏其他应用'},{role:'unhide',label:'全部显示'},{type:'separator'});
  appMenu.push({label:'退出留白',accelerator:'CmdOrCtrl+Q',click:()=>app.quit()});
  Menu.setApplicationMenu(Menu.buildFromTemplate([{label:'留白画布',submenu:appMenu},{label:'编辑',submenu:[{role:'undo',label:'撤销'},{role:'redo',label:'重做'},{type:'separator'},{role:'cut',label:'剪切'},{role:'copy',label:'复制'},{role:'paste',label:'粘贴'},{role:'selectAll',label:'全选'}]},{label:'视图',submenu:[{label:'刷新画布',accelerator:'CmdOrCtrl+R',click:reload},{label:'重启画布（修复白屏）',click:restart},{role:'togglefullscreen',label:'全屏'}]}]));
  if(process.platform!=='darwin'){
   tray=new Tray(trayMark());tray.setToolTip('留白画布 · 后台任务持续运行');tray.setContextMenu(Menu.buildFromTemplate([{label:'打开留白画布',click:show},{label:'退出留白',click:()=>app.quit()}]));tray.on('double-click',show);
  }else{app.dock?.setMenu(Menu.buildFromTemplate([{label:'打开留白画布',click:show}]));}
  win.on('close',e=>{if(!quitting){e.preventDefault();win.hide();}});
  win.once('ready-to-show',()=>win.show());await win.loadURL(origin);
 }).catch(err=>{dialog.showErrorBox('留白画布未能启动',err.code==='EADDRINUSE'?'端口 4319 已被占用。请关闭其他留白窗口或重启电脑后重试。':String(err.message));quitting=true;app.quit();});
 app.on('before-quit',async e=>{
  if(quitting)return;
  e.preventDefault();if(quitPending||restartPending)return;quitPending=true;
  const choice=dialog.showMessageBoxSync(win,{type:'question',title:'退出留白画布',message:'确认完全退出？',detail:'正在生成的请求会中断，尚未提交的排队任务会停止；已保存的图片和任务记录会保留。关闭窗口可让排队和生成继续在后台运行。',buttons:['继续后台运行','退出'],defaultId:0,cancelId:0});
  if(choice===0){quitPending=false;return;}
  try{try{await flushWindow();}catch(error){if(error.code!=='RENDERER_UNAVAILABLE')throw error;}await canvasStore.drain();await win.webContents.session.flushStorageData();quitting=true;recovery?.dispose();server?.close();app.quit();}
  catch(error){quitPending=false;show();if(error.code==='STORAGE_RECOVERY_FAILED'){const answer=dialog.showMessageBoxSync(win,{type:'question',title:'保留原存档并退出',message:'存档未恢复，是否不保存退出？',detail:'原存档保持不变。当前临时内容如需保留，请先返回导出。',buttons:['返回导出','不保存退出'],defaultId:0,cancelId:0});if(answer===1){quitting=true;server?.close();app.quit();}}else dialog.showErrorBox('尚未保存，已保留画布窗口',error.message);}
 });
 app.on('window-all-closed',()=>{});
}
