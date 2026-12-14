import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const number=v=>Number.isSafeInteger(Number(v))&&Number(v)>=0?Number(v):0;
const text=(v,max=240)=>typeof v==='string'?v.slice(0,max):'';
const addressKey=(ip,port)=>`${String(ip||'').toLowerCase().replace(/^::ffff:/,'')}|${port}`;
export function scalar(value='') {
  let v=value.trim();
  if(v.startsWith('"')){const quoted=v.match(/^"(?:[^"\\]|\\.)*"/);if(!quoted)return '';try{return JSON.parse(quoted[0]);}catch{return '';}}
  if(v.startsWith("'")){const quoted=v.match(/^'(?:[^']|'')*'/);return quoted?quoted[0].slice(1,-1).replace(/''/g,"'"):'';}
  return v.replace(/\s+#.*$/,'').trim();
}
export function field(yaml,key) {return scalar(yaml.match(new RegExp('^'+key+':[ \\t]*(.*)$','m'))?.[1]||'');}
export function routeOf(c) {
  const chain=Array.isArray(c.chains)?c.chains:[];
  const exit=String(chain[0]||'').toUpperCase();
  if(exit==='DIRECT')return 'direct';
  if(!exit||['REJECT','REJECT-DROP','PASS','COMPATIBLE'].includes(exit))return 'unknown';
  return 'proxy';
}
export class Tracker {
  constructor(){this.previous=null;this.history=new Map();this.rows=new Map();this.up=0;this.down=0;this.observedBuckets=new Map();this.active=[];this.speed={upload:0,download:0};this.epoch=0;}
  sample(snapshot,now=Date.now(),ports=new Map()) {
    const total={upload:number(snapshot.uploadTotal),download:number(snapshot.downloadTotal)};
    const connections=Array.isArray(snapshot.connections)?snapshot.connections:[];
    const prior=this.previous;
    const reset=!prior||total.upload<prior.upload||total.download<prior.download;
    if(reset){this.epoch=now;this.history.clear();}
    const dt=prior?Math.max(.001,(now-prior.time)/1000):1;
    const up=reset?0:total.upload-prior.upload,down=reset?0:total.download-prior.download;
    this.up+=up;this.down+=down;this.speed={upload:Math.round(up/dt),download:Math.round(down/dt)};
    if(up||down){const minute=Math.floor(now/60000)*60000;const bucket=this.observedBuckets.get(minute)||{time:minute,upload:0,download:0};bucket.upload+=up;bucket.download+=down;this.observedBuckets.set(minute,bucket);}
    const seen=new Map();this.active=[];
    for(const c of connections){
      const id=text(c.id,100);if(!id)continue;
      const meta=c.metadata||{};
      const old=reset?null:this.history.get(id);
      const identity=JSON.stringify([c.start||'',String(meta.network||'').toLowerCase(),addressKey(meta.sourceIP,meta.sourcePort)]);
      // Keep a confirmed owner for this exact connection when a later port snapshot misses it.
      // Kernel metadata remains authoritative; never borrow ownership from a different connection.
      const proc=text(meta.process)||text(meta.processPath?.split(/[\\/]/).pop())||(old?.identity===identity?old.proc:'')||(String(meta.network).toLowerCase()==='tcp'?ports.get(addressKey(meta.sourceIP,meta.sourcePort)):'')||'';
      const app=proc||(meta.uid?`UID ${meta.uid}`:'未识别软件');
      const host=text(meta.host||meta.sniffHost||meta.destinationIP||'未知目标').toLowerCase();
      const upload=number(c.upload),download=number(c.download),route=routeOf(c);
      const began=Date.parse(c.start);
      // First snapshot is a baseline; a newly observed older connection cannot be backdated safely.
      const fresh=!reset&&!old&&Number.isFinite(began)&&began>=Math.max(this.epoch,now-600000)&&began<=now;
      const u=old?(upload>=old.upload?upload-old.upload:0):(fresh?upload:0);
      const d=old?(download>=old.download?download-old.download:0):(fresh?download:0);
      if(!reset&&(u||d)){
        const time=Math.floor(now/60000)*60000;
        const key=JSON.stringify([time,app,host,route]);
        const row=this.rows.get(key)||{time,app,host,route,upload:0,download:0,connections:0};
        row.upload+=u;row.download+=d;if(!old)row.connections++;this.rows.set(key,row);
      }
      seen.set(id,{upload,download});
      this.history.set(id,{upload,download,lastSeen:now,identity,proc});
      this.active.push({id,app,host,ip:text(meta.destinationIP),route,node:text(c.chains?.[0]),upload,download,start:Number.isFinite(began)?began:null});
    }
    this.previous={...total,time:now,seen};
    for(const [id,entry] of this.history)if(now-entry.lastSeen>600000)this.history.delete(id);
    return {reset,upload:up,download:down};
  }
  disconnect(){this.previous=null;this.history.clear();this.speed={upload:0,download:0};this.active=[];}
  drain(now=Date.now()) {
    const rows=[...this.rows.values()];this.rows.clear();
    const observed={time:Math.floor(now/60000)*60000,upload:this.up,download:this.down};this.up=0;this.down=0;
    const observedBuckets=[...this.observedBuckets.values()];this.observedBuckets.clear();
    return {rows,observed,observedBuckets};
  }
}

export function requestJSON(endpoint,pathname,{method='GET',body,headers={},timeout=8000}={}) {
  return new Promise((resolve,reject)=>{
    const payload=body===undefined?undefined:JSON.stringify(body);
    let options;
    if(endpoint.socketPath)options={socketPath:endpoint.socketPath,path:pathname};
    else {const u=new URL(pathname,endpoint.url);options={protocol:u.protocol,hostname:u.hostname,port:u.port,path:u.pathname+u.search};}
    const transport=options.protocol==='https:'?https:http;
    let req,response,deadline,settled=false;
    const finish=(error,value)=>{
      if(settled)return;settled=true;clearTimeout(deadline);
      if(error){response?.destroy();req?.destroy();reject(error);}else resolve(value);
    };
    req=transport.request({...options,method,headers:{Accept:'application/json',...(endpoint.secret?{Authorization:`Bearer ${endpoint.secret}`} : {}),...headers,...(payload?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}:{})}},res=>{
      response=res;
      let chunks=[],size=0;
      res.on('aborted',()=>finish(new Error('响应中断')));
      res.on('error',error=>finish(error));
      res.on('close',()=>{if(!res.complete)finish(new Error('响应未完整接收'));});
      res.on('data',c=>{size+=c.length;if(size>8*1024*1024)finish(new Error('响应过大'));else chunks.push(c);});
      res.on('end',()=>{
        if(!res.complete){finish(new Error('响应未完整接收'));return;}
        if(res.statusCode<200||res.statusCode>=300){const error=new Error(`HTTP ${res.statusCode}`);error.status=res.statusCode;finish(error);return;}
        try{finish(null,JSON.parse(Buffer.concat(chunks).toString()||'{}'));}catch{finish(new Error('接口未返回 JSON'));}
      });
    });
    req.on('error',error=>finish(error));
    // A total deadline also covers responses that keep sending bytes without ever ending.
    deadline=setTimeout(()=>finish(new Error('请求超时')),timeout);
    if(payload)req.write(payload);req.end();
  });
}

