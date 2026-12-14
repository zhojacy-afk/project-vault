'use strict';
const nodeHTTPS=require('node:https');

function defaultSession(){
 if(!process.versions.electron||process.type==='renderer')return null;
 return require('electron').session.defaultSession;
}
function proxyURL(directive){
 const first=String(directive||'').split(';')[0].trim();
 if(!first||first==='DIRECT')return null;
 const match=/^(PROXY|HTTPS)\s+(\[[\da-f:.]+\]|[\w.-]+):(\d{1,5})$/i.exec(first);
 if(!match||Number(match[3])<1||Number(match[3])>65535)throw Object.assign(new Error('系统代理类型或地址不受支持，请配置 HTTP 或 HTTPS 代理。'),{code:'SYSTEM_PROXY_UNSUPPORTED'});
 return new URL((match[1].toUpperCase()==='HTTPS'?'https://':'http://')+match[2]+':'+match[3]).origin;
}
function createSystemProxyResolver({getSession=defaultSession}={}){
 return async function resolveSystemProxy(raw){
  const session=getSession();if(!session)return null;
  // Resolve the operating-system/PAC preference only; Chromium sends no API request.
  return proxyURL(await session.resolveProxy(String(raw)));
 };
}
function createProxyAgent(proxy,{https=nodeHTTPS}={}){
 const url=new URL(proxy);
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw new Error('系统代理地址无效。');
 // Node >=24.5 supports proxyEnv. Dedicated agent; caller destroys it on request close.
 return new https.Agent({keepAlive:false,proxyEnv:{HTTPS_PROXY:url.origin}});
}
module.exports={resolveSystemProxy:createSystemProxyResolver(),createSystemProxyResolver,createProxyAgent};
