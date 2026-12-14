'use strict';
// Local-only server. API credentials are forwarded per request, never stored or logged.
const http=require('node:http');
const upstreamRequest=require('./upstream-request.cjs');
const {resolveSystemProxy}=require('./system-proxy.cjs');
const fs=require('node:fs');
const path=require('node:path');
const dns=require('node:dns').promises;
const net=require('node:net');
const ROOT=path.resolve(__dirname,'ui');
const PORT=Number(process.env.CANVAS_PORT)||4317;
const MAX=40*1024*1024;
const {createBroker}=require('./job-broker.cjs');
const broker=createBroker({resolveTarget,dir:path.join(process.env.CANVAS_DATA_DIR||path.join(__dirname,'data'),'jobs')});
const claudeAgent=require('./claude-agent.cjs').createClaudeAgent({resolveTarget,dir:process.env.CLAUDE_AGENT_DATA_DIR||path.join(process.env.CANVAS_DATA_DIR||path.join(__dirname,'data'),'claude-agent')});
function isPublicIPv4(address){const p=address.split('.').map(Number);return p.length===4&&!((p[0]===0)||(p[0]===10)||(p[0]===127)||(p[0]===169&&p[1]===254)||(p[0]===172&&p[1]>=16&&p[1]<=31)||(p[0]===192&&p[1]===168)||(p[0]===100&&p[1]>=64&&p[1]<=127)||(p[0]===192&&p[1]===0)||(p[0]===198&&(p[1]===18||p[1]===19))||p[0]>=224);}
async function resolveTarget(raw){let u;try{u=new URL(raw);}catch{throw new Error('API 地址无效。');}if(u.protocol!=='https:'||u.username||u.password||u.hash||net.isIP(u.hostname)||u.hostname.includes(':')||!u.hostname.includes('.')||/\.(localhost|local|internal|home|test|invalid)$/i.test(u.hostname))throw new Error('本地转发仅支持公共 HTTPS 域名。');const addresses=await dns.lookup(u.hostname,{all:true,family:4});if(!addresses.length||addresses.some(x=>!isPublicIPv4(x.address)))throw new Error('目标域名未解析到允许的公共网络地址。');return {url:u,address:addresses[0].address,addresses,proxy:await resolveSystemProxy(u.href)};}
function error(res,status,message){if(res.headersSent){res.destroy();return;}res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify({error:{message}}));}
async function proxy(req,res,image){
 if((image&&req.method!=='GET')||(!image&&!['GET','POST'].includes(req.method)))return error(res,405,'请求方法不支持。');
 if(!image&&!(/^Bearer .+/.test(req.headers.authorization||'')||req.headers['x-goog-api-key']||req.headers['x-api-key']))return error(res,401,'缺少 API Key。');
 let target;try{target=await resolveTarget(req.headers['x-canvas-target']);}catch(e){return error(res,400,e.message);}
 const headers={'Accept':image?'image/*':'application/json'};
 if(!image){if(req.headers.authorization)headers.Authorization=req.headers.authorization;if(req.headers['x-goog-api-key'])headers['x-goog-api-key']=req.headers['x-goog-api-key'];if(req.headers['x-api-key'])headers['x-api-key']=req.headers['x-api-key'];if(req.headers['anthropic-version'])headers['anthropic-version']=req.headers['anthropic-version'];if(req.headers['content-type'])headers['Content-Type']=req.headers['content-type'];}
 let total=0,responseSize=0;
 const upstream=upstreamRequest.request(target,{method:req.method,headers},remote=>{
  if(remote.statusCode>=300&&remote.statusCode<400){remote.destroy();return error(res,502,'目标接口返回了重定向。请填写最终接口地址。');}
  res.writeHead(remote.statusCode,{'Content-Type':remote.headers['content-type']||'application/octet-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  remote.on('end',()=>res.end());remote.on('error',()=>res.destroy());remote.on('aborted',()=>res.destroy());
  remote.on('data',chunk=>{responseSize+=chunk.length;if(responseSize>MAX){remote.destroy();upstream.destroy();res.destroy();return;}if(!res.write(chunk))remote.pause();});res.on('drain',()=>remote.resume());
 });
 upstream.setTimeout(900000,()=>upstream.destroy(new Error('timeout')));
 upstream.on('error',()=>error(res,502,'无法访问服务商，或请求已超时。请检查地址和网络。'));
 req.on('data',chunk=>{total+=chunk.length;if(total>MAX){upstream.destroy();error(res,413,'请求超过 40 MB。');req.destroy();return;}if(!upstream.write(chunk))req.pause();});upstream.on('drain',()=>req.resume());req.on('end',()=>upstream.end());req.on('aborted',()=>upstream.destroy());res.on('close',()=>{if(!res.writableEnded)upstream.destroy();});
}
const server=http.createServer(async(req,res)=>{
 const effectivePort=server.address()?.port||PORT;const host=req.headers.host;if(!['127.0.0.1:'+effectivePort,'localhost:'+effectivePort].includes(host))return error(res,403,'仅允许本机访问。');
 const pathname=new URL(req.url,'http://'+host).pathname;
 // Sandboxed previews have an opaque origin; only their read-only artifact requests are allowed.
 const previewRead=req.headers.origin==='null'&&['GET','HEAD'].includes(req.method)&&/^\/__claude\/sessions\/[0-9a-f-]{36}\/files\//i.test(pathname);
 const origin=req.headers.origin;if(origin&&!previewRead&&!['http://127.0.0.1:'+effectivePort,'http://localhost:'+effectivePort].includes(origin))return error(res,403,'仅允许本地画布发起请求。');
 if(pathname.startsWith('/__claude/')){try{return await claudeAgent(req,res,pathname);}catch{return error(res,500,'Claude 工作区暂时无法读取，请重试。');}}
 if(pathname==='/__health'){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});return res.end(JSON.stringify({liubaiRelay:true,jobs:true}));}
 if(pathname.startsWith('/__jobs/')){try{return await broker(req,res,pathname);}catch{return error(res,500,'本机任务记录暂时无法读取。');}}
 if(pathname==='/__api'||pathname==='/__image')return proxy(req,res,pathname==='/__image');
 if(req.method!=='GET'&&req.method!=='HEAD')return error(res,405,'请求方法不支持。');
 let file;try{file=path.resolve(ROOT,'.'+decodeURIComponent(pathname==='/'?'/index.html':pathname));}catch{return error(res,400,'地址无效。');}
 if(!file.startsWith(ROOT+path.sep))return error(res,403,'地址无效。');
 try{const data=await fs.promises.readFile(file);const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8'}[path.extname(file)]||'application/octet-stream';res.writeHead(200,{'Content-Type':mime,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https: http://localhost:* http://127.0.0.1:* data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});res.end(req.method==='HEAD'?undefined:data);}catch{return error(res,404,'文件不存在。');}
});
if(require.main===module){server.listen(PORT,'127.0.0.1',()=>console.log('留白画布已启动：http://127.0.0.1:'+PORT+'\n请在浏览器打开该地址。关闭本窗口即可停止服务。'));server.on('error',e=>{console.error(e.code==='EADDRINUSE'?'端口 '+PORT+' 已被占用，请关闭已有服务或修改 CANVAS_PORT。':'启动失败：'+e.code);process.exitCode=1;});}
module.exports={server,resolveTarget,isPublicIPv4};
