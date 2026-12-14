"use strict";
const {storage,entrypoints}=require("uxp");
const host=require("./host.js");
const {createClient,normalizeBaseUrl}=require("./api.js");
const {toBase64}=require("./raster.js");
const client=createClient();
const $=id=>document.getElementById(id);
let initialized=false, busy=false, sequence=0, pending=null, pendingDownload=null, savedOrigin="", credentialLoad=0;
function status(message,kind=""){ $("status").textContent=message;$("status").className="status"+(kind?" "+kind:""); }
function visible(id,on){$(id).classList.toggle("hidden",!on);}
function lock(value,cancellable=false){busy=value;for(const id of ["capture","generate","save","forget","baseUrl","model","apiKey","padding","retryDownload"])$(id).disabled=value;$("apply").disabled=value||!pending;visible("cancel",value&&cancellable);$("badge").textContent=value?"处理中":pending?"可应用":$("apiKey").value.trim()?"已配置":"待配置";}
function config(){
  const baseUrl=normalizeBaseUrl($("baseUrl").value),key=$("apiKey").value.trim(),model=$("model").value.trim(),padding=Number($("padding").value);
  if(!key)throw new Error("请先填写中转站 API Key。");
  if(!model)throw new Error("请填写中转站支持的图片编辑模型名称。");
  if(!Number.isFinite(padding)||padding<0||padding>100)throw new Error("周边参考范围应在 0–100% 之间。");
  return {baseUrl,key,model,padding};
}
function originFor(url){return /^https:\/\/[^/]+/i.exec(normalizeBaseUrl(url))[0];}
function keyName(origin){return "api-key:"+origin;}
function updateDestination(){try{$("destination").textContent="生成会将取景图与蒙版发送至 "+originFor($("baseUrl").value).slice(8)+"。";}catch(_){$("destination").textContent="请填写有效的 HTTPS 中转站地址。";}}
function errorMessage(error){let message=error&&error.message?String(error.message):"操作未完成，请重试。";const key=$("apiKey").value.trim();if(key)message=message.split(key).join("[已隐藏]");return message.slice(0,600);}
function showCapture(snapshot){$("sourceImage").src="data:image/png;base64,"+toBase64(snapshot.imageBytes);$("selectionInfo").textContent=snapshot.documentName+" · 取景 "+snapshot.bounds.side+" × "+snapshot.bounds.side+" px";visible("captureView",true);visible("empty",false);}
async function capture(){if(busy)return;lock(true);status("正在读取选区和周边画面…");try{const snapshot=await host.capture(Number($("padding").value));showCapture(snapshot);status("取景已更新。点击生成时会重新读取当前选区。","success");}catch(e){status(errorMessage(e),"error");}finally{lock(false);}}
async function generate(){
  if(busy)return;
  let cfg;try{cfg=config();}catch(e){status(errorMessage(e),"error");return;}
  const prompt=$("prompt").value.trim();const id=++sequence;pending=null;pendingDownload=null;visible("resultSection",false);visible("retryDownload",false);lock(true,true);
  try{
    status("正在读取当前选区…");const snapshot=await host.capture(cfg.padding);if(id!==sequence)return;showCapture(snapshot);
    const instruction="Edit only the transparent area of the supplied mask. Preserve the composition, camera, perspective, lighting and all unmasked content. Return the full square image with the exact same framing. "+(prompt||"Remove the selected object and naturally fill in the background.");
    status("正在生成，请稍候。此过程可能需要数分钟…");
    const response=await client.requestEdits({...cfg,prompt:instruction,imageBytes:snapshot.imageBytes,maskBytes:snapshot.maskBytes,size:"1024x1024",timeoutMs:600000});
    if(id!==sequence)return;
    pendingDownload={snapshot,asset:response.images[0],prompt};await download(id);
  }catch(e){if(id===sequence){status(errorMessage(e),"error");visible("retryDownload",!!pendingDownload);}}finally{if(id===sequence)lock(false);}
}
async function download(id){const item=pendingDownload;status("正在读取生成图片…");const result=await client.fetchResult(item.asset);if(id!==sequence)return;pending={snapshot:item.snapshot,bytes:result.bytes,prompt:item.prompt};pendingDownload=null;$("resultImage").src="data:"+result.mime+";base64,"+toBase64(result.bytes);visible("resultSection",true);visible("retryDownload",false);$("apply").textContent="应用到新图层";status("生成完成。确认预览后应用到原文档。","success");}
async function retryDownload(){if(busy||!pendingDownload)return;const id=++sequence;lock(true,true);try{await download(id);}catch(e){if(id===sequence)status(errorMessage(e),"error");}finally{if(id===sequence)lock(false);}}
async function apply(){if(busy||!pending)return;const item=pending;lock(true);status("正在建立结果图层与选区蒙版…");try{await host.apply(item.snapshot,item.bytes,item.prompt);pending=null;$("apply").textContent="已应用到新图层";status("已应用。可在图层面板调整蒙版，或用 Ctrl+Z 撤销。","success");}catch(e){status(errorMessage(e),"error");}finally{lock(false);$("apply").disabled=!pending;}}
async function save(){if(busy)return;lock(true);try{const cfg=config(),origin=originFor(cfg.baseUrl);await storage.secureStorage.setItem(keyName(origin),cfg.key);localStorage.setItem("settings-v1",JSON.stringify({baseUrl:cfg.baseUrl,model:cfg.model,padding:cfg.padding}));savedOrigin=origin;$("baseUrl").value=cfg.baseUrl;updateDestination();status("连接已保存到本机；尚未验证模型权限。","success");}catch(e){status(errorMessage(e),"error");}finally{lock(false);}}
async function forget(){if(busy)return;lock(true);try{const origin=originFor($("baseUrl").value);await storage.secureStorage.removeItem(keyName(origin));$("apiKey").value="";status("此中转站的本机 Key 已清除。");}catch(e){status(errorMessage(e),"error");}finally{lock(false);}}
async function changedUrl(){updateDestination();try{const origin=originFor($("baseUrl").value);if(origin!==savedOrigin){const load=++credentialLoad;$("apiKey").value="";savedOrigin=origin;try{const bytes=await storage.secureStorage.getItem(keyName(origin));if(load===credentialLoad&&!busy&&!$("apiKey").value)$("apiKey").value=new TextDecoder().decode(bytes);}catch(_){}if(!busy)lock(false);}}catch(_){} }
async function init(){
  if(initialized)return;initialized=true;
  $("capture").addEventListener("click",capture);$("generate").addEventListener("click",generate);$("apply").addEventListener("click",apply);$("save").addEventListener("click",save);$("forget").addEventListener("click",forget);
  $("retryDownload").addEventListener("click",retryDownload);
  $("cancel").addEventListener("click",()=>{sequence++;client.cancel();lock(false);visible("retryDownload",!!pendingDownload);status("已停止本机等待。中转站仍可能继续生成和计费，请核对记录后再提交。");});
  $("toggleSettings").addEventListener("click",()=>{const open=$("settingsBody").classList.contains("hidden");visible("settingsBody",open);$("toggleSettings").setAttribute("aria-expanded",String(open));$("settingsChevron").textContent=open?"−":"+";});
  $("baseUrl").addEventListener("change",changedUrl);$("baseUrl").addEventListener("input",updateDestination);
  try{const cfg=JSON.parse(localStorage.getItem("settings-v1")||"null");if(cfg){$("baseUrl").value=normalizeBaseUrl(cfg.baseUrl);$("model").value=cfg.model||"gpt-image-2";$("padding").value=String(cfg.padding===undefined?25:cfg.padding);}}catch(_){status("本地设置不可用，请重新填写连接信息。","error");}
  await changedUrl();if($("apiKey").value){status("连接信息已恢复，可读取当前选区。");visible("settingsBody",false);$("toggleSettings").setAttribute("aria-expanded","false");$("settingsChevron").textContent="+";}
  lock(false);$("apply").disabled=true;
}
entrypoints.setup({panels:{selectionAI:{show(){init().catch(()=>status("面板初始化失败，请重新加载插件。","error"));}}},plugin:{destroy(){sequence++;client.cancel();pending=null;pendingDownload=null;}}});
init().catch(()=>status("面板初始化失败，请重新加载插件。","error"));
