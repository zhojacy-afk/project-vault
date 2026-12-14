'use strict';
// Describe known evidence without treating an interrupted request as a failed generation.
(function(root){
 function describe(t){
  const raw=String(t.message||''),issue=t.issue||{},stage=issue.stage||t.stage||'',code=String(issue.code||'');
  const http=Number(issue.httpStatus)||Number(raw.match(/HTTP\s+(\d{3})/)?.[1])||0;
  const retry=!!(t.result||t.local||t.remoteId);
  const result=(label,reason,detail,action='',severity='warning',resumable=retry)=>({label,reason,detail,action,severity,resumable});
  if(t.status==='done')return result('已加入画布','生成完成，图片已保存','图片已加入画布，原始结果保留在生成记录中。','','success',true);
  if(t.status==='submitting')return result('正在提交','正在准备并提交请求','请求尚在提交中，请等待。','','normal',false);
  if(t.status==='queued')return result('排队中',t.queuePosition?'等待第 '+t.queuePosition+' 位':'等待前面的请求结束','同一接口的请求依次处理，轮到后自动提交；排队不占用生成等待时长。','关闭窗口后仍会继续，完全退出软件会停止队列。','normal',false);
  if(t.status==='running')return result('正在生成',t.remoteId?'服务商已接收，正在查询结果':'正在等待服务商返回图片','尚未收到完整结果。','','normal',false);
  if(code==='MANUAL_PAUSE'||/已暂停等待/.test(raw))return result('已暂停查询',t.local?'手动暂停等待，后台请求未取消':'手动暂停等待，生成结果待确认','你点击了暂停等待，画布停止查询结果。','可继续查询，已有请求不会重新提交。');
  if(code==='VIEW_WAIT_TIMEOUT'||/等待已达到设定时长，任务保留/.test(raw))return result('已暂停查询','前台等待已达设定时长','画布停止本轮等待，后台任务状态仍可查询。','稍后继续查询即可，不会重新生成。');
  if(code==='VIEW_REOPENED'||/任务已保留，点继续查询|页面曾关闭/.test(raw))return result('已暂停查询','画布重新打开，等待恢复查询','上一次前台等待已结束，任务记录仍保留。','点击继续查询取回已有结果。');
  if(code==='POLL_NOT_CONFIGURED'||/配置异步查询路径/.test(raw))return result('已暂停查询','已收到任务编号，缺少结果查询配置','服务商返回了异步任务编号，但当前接口没有配置查询路径。','需核对服务商的异步接口配置。');
  if(/保存失败|存储|写入磁盘|EXDEV|ENOSPC|QuotaExceededError/i.test(raw)||code==='LOCAL_STORAGE')return result(t.result?'图片待保存':'本机保存出错',t.result?'图片已返回，本机保存未完成':'任务记录未能写入本机','出错环节：本地保存。'+(t.result?'图片响应仍保留。':'请检查本机存储空间和数据目录。'),t.result?'保留当前窗口，修复存储问题后取回图片。':'本机记录无法确认请求结果，请核对详细记录。','error',!!t.result||!!t.remoteId);
  if(/请求未提交/.test(raw))return result('请求未提交',/ENOTFOUND|EAI_AGAIN|getaddrinfo/.test(code+' '+raw)?'服务商域名解析失败':'本机提交请求时出错','出错环节：本机准备请求。此次生成尚未发往服务商。','请检查地址、参考图或请求记录中的具体原因。','error',false);
  if(t.result&&(stage==='download'&&t.issue||/下载|解码|图片不是|图片超过|链接必须/.test(raw)))return result('图片待取回',/解码|图片不是/.test(raw)?'图片已返回，格式无法读取':http?'图片已生成，下载返回 HTTP '+http:'图片已生成，下载未完成','出错环节：图片下载或读取。生成响应已保留。','可再次取回图片，不会重新生成。','warning',true);
  if(t.result&&/画布元素已达上限/.test(raw))return result('图片待取回','画布元素已满，图片尚未加入','出错环节：加入画布。图片结果仍保留。','删除部分元素后取回图片。','warning',true);
  if(t.status==='ready')return result('图片待取回','图片响应已保存，尚未加入当前画布','生成响应已保留。','可取回图片，不会重新生成。','warning',true);
  if(code==='QUEUE_STOPPED')return result('请求未提交','后台退出，排队任务尚未发送','此任务在轮到生成前，本机后台已完全退出。','可重新发起生成。','warning',false);
  if(code==='WORKER_STOPPED'||/本地服务曾停止/.test(raw))return result('结果待确认','本机后台曾退出，请求已中断','出错环节：本机后台运行。无法确认服务商是否已完成生成。','请核对服务商记录；本机没有可继续等待的连接。','warning',false);
  const polling=['local_poll','remote_poll'].includes(stage);
  if(http&&stage==='local_poll')return result('已暂停查询','本机任务记录读取失败（'+http+'）','出错环节：查询本机记录。尚不能据此判断服务商是否生成成功。','检查本机后台后继续查询原任务。','warning',retry);
  if(http>=400){
   const reason=http===401?'服务商未通过 Key 验证':http===403?'服务商拒绝访问，需核对权限':http===429?(/quota|balance|额度|余额|配额/i.test(raw)?'服务商提示额度或余额不足':'服务商限制了请求，需核对限额'):http===404?'服务商未找到接口或模型':http===413?'服务商拒绝请求，参考图或内容过大':http>=500?'服务商接口异常，结果尚未确认':'服务商未接受请求参数';
   return result(polling?'查询暂时失败':t.status==='failed'?'服务商已拒绝':'结果待确认',reason+'（'+http+'）','出错环节：'+(polling?'查询服务商任务结果':'服务商接口响应')+'。',polling?'修正连接或配置后，可继续查询原任务。':http>=500?'请核对服务商记录，画布不会自动重发。':'请核对接口配置和服务商返回信息。',t.status==='failed'?'error':'warning',polling&&retry);
  }
  if(code==='UPSTREAM_TIMEOUT'||code==='REQUEST_TIMEOUT'||/ETIMEDOUT|timed?\s*out|超时|等待已达到设定时长/i.test(raw))return result(polling?'已暂停查询':'等待超时',polling?'查询请求超时，生成状态尚未确认':'等待服务商超时，未收到完整结果','出错环节：'+(stage==='local_poll'?'查询本机记录':polling?'查询服务商结果':'连接或等待服务商')+'。',polling?'可继续查询原任务，不会重新生成。':'请核对服务商记录；超时不代表服务商未生成。','warning',polling&&retry);
  if(/ECONNRESET|EPIPE|socket hang up|连接中断|连接被重置/.test(code+' '+raw))return result(polling?'已暂停查询':'连接中断',polling?'查询连接中断，生成状态尚未确认':'未收到完整结果，连接已断开','出错环节：'+(stage==='local_poll'?'查询本机记录':polling?'查询服务商结果':'等待服务商响应')+'。仅凭本机记录无法确定是服务商还是网络链路断开。',polling?'可继续查询原任务。':'请核对服务商记录；本机没有收到可取回的图片。','warning',polling&&retry);
  if(/ENOTFOUND|EAI_AGAIN|getaddrinfo/.test(code+' '+raw))return result('连接失败','服务商域名解析失败','出错环节：连接服务商。未能解析接口地址。','请检查 API 地址和网络。','error',polling&&retry);
  if(/ECONNREFUSED|无法连接服务商|Failed to fetch|fetch failed|NetworkError/.test(code+' '+raw))return result(polling?'已暂停查询':'连接失败',stage==='local_poll'?'无法连接本机任务服务':'接口连接失败，未收到结果','出错环节：'+(stage==='local_poll'?'本机任务服务':'网络连接')+'。','检查连接后，先查询已有任务记录。','warning',retry);
  if(code==='RESPONSE_TOO_LARGE'||/响应超过/.test(raw))return result('结果待确认','服务商响应过大，接收已停止','出错环节：接收服务商响应。服务商可能已完成生成。','请核对服务商记录。','warning',false);
  if(code==='UNRECOGNIZED_RESPONSE'||/未识别|无法识别/.test(raw))return result('结果待确认','服务商返回内容无法识别','出错环节：读取服务商响应。未找到可识别的图片或任务状态。','请核对接口格式和服务商记录。','warning',false);
  if(t.status==='failed')return result('生成未成功','服务商或本机明确拒绝了本次请求','请查看下方请求记录中的具体原因。','修正原因后再发起新任务。','error',false);
  return result('结果待确认','未收到完整结果，原因尚未确认','现有记录不足以确认生成是否成功。','请查看请求记录或服务商日志。','warning',retry);
 }
 const api={describe};if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.CanvasTaskStatus=api;
})(globalThis);
