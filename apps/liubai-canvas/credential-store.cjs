'use strict';
const {createJobStore}=require('./job-store.cjs');
const PROFILE_IDS=new Set(['gpt','gpt-alt','gemini','gemini-pro','claude']);

function createCredentialStore({safeStorage,dir}){
 const store=createJobStore(dir);
 let queue=Promise.resolve();
 async function available(){
  const ready=safeStorage.isAsyncEncryptionAvailable?await safeStorage.isAsyncEncryptionAvailable():safeStorage.isEncryptionAvailable();
  if(!ready)throw new Error('系统加密暂不可用，Key 尚未保存。请重启软件后再试。');
 }
 async function encrypt(text){return safeStorage.encryptStringAsync?await safeStorage.encryptStringAsync(text):safeStorage.encryptString(text);}
 async function decrypt(data){return safeStorage.decryptStringAsync?(await safeStorage.decryptStringAsync(data)).result:safeStorage.decryptString(data);}
 function validate(id,value){
  if(!PROFILE_IDS.has(id)||!value||typeof value!=='object')throw new Error('模型配置无效。');
  const clean={};for(const field of ['base','model','key']){
   if(typeof value[field]!=='string'||value[field].length>(field==='key'?8192:2048))throw new Error('模型配置格式无效。');
   clean[field]=value[field];
  }
  return clean;
 }
 async function load(){
  await queue.catch(()=>{});await available();
  const record=await store.read('profiles');const profiles={};
  for(const [id,ciphertext]of Object.entries(record?.profiles||{})){
   try{profiles[id]=validate(id,JSON.parse(await decrypt(Buffer.from(ciphertext,'base64'))));}
   catch{throw new Error('已保存的 Key 无法解密；原文件已保留，请使用原系统账户打开。');}
  }
  return profiles;
 }
 function save(id,value){
  const clean=validate(id,value);
  const next=queue.catch(()=>{}).then(async()=>{
   await available();
   const record=await store.read('profiles')||{id:'profiles',status:'encrypted',profiles:{}};
   record.profiles[id]=(await encrypt(JSON.stringify(clean))).toString('base64');
   await store.save(record);
  });
  queue=next;return next;
 }
 return {load,save};
}

function registerCredentialIPC({ipcMain,safeStorage,dir,getWindow,origin}){
 const store=createCredentialStore({safeStorage,dir});
 function check(event){
  const win=getWindow();
  if(!win||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame||new URL(event.senderFrame.url).origin!==origin)throw new Error('不允许读取模型配置。');
 }
 ipcMain.handle('liubai:credentials:load',async event=>{check(event);return store.load();});
 ipcMain.handle('liubai:credentials:save',async(event,id,value)=>{check(event);await store.save(id,value);return true;});
}
module.exports={createCredentialStore,registerCredentialIPC};
