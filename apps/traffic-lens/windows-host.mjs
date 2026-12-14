import { createTrafficServer } from './server.mjs';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const root=path.dirname(fileURLToPath(import.meta.url));
const dataDir=path.join(root,'data');
fs.mkdirSync(dataDir,{recursive:true});
const settings=JSON.parse(fs.readFileSync(path.join(root,'windows-settings.json'),'utf8'));
const port=settings.port||8787;
const configFile=path.join(root,'collector.config.json');
const stopFile=path.join(dataDir,'stop.request');
const pidFile=path.join(dataDir,'host.pid');
const logFile=path.join(dataDir,'background.log');
function log(message){
  try{if(fs.existsSync(logFile)&&fs.statSync(logFile).size>5*1024*1024)fs.renameSync(logFile,logFile+'.previous');}catch{}
  fs.appendFileSync(logFile,`${new Date().toISOString()} ${message}\n`);
}
// Never inherit an unrelated deployment password that would reset the installed account.
delete process.env.ADMIN_PASSWORD;
const {server,store}=createTrafficServer({port,publicUrl:`http://127.0.0.1:${port}`,dataDir,username:'owner'});
let collector=null,stopping=false,restart=null,watch=null;
server.on('error',error=>{log(`启动失败 ${error.code||error.name}`);store.close();process.exitCode=1;});
function startCollector(){
  if(stopping)return;
  // Windows can reuse PIDs after a restart. Only a matching collector owns its lock.
  try{
    const config=JSON.parse(fs.readFileSync(configFile,'utf8'));
    const lock=path.join(root,'collector-data',String(config.deviceId).replace(/[^\w-]/g,''),'collector.lock');
    if(fs.existsSync(lock)){
      const oldPid=Number(fs.readFileSync(lock,'utf8'));
      if(Number.isInteger(oldPid)&&oldPid>0){
        const script=`$p=Get-CimInstance Win32_Process -Filter "ProcessId=${oldPid}" -ErrorAction Stop; if($p){ConvertTo-Json -Compress -InputObject @{exe=$p.ExecutablePath;cmd=$p.CommandLine}}else{'null'}`;
        const result=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:10000,encoding:'utf8'}).trim());
        const matching=result&&String(result.exe).toLowerCase()===process.execPath.toLowerCase()&&String(result.cmd).toLowerCase().includes(path.join(root,'collector.mjs').toLowerCase())&&String(result.cmd).toLowerCase().includes(configFile.toLowerCase());
        if(!matching){fs.unlinkSync(lock);log('已清理没有对应采集进程的旧锁。');}
      }
    }
  }catch(error){log(`检查采集锁 ${error.code||error.name}`);}
  collector=spawn(process.execPath,[path.join(root,'collector.mjs'),configFile],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
  collector.stdout.on('data',chunk=>log(chunk.toString().trim()));
  collector.stderr.on('data',chunk=>log(chunk.toString().trim()));
  collector.on('error',error=>log(`采集进程错误 ${error.code||error.name}`));
  collector.on('exit',(code,signal)=>{
    log(`采集进程结束 ${code??signal}`);collector=null;
    if(stopping)finish();else restart=setTimeout(startCollector,5000);
  });
}
function finish(){
  clearInterval(watch);clearTimeout(restart);
  server.close(()=>{try{fs.unlinkSync(pidFile);}catch{}log('已停止记录。');process.exit(0);});
}
function stop(){
  if(stopping)return;stopping=true;clearTimeout(restart);log('正在保存记录并停止。');
  if(collector?.connected){collector.send({type:'stop'});setTimeout(()=>collector?.kill(),25000).unref();}
  else finish();
}
server.listen(port,'127.0.0.1',()=>{
  if(fs.existsSync(stopFile))fs.unlinkSync(stopFile);
  if(!fs.existsSync(configFile)){
    const device=store.createDevice(`这台电脑 · ${os.hostname()}`,`http://127.0.0.1:${port}`);
    fs.writeFileSync(configFile,JSON.stringify(device.collectorConfig,null,2),{flag:'wx',mode:0o600});
  }
  fs.writeFileSync(pidFile,String(process.pid));
  log(`本机账本启动于 127.0.0.1:${port}`);
  startCollector();watch=setInterval(()=>{if(fs.existsSync(stopFile))stop();},1000);
});
process.on('SIGINT',stop);process.on('SIGTERM',stop);