export async function uploadQueuedBatches(stateDir,serverOrigin,token,{maxFiles=20,timeout=15000,onQuarantine=()=>{}}={}) {
  const files=fs.readdirSync(stateDir).filter(f=>f.endsWith('.json')).sort();
  let quarantined=0;
  const quarantine=(file,reason)=>{
    const failedDir=path.join(stateDir,'failed');fs.mkdirSync(failedDir,{recursive:true,mode:0o700});
    let destination=path.join(failedDir,path.basename(file));
    if(fs.existsSync(destination))destination=path.join(failedDir,`${crypto.randomUUID()}-${path.basename(file)}`);
    fs.renameSync(file,destination);
    fs.writeFileSync(destination+'.error.txt',reason+'\n',{mode:0o600});
    quarantined++;onQuarantine(path.basename(destination),reason);
  };
  for(const f of files.slice(0,maxFiles)){
    const file=path.join(stateDir,f);const source=fs.readFileSync(file,'utf8');let body;
    try{body=JSON.parse(source);}catch(error){if(!(error instanceof SyntaxError))throw error;quarantine(file,'JSON 数据损坏');continue;}
    try{
      await requestJSON({url:serverOrigin},'/api/ingest',{method:'POST',body,headers:{Authorization:`Bearer ${token}`},timeout});
      fs.unlinkSync(file);
    }catch(error){
      if(error.status===400||error.status===413){quarantine(file,`服务器拒绝该批次：HTTP ${error.status}`);continue;}
      return {ok:false,status:error.status,quarantined};
    }
  }
  return {ok:true,quarantined};
}
export function discoverController(config={}){
  if(config.controller?.url){
    const url=new URL(config.controller.url);
    if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname))throw new Error('Clash 控制接口必须使用本机回环地址');
    return {url:url.origin,secret:config.controller.secret||''};
  }
  if(process.platform!=='win32')throw new Error('请在 collector.config.json 中设置 CMFA 本机控制接口和密钥');
  const dir=config.clashDir||path.join(process.env.APPDATA||'','io.github.clash-verge-rev.clash-verge-rev');
  const candidates=['clash-verge.yaml','config.yaml'];
  for(const name of candidates){
    try{const yaml=fs.readFileSync(path.join(dir,name),'utf8');const secret=field(yaml,'secret'),pipe=field(yaml,'external-controller-pipe'),address=field(yaml,'external-controller');
      if(pipe.startsWith('\\\\.\\pipe\\'))return {socketPath:pipe,secret,clashDir:dir};
      if(address){let u=new URL('http://'+address);if(['127.0.0.1','localhost','[::1]'].includes(u.hostname))return {url:u.origin,secret,clashDir:dir};}
    }catch{}
  }
  throw new Error('未找到可用的 Clash Verge 本机控制接口，请先打开 Clash Verge');
}
export function readSubscription(dir){
  const unavailable={available:false,name:'当前订阅',error:'没有可读取的机场套餐缓存；请在机场账户中查看总用量。',source:'Clash Verge 订阅缓存'};
  if(!dir)return unavailable;
  try{
    const yaml=fs.readFileSync(path.join(dir,'profiles.yaml'),'utf8');const current=field(yaml,'current');
    const entries=yaml.split(/(?=^[ \t]*- uid:)/m).slice(1).map(original=>{
      const indent=original.match(/^([ \t]*)- uid:/)?.[1]||'';
      const block=indent?original.replace(new RegExp('^'+indent,'gm'),''):original;
      const get=k=>scalar(block.match(new RegExp('^  '+k+':[ \\t]*(.*)$','m'))?.[1]||'');
      const getNum=k=>{const v=block.match(new RegExp('^    '+k+':[ \\t]*(\\d+)','m'))?.[1];return v===undefined?null:Number(v);};
      const uid=scalar(block.match(/^- uid:[ \t]*(.*)$/m)?.[1]||'');
      return {uid,type:get('type'),upload:getNum('upload'),download:getNum('download'),total:getNum('total'),expire:getNum('expire'),updatedAt:Number(get('updated'))*1000};
    });
    const matches=entries.filter(p=>p.type==='remote');
    const p=matches.find(p=>p.uid===current);
    if(!p)return {...unavailable,activeProfileMatches:false,error:'当前活动订阅无可用缓存。'};
    if(!p||p.total===null||p.upload===null||p.download===null)return unavailable;
    return {available:true,name:'当前订阅缓存',upload:p.upload,download:p.download,total:p.total,expire:p.expire?p.expire*1000:null,updatedAt:p.updatedAt,source:'Clash Verge 订阅缓存（非实时账单）',error:'',activeProfileMatches:p.uid===current};
  }catch{return unavailable;}
}
function portMap(){return new Promise(resolve=>{
  const script="$names=@{}; Get-Process -ErrorAction SilentlyContinue | ForEach-Object { $names[$_.Id]=$_.ProcessName+'.exe' }; $rows=@(Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue | ForEach-Object { if($names.ContainsKey([int]$_.OwningProcess)){ [pscustomobject]@{ip=$_.LocalAddress;port=[string]$_.LocalPort;name=$names[[int]$_.OwningProcess]} } }); ConvertTo-Json -Compress -InputObject $rows";
  execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:15000,maxBuffer:1024*1024},(err,out)=>{const m=new Map();if(!err)try{for(const row of JSON.parse(out||'[]'))m.set(addressKey(row.ip,row.port),row.name);}catch{}resolve(m);});
});}
const pause=ms=>new Promise(r=>setTimeout(r,ms));
function commitTemp(temp,file){
  try{fs.renameSync(temp,file);}catch(error){
    if(error.code!=='EXDEV')throw error;
    // Some redirected Windows profile folders cannot rename even within one directory.
    // The uploader runs after this synchronous copy; a leftover temp is replayed on restart.
    fs.copyFileSync(temp,file);const fd=fs.openSync(file,'r+');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.unlinkSync(temp);
  }
}
function atomic(file,body){const temp=file+'.tmp';fs.writeFileSync(temp,body,{mode:0o600});commitTemp(temp,file);}
export async function main(){
  const configFile=path.resolve(process.argv[2]||path.join(here,'collector.config.json'));
  if(!fs.existsSync(configFile))throw new Error('请先从面板“添加设备”下载配置，保存为 collector.config.json');
  const config=JSON.parse(fs.readFileSync(configFile,'utf8'));
  if(!config.serverUrl||!config.token||!config.deviceId)throw new Error('采集器配置需要 serverUrl、deviceId、token');
  let server=new URL(config.serverUrl);
  if(server.protocol!=='https:'&&!(server.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(server.hostname)))throw new Error('远程上报必须使用 HTTPS；仅本机允许 HTTP');
  const stateDir=path.join(path.dirname(configFile),'collector-data',String(config.deviceId).replace(/[^\w-]/g,''));
  fs.mkdirSync(stateDir,{recursive:true,mode:0o700});const lockFile=path.join(stateDir,'collector.lock');
  try{if(fs.existsSync(lockFile)){const pid=Number(fs.readFileSync(lockFile,'utf8'));try{process.kill(pid,0);throw new Error('此设备的采集器已运行，请勿重复启动');}catch(e){if(e.code!=='ESRCH')throw e;}fs.unlinkSync(lockFile);}fs.writeFileSync(lockFile,String(process.pid),{flag:'wx',mode:0o600});}catch(e){throw new Error('无法取得采集器锁：'+e.message);}
  for(const name of fs.readdirSync(stateDir).filter(name=>name.endsWith('.json.tmp'))){
    const temp=path.join(stateDir,name);try{JSON.parse(fs.readFileSync(temp,'utf8'));}catch{continue;}
    commitTemp(temp,temp.slice(0,-4));
  }
  const tracker=new Tracker();let endpoint,ports=new Map(),lastPorts=0,updatingPorts=false,lastDiscover=0,lastFlush=Date.now(),lastMeta=0,subscription={available:false},stopping=false,lastError='',lastSend=0;
  const status={connected:false,error:'等待连接 Clash',version:null,transport:null,processMode:null,startedAt:Date.now(),intervalMs:250};
  const send=async()=>{
    const result=await uploadQueuedBatches(stateDir,server.origin,config.token,{onQuarantine:()=>console.error('一个无法上传的批次已保留在 collector-data 对应设备的 failed 目录，继续上传其余记录。')});
    if(!result.ok){const msg=result.status===401?'设备凭证无效或已撤销，请在面板重新添加设备':`暂未连上总账服务（${result.status?'HTTP '+result.status:'网络不可达'}），记录已保存在本机等待补传`;
      if(msg!==lastError){console.log(msg);lastError=msg;}return false;
    }
    if(lastError){console.log('已重新连接总账，继续补传。');lastError='';}return true;
  };
  let sending=false;
  const flush=()=>{
    const at=Date.now(),data=tracker.drain(at);
    // Bound each request while retaining every row; observed counters are included exactly once.
    const minutes=new Set([...data.rows.map(r=>r.time),...data.observedBuckets.map(r=>r.time)]);
    if(!minutes.size)minutes.add(data.observed.time);
    const chunks=[];
    for(const minute of minutes){const rows=data.rows.filter(r=>r.time===minute);const obs=data.observedBuckets.find(r=>r.time===minute)||{time:minute,upload:0,download:0};
      for(let i=0;i<Math.max(rows.length,1);i+=800)chunks.push({rows:rows.slice(i,i+800),observed:i===0?obs:{time:minute,upload:0,download:0}});
    }
    for(let i=0;i<chunks.length;i++){
      const batchId=crypto.randomUUID();
      const batch={batchId,at,status:{...status},speed:{...tracker.speed},rows:chunks[i].rows,observed:chunks[i].observed,connections:tracker.active.slice(0,150),subscription};
      atomic(path.join(stateDir,`${at}-${i}-${batchId}.json`),JSON.stringify(batch));
    }
    if(!sending){sending=true;send().catch(()=>{console.error('补传暂未完成，已保留本机记录。');}).finally(()=>{sending=false;});}
  };
  const stop=()=>{stopping=true;};process.on('SIGINT',stop);process.on('SIGTERM',stop);
  process.on('message',message=>{if(message?.type==='stop')stop();});
  console.log('流量采集器已启动。仅从本次接入开始记录；Ctrl+C 停止。');
  try{
    while(!stopping){const start=Date.now();
      if(process.platform==='win32'&&!updatingPorts&&start-lastPorts>5000){updatingPorts=true;portMap().then(m=>{ports=m;lastPorts=Date.now();updatingPorts=false;});}
      try{
        if(!endpoint||start-lastDiscover>30000){endpoint=discoverController(config);lastDiscover=start;status.transport=endpoint.socketPath?'Windows 命名管道':'本机 HTTP';}
        if(start-lastMeta>60000){const [v,c]=await Promise.all([requestJSON(endpoint,'/version'),requestJSON(endpoint,'/configs')]);status.version=v.version;status.processMode=c['find-process-mode']||null;subscription=readSubscription(endpoint.clashDir);lastMeta=start;}
        const sample=await requestJSON(endpoint,'/connections');tracker.sample(sample,Date.now(),ports);status.connected=true;status.error=null;
      }catch(e){if(status.connected||status.error==='等待连接 Clash')console.log('等待 Clash 接口，请确认客户端已运行且控制接口可用。');status.connected=false;status.error='无法连接本机 Clash 控制接口，请检查客户端和密钥。';tracker.disconnect();endpoint=null;}
      if(Date.now()-lastFlush>=5000){flush();lastFlush=Date.now();}
      await pause(Math.max(status.connected?30:1000,250-(Date.now()-start)));
    }
    flush();for(let i=0;sending&&i<20;i++)await pause(500);
  }finally{try{fs.unlinkSync(lockFile);}catch{}if(process.connected)process.disconnect();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e.message);process.exitCode=1;});
