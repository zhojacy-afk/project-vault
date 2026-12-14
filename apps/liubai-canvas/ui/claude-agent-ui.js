'use strict';
(() => {
 const $=id=>document.getElementById(id),PREFIX='/__claude/sessions',CONFIG_KEY='liubai-claude-agent-config',ACTIVE_KEY='liubai-claude-agent-session';
 let mounted=false;
 const node=(tag,className,text)=>{const el=document.createElement(tag);if(className)el.className=className;if(text!==undefined)el.textContent=text;return el;};
 const button=(text,action,className='button')=>{const el=node('button',className,text);el.type='button';el.onclick=action;return el;};
 const errorText=error=>String(error?.message||error||'操作未完成。');
 const isRunning=session=>session?.status==='running';
 const sessionNotice=session=>session?.notice||({error:'任务未完成，请查看对话记录。',interrupted:'任务已停止。',completed:'任务已完成。'}[session?.status])||'可继续发送任务';
 const escapeKey=event=>{event.stopPropagation();};
 function mount(bridge){
  if(mounted)return;mounted=true;
  let config={base:'',key:'',model:'claude-sonnet-4-6',protocol:'native',apiVersion:'2023-06-01'};
  let sessions=[],current=null,attachments=[],busy=false,loading=false,pollTimer=null,streamController=null,settingsBusy=false,activePreview=null,loadSequence=0;
  let streamText='',streamBubble=null,runError='',draftTimers=new Map();
  const drafts=new Map();
  const main=node('dialog','claude-agent');main.id='claudeAgentDialog';main.setAttribute('aria-labelledby','claudeAgentHeading');
  main.innerHTML=`<header class="ca-header"><div class="ca-identity"><span class="ca-mark" aria-hidden="true">C</span><div><h2 id="claudeAgentHeading">Claude</h2><span>把想法，做成作品。</span></div></div><div class="ca-header-actions"><span id="claudeAgentModelBadge" class="ca-model-badge"></span><button id="claudeAgentNewMobile" type="button" class="button ca-new-mobile">新对话</button><button id="claudeAgentSettings" type="button" class="button">模型设置</button><button id="claudeAgentClose" type="button" class="icon-button" aria-label="收起 Claude 窗口" title="收起">×</button></div></header>
  <div class="ca-layout"><aside class="ca-sidebar" aria-label="Claude 会话"><button id="claudeAgentNew" type="button" class="button ca-new">＋ 新建对话</button><div class="ca-sidebar-label">最近对话</div><nav id="claudeAgentSessions" class="ca-sessions"></nav><p class="ca-local-note">对话与作品保存在这台电脑。</p></aside>
  <section class="ca-conversation" aria-label="Claude 工作对话"><div class="ca-conversation-heading"><strong id="claudeAgentSessionTitle">开始一个新想法</strong><button id="claudeAgentToggleArtifacts" type="button" class="button" aria-expanded="false">作品 <span id="claudeAgentArtifactCount">0</span></button></div><div id="claudeAgentMessages" class="ca-messages" tabindex="0" aria-label="对话内容"></div><div id="claudeAgentStatus" class="ca-status" role="status" aria-live="polite">准备就绪</div><form id="claudeAgentComposer" class="ca-composer"><div id="claudeAgentAttachments" class="ca-attachments" hidden></div><label class="sr-only" for="claudeAgentPrompt">给 Claude 的任务</label><textarea id="claudeAgentPrompt" rows="3" maxlength="100000" placeholder="让 Claude 做一个网页、一段动画，或继续完善你的作品…"></textarea><div class="ca-composer-actions"><div class="ca-attach-actions"><button id="claudeAgentAttachCanvas" type="button" class="text-button">引用画布图片</button><button id="claudeAgentUpload" type="button" class="text-button">上传图片</button><input id="claudeAgentFile" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden></div><span class="ca-shortcut">Ctrl + Enter</span><button id="claudeAgentStop" type="button" class="button" hidden>停止</button><button id="claudeAgentSend" type="submit" class="primary-button">发送任务 ↑</button></div></form></section>
  <aside id="claudeAgentArtifactsPane" class="ca-artifacts-pane" aria-label="本次作品" hidden><div class="ca-artifact-heading"><strong>作品与文件</strong><button id="claudeAgentHideArtifacts" type="button" class="icon-button small" aria-label="收起作品区">×</button></div><div id="claudeAgentArtifacts" class="ca-artifact-list"></div><div class="ca-preview-heading"><span id="claudeAgentPreviewTitle">选择网页查看预览</span><button id="claudeAgentPreviewReload" type="button" class="text-button" hidden>重播</button></div><iframe id="claudeAgentPreview" title="Claude 作品预览" sandbox="allow-scripts" referrerpolicy="no-referrer" hidden></iframe><p id="claudeAgentPreviewEmpty" class="ca-artifact-empty">网页和动画会在这里预览。<br>其他文件可直接下载。</p></aside></div>`;
  document.body.append(main);
  const settings=node('dialog','ca-settings');settings.id='claudeAgentSettingsDialog';settings.setAttribute('aria-labelledby','claudeAgentSettingsTitle');
  settings.innerHTML=`<form id="claudeAgentSettingsForm"><div class="panel-heading"><span class="eyebrow">CLAUDE CONNECTION</span><button id="claudeAgentSettingsClose" type="button" class="icon-button" aria-label="关闭 Claude 设置">×</button></div><h2 id="claudeAgentSettingsTitle">连接 Claude。</h2><p class="dialog-intro">填写服务商提供的地址、Key 和模型，即可在留白里完成创作任务。</p><label for="claudeAgentBase">API 地址</label><input id="claudeAgentBase" type="url" required autocomplete="off" spellcheck="false"><label for="claudeAgentKey">API Key <span id="claudeAgentKeyHint"></span></label><div class="key-field"><input id="claudeAgentKey" type="password" required autocomplete="off" spellcheck="false"><button id="claudeAgentShowKey" type="button" aria-label="显示密钥">显示</button></div><label for="claudeAgentModel">模型 ID</label><input id="claudeAgentModel" required list="claudeAgentModels" maxlength="200" autocomplete="off" spellcheck="false"><datalist id="claudeAgentModels"></datalist><label for="claudeAgentProtocol">接口类型</label><select id="claudeAgentProtocol"><option value="native">Claude 原生 · Messages</option><option value="openai">OpenAI 兼容 · Chat Completions</option></select><p class="field-help">使用中转站时，按服务商说明选择接口类型。</p><div id="claudeAgentSettingsStatus" class="settings-status" role="status" hidden></div><div class="dialog-actions"><button id="claudeAgentTest" type="button" class="button">测试连接 / 读取模型</button><button id="claudeAgentSave" type="submit" class="primary-button">保存设置</button></div></form>`;
  document.body.append(settings);
  const picker=node('dialog','ca-image-picker');picker.id='claudeAgentImagePicker';picker.setAttribute('aria-labelledby','claudeAgentImagePickerTitle');
  picker.innerHTML=`<div class="panel-heading"><h2 id="claudeAgentImagePickerTitle">选择画布图片</h2><button id="claudeAgentPickerClose" type="button" class="icon-button" aria-label="关闭图片选择">×</button></div><p class="dialog-intro">只会发送你明确选中的图片。每次最多 10 张，单张不超过 5 MB。</p><div id="claudeAgentImageChoices" class="ca-image-choices"></div><div class="dialog-actions"><span id="claudeAgentPickerCount" role="status"></span><button id="claudeAgentPickerDone" type="button" class="primary-button">完成选择</button></div>`;
  document.body.append(picker);
  for(const el of [main,settings,picker]){el.addEventListener('keydown',escapeKey);el.addEventListener('keyup',escapeKey);el.addEventListener('paste',event=>event.stopPropagation());el.addEventListener('drop',event=>{event.preventDefault();event.stopPropagation();});}
  function say(text,error=false){$('claudeAgentStatus').textContent=text;$('claudeAgentStatus').classList.toggle('error',error);}
  function safeError(error){let result=errorText(error);if(config.key)result=result.split(config.key).join('[Key 已隐藏]');return result.slice(0,900);}
  async function local(path,options={}){
   const response=await fetch(path,{cache:'no-store',credentials:'omit',...options,headers:{'Content-Type':'application/json',...options.headers}});
   let value;try{value=await response.json();}catch{throw new Error('本地 Claude 服务未返回有效数据，请重新打开留白。');}
   if(!response.ok)throw new Error(value?.error?.message||value?.message||'本地服务请求失败（'+response.status+'）。');return value;
  }
  function sessionPath(id=current?.id){if(typeof id!=='string'||!id)throw new Error('请先新建对话。');return PREFIX+'/'+encodeURIComponent(id);}
  function draftKey(id){return 'liubai-claude-agent-draft-'+(id||'new');}
  function rememberDraft(){const id=current?.id||'new',text=$('claudeAgentPrompt').value;drafts.set(id,text);clearTimeout(draftTimers.get(id));draftTimers.set(id,setTimeout(()=>{try{localStorage.setItem(draftKey(id),text);}catch{say('输入仍保留在窗口中；本机草稿保存暂不可用。',true);}draftTimers.delete(id);},250));}
  function getDraft(id){if(drafts.has(id||'new'))return drafts.get(id||'new');try{return localStorage.getItem(draftKey(id))||'';}catch{return '';}}
  function setDraft(text){$('claudeAgentPrompt').value=text;rememberDraft();}
  function clearDraft(id){drafts.set(id||'new','');clearTimeout(draftTimers.get(id||'new'));draftTimers.delete(id||'new');try{localStorage.removeItem(draftKey(id));}catch{}}
  function syncControls(){
   const locked=busy||loading||isRunning(current);
   for(const id of ['claudeAgentSend','claudeAgentNew','claudeAgentNewMobile','claudeAgentSettings','claudeAgentAttachCanvas','claudeAgentUpload'])$(id).disabled=locked;
   $('claudeAgentPrompt').disabled=locked;
   $('claudeAgentSend').hidden=busy||isRunning(current);$('claudeAgentStop').hidden=!(busy||isRunning(current));
   for(const el of $('claudeAgentSessions').querySelectorAll('button'))el.disabled=locked;
   for(const el of $('claudeAgentAttachments').querySelectorAll('button'))el.disabled=locked;
   $('claudeAgentModelBadge').textContent=config.model;$('claudeAgentModelBadge').title=config.model;
   $('claudeAgentSessionTitle').textContent=current?.title||'开始一个新想法';
   $('claudeAgentComposer').setAttribute('aria-busy',String(locked));
  }
  function sessionLabel(status){return {running:'进行中',error:'需要处理',interrupted:'已停止'}[status]||'';}
  function renderSessions(){
   const list=$('claudeAgentSessions');list.replaceChildren();
   if(!sessions.length){list.append(node('p','ca-sidebar-empty','还没有对话'));return;}
   for(const item of sessions){const b=button('',()=>openSession(item.id),'ca-session');b.dataset.sessionId=item.id;b.setAttribute('aria-current',String(current?.id===item.id));b.append(node('strong','',item.title||'新对话'));const label=sessionLabel(item.status);if(label)b.append(node('small','',label));list.append(b);}
   syncControls();
  }
  async function refreshList(){const result=await local(PREFIX);sessions=Array.isArray(result.sessions)?result.sessions:[];renderSessions();}
  function createMessage(role,text){const article=node('article','ca-message ca-message-'+role);const label=node('div','ca-message-label',role==='user'?'你':'Claude');const body=node('div','ca-message-text',text);article.append(label,body);$('claudeAgentMessages').append(article);return {article,body};}
  function addReplyActions(article,text){const actions=node('div','ca-reply-actions');actions.append(button('复制',async()=>{try{await navigator.clipboard.writeText(text);bridge.toast('已复制回复');}catch{say('复制失败，请选中文字后复制。',true);}},'text-button'));article.append(actions);}
  function toolSummary(block){
   const name=({write_file:'写入文件',read_file:'读取文件',list_files:'列出文件',fetch_url:'读取网页'})[block.name]||'执行工具';let suffix='';const input=block.input;
   if(input&&typeof input==='object')suffix=String(input.path||input.url||input.query||'').slice(0,180);
   return name+(suffix?' · '+suffix:'');
  }
  function appendTool(text,status=''){const row=node('div','ca-tool-event');row.append(node('span','ca-tool-dot',status==='error'?'!':'·'),node('span','',text));$('claudeAgentMessages').append(row);return row;}
  function emptyMessages(){const empty=node('div','ca-empty');empty.append(node('span','eyebrow','A SPACE TO MAKE THINGS'),node('h3','','从一个想法开始。'),node('p','','告诉 Claude 你要做什么，它会在这里编写文件、整理内容，并把作品交给你。'));
   const suggestions=node('div','ca-suggestions');for(const text of ['做一个产品介绍网页','做一段 10 秒文字动画','根据参考图整理创意方案'])suggestions.append(button(text,()=>{$('claudeAgentPrompt').value=text;rememberDraft();$('claudeAgentPrompt').focus();},'ca-suggestion'));empty.append(suggestions);$('claudeAgentMessages').append(empty);
  }
  function renderMessages(){
   const list=$('claudeAgentMessages');list.replaceChildren();let shown=false;
   for(const message of current?.messages||[]){const role=message.role==='assistant'?'assistant':'user';const content=typeof message.content==='string'?[{type:'text',text:message.content}]:Array.isArray(message.content)?message.content:[];let texts=[];let imageCount=0;
    for(const block of content){if(block?.type==='text'&&typeof block.text==='string')texts.push(block.text);else if(block?.type==='image'||block?.type==='image_url')imageCount++;}
    if(texts.length||imageCount){const text=texts.join('\n'),{article}=createMessage(role,text);if(imageCount)article.append(node('div','ca-message-images','附图 '+imageCount+' 张'));if(role==='assistant'&&text)addReplyActions(article,text);shown=true;}
    for(const block of content){if(block?.type==='tool_use'){appendTool(toolSummary(block),'done');shown=true;}else if(block?.type==='tool_result'&&block.is_error){appendTool('工具执行未完成，请查看后续说明。','error');shown=true;}}
   }
   if(!shown)emptyMessages();list.scrollTop=list.scrollHeight;
  }
  function safeArtifactURL(value){try{const url=new URL(value,location.origin);if(url.origin!==location.origin||!url.pathname.startsWith('/__claude/'))return null;return url.href;}catch{return null;}}
  function showArtifacts(show){$('claudeAgentArtifactsPane').hidden=!show;$('claudeAgentToggleArtifacts').setAttribute('aria-expanded',String(show));main.classList.toggle('ca-with-artifacts',show);}
  function preview(file){const url=safeArtifactURL(file.url);if(!url){say('作品预览地址无效。',true);return;}activePreview=file;$('claudeAgentPreview').src=url;$('claudeAgentPreview').hidden=false;$('claudeAgentPreviewEmpty').hidden=true;$('claudeAgentPreviewReload').hidden=false;$('claudeAgentPreviewTitle').textContent=file.path||'网页预览';showArtifacts(true);}
  function renderArtifacts(){
   const files=current?.artifacts||[];$('claudeAgentArtifactCount').textContent=String(files.length);const list=$('claudeAgentArtifacts');list.replaceChildren();
   for(const file of files){const url=safeArtifactURL(file.url);if(!url)continue;const row=node('div','ca-artifact');const title=node('strong','',file.path||'作品文件');row.append(title);const actions=node('div','ca-artifact-actions');if(/\.html?$/i.test(file.path||'')||String(file.mime).includes('text/html'))actions.append(button('预览',()=>preview(file),'text-button'));const download=node('a','text-button','下载');download.href=url;download.download=String(file.path||'作品').split('/').at(-1);actions.append(download);row.append(actions);list.append(row);}
   if(!files.length)list.append(node('p','ca-artifact-empty','完成的文件会出现在这里。'));
   if(activePreview){const updated=files.find(file=>file.path===activePreview.path);if(!updated){activePreview=null;$('claudeAgentPreview').removeAttribute('src');$('claudeAgentPreview').hidden=true;$('claudeAgentPreviewEmpty').hidden=false;$('claudeAgentPreviewReload').hidden=true;}else activePreview=updated;}
  }
  function schedulePoll(){clearTimeout(pollTimer);if(isRunning(current)&&!busy)pollTimer=setTimeout(async()=>{try{const id=current.id;const result=await local(sessionPath(id));if(current?.id!==id)return;current=result.session;renderMessages();renderArtifacts();syncControls();if(isRunning(current))say('Claude 正在执行任务…');else{say(sessionNotice(current),current.status==='error');await refreshList();}schedulePoll();}catch(error){say(safeError(error)+' 可收起窗口后重新打开以刷新状态。',true);pollTimer=null;}},1800);}
  async function openSession(id){
   if(busy||loading||isRunning(current))return;if(current||$('claudeAgentPrompt').value)rememberDraft();loading=true;syncControls();const sequence=++loadSequence;clearTimeout(pollTimer);
   try{const result=await local(sessionPath(id));if(sequence!==loadSequence)return;current=result.session;attachments=[];activePreview=null;$('claudeAgentPreview').removeAttribute('src');$('claudeAgentPreview').hidden=true;$('claudeAgentPreviewEmpty').hidden=false;$('claudeAgentPreviewReload').hidden=true;$('claudeAgentPrompt').value=getDraft(id);try{localStorage.setItem(ACTIVE_KEY,id);}catch{}renderMessages();renderAttachments();renderArtifacts();renderSessions();say(isRunning(current)?'Claude 正在执行任务…':sessionNotice(current),current.status==='error');schedulePoll();}
   catch(error){say(safeError(error),true);}finally{loading=false;syncControls();}
  }
  async function newSession(){if(busy||loading||isRunning(current))return;loading=true;syncControls();rememberDraft();try{const result=await local(PREFIX,{method:'POST',body:JSON.stringify({})});current=result.session;attachments=[];setDraft('');activePreview=null;$('claudeAgentPreview').removeAttribute('src');$('claudeAgentPreview').hidden=true;$('claudeAgentPreviewEmpty').hidden=false;$('claudeAgentPreviewReload').hidden=true;showArtifacts(false);renderMessages();renderAttachments();renderArtifacts();await refreshList();try{localStorage.setItem(ACTIVE_KEY,current.id);}catch{}say('新对话已准备好');}catch(error){say(safeError(error),true);}finally{loading=false;syncControls();$('claudeAgentPrompt').focus();}}
  function renderAttachments(){const list=$('claudeAgentAttachments');list.replaceChildren();list.hidden=!attachments.length;for(const [index,item]of attachments.entries()){const card=node('div','ca-attachment');const image=node('img');image.src=item.src;image.alt=item.title||'参考图片';const name=node('span','',item.title||'图片 '+(index+1));const remove=button('×',()=>{attachments.splice(index,1);renderAttachments();},'ca-attachment-remove');remove.setAttribute('aria-label','移除 '+(item.title||'参考图片'));remove.disabled=busy||isRunning(current);card.append(image,name,remove);list.append(card);}}
  function canAddImage(item){if(attachments.length>=10)throw new Error('每次最多添加 10 张图片。');if(!/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(item.src||''))throw new Error('请选择 PNG、JPEG、WebP 或 GIF 图片。');if((item.src.split(',')[1].length*3/4)>5*1024*1024+2)throw new Error('单张图片超过 5 MB，请缩小后再添加。');}
  function openImagePicker(){if(busy||isRunning(current))return;const list=$('claudeAgentImageChoices');list.replaceChildren();const images=bridge.getImages()||[];if(!images.length)list.append(node('p','ca-artifact-empty','画布上还没有图片，可先上传图片。'));for(const item of images){const label=node('label','ca-image-choice');const checkbox=node('input');checkbox.type='checkbox';checkbox.checked=attachments.some(a=>a.id===item.id);const img=node('img');img.src=item.src;img.alt=item.title||'画布图片';label.append(checkbox,img,node('span','',item.title||'未命名图片'));checkbox.onchange=()=>{try{if(checkbox.checked){canAddImage(item);attachments.push({id:item.id,src:item.src,title:item.title});}else attachments=attachments.filter(a=>a.id!==item.id);renderAttachments();$('claudeAgentPickerCount').textContent='已选择 '+attachments.length+' / 10 张';}catch(error){checkbox.checked=false;bridge.toast(safeError(error));}};list.append(label);}$('claudeAgentPickerCount').textContent='已选择 '+attachments.length+' / 10 张';picker.showModal();}
  async function upload(files){for(const file of files){try{if(file.size>5*1024*1024)throw new Error(file.name+' 超过 5 MB。');const src=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('图片读取失败。'));reader.readAsDataURL(file);});const item={src,title:file.name};canAddImage(item);attachments.push(item);}catch(error){say(safeError(error),true);break;}}renderAttachments();}
  function setSettingsStatus(text,error=false){$('claudeAgentSettingsStatus').hidden=false;$('claudeAgentSettingsStatus').textContent=text;$('claudeAgentSettingsStatus').classList.toggle('error',error);}
  function readSettings(){return window.ClaudeAPI.validateConfig({base:$('claudeAgentBase').value,key:$('claudeAgentKey').value,model:$('claudeAgentModel').value,protocol:$('claudeAgentProtocol').value,apiVersion:'2023-06-01'});}
  function lockSettings(lock){settingsBusy=lock;for(const el of settings.querySelectorAll('input,select,button'))el.disabled=lock;settings.setAttribute('aria-busy',String(lock));}
  function openSettings(){if(busy||isRunning(current)||settingsBusy)return;$('claudeAgentBase').value=config.base;$('claudeAgentKey').value=config.key;$('claudeAgentModel').value=config.model;$('claudeAgentProtocol').value=config.protocol;$('claudeAgentKey').type='password';$('claudeAgentShowKey').textContent='显示';$('claudeAgentShowKey').setAttribute('aria-label','显示密钥');$('claudeAgentSettingsStatus').hidden=true;$('claudeAgentKeyHint').textContent=window.liubaiCredentials?'在本机加密保存':'仅在本次打开中使用';if(!settings.open)settings.showModal();}
  async function saveSettings(event){event.preventDefault();if(settingsBusy)return;try{const next=readSettings();lockSettings(true);if(window.liubaiCredentials)await window.liubaiCredentials.save('claude',{base:next.base,key:next.key,model:next.model});const {key,...safe}=next;localStorage.setItem(CONFIG_KEY,JSON.stringify(safe));config=next;syncControls();settings.close();say('Claude 已配置，可以发送任务。');$('claudeAgentPrompt').focus();}catch(error){let reason=errorText(error);const key=$('claudeAgentKey').value.trim();if(key)reason=reason.split(key).join('[Key 已隐藏]');setSettingsStatus('保存未完成：'+reason,true);}finally{lockSettings(false);}}
  async function testSettings(){if(settingsBusy)return;let next;try{next=readSettings();lockSettings(true);setSettingsStatus('正在读取模型列表…');const result=await window.ClaudeAPI.testConnection(next,{relay:true});const list=$('claudeAgentModels');list.replaceChildren();for(const id of result.models){const option=node('option');option.value=id;list.append(option);}setSettingsStatus('连接成功，读取到 '+result.models.length+' 个模型。任务执行权限以实际调用为准。');}catch(error){setSettingsStatus(safeError(error),true);}finally{lockSettings(false);}}
  async function run(event){
   event?.preventDefault();if(busy||loading||isRunning(current))return;
   const prompt=$('claudeAgentPrompt').value.trim();if(!prompt){$('claudeAgentPrompt').focus();return say('先描述你希望 Claude 完成的任务。');}
   try{window.ClaudeAPI.validateConfig(config);}catch{openSettings();return;}
   busy=true;syncControls();clearTimeout(pollTimer);runError='';streamText='';streamBubble=null;let submitted=false,runId=null,completed=false;
   rememberDraft();const chosenImages=attachments.map(({src,title})=>({src,title}));
   try{
    if(!current){const result=await local(PREFIX,{method:'POST',body:JSON.stringify({title:prompt.slice(0,40)})});current=result.session;setDraft(prompt);clearDraft('new');await refreshList();try{localStorage.setItem(ACTIVE_KEY,current.id);}catch{}}
    runId=current.id;renderMessages();$('claudeAgentMessages').querySelector('.ca-empty')?.remove();const user=createMessage('user',prompt);if(chosenImages.length)user.article.append(node('div','ca-message-images','附图 '+chosenImages.length+' 张'));
    say('正在连接 Claude…');streamController=new AbortController();
    const response=await fetch(sessionPath(runId)+'/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt,config:{...config},images:chosenImages}),signal:streamController.signal,credentials:'omit',cache:'no-store'});
    if(!response.ok){let data;try{data=await response.json();}catch{}throw new Error(data?.error?.message||'任务未提交（HTTP '+response.status+'）。');}
    submitted=true;if(!response.body)throw new Error('没有收到任务响应流。');
    const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
    const handle=event=>{if(!event||typeof event!=='object')return;
     if(event.type==='text'&&typeof event.text==='string'){streamText+=(streamText?'\n\n':'')+event.text;if(!streamBubble)streamBubble=createMessage('assistant','');streamBubble.body.textContent=streamText;}
     else if(event.type==='tool'){appendTool(toolSummary(event)+(event.message?' · '+String(event.message).slice(0,220):''),event.status);say(event.status==='error'?'正在处理工具反馈…':'Claude 正在'+toolSummary(event)+'…');}
     else if(event.type==='status')say(String(event.message||'Claude 正在执行任务…'));
     else if(event.type==='artifact'){const file=event.artifact||event;if(!current.artifacts)current.artifacts=[];const index=current.artifacts.findIndex(a=>a.path===file.path);if(index<0)current.artifacts.push(file);else current.artifacts[index]=file;renderArtifacts();}
     else if(event.type==='error'){runError=String(event.message||'任务未完成。');say(runError,true);}
     else if(event.type==='done')completed=true;
     const list=$('claudeAgentMessages');list.scrollTop=list.scrollHeight;
    };
    while(true){const part=await reader.read();buffer+=decoder.decode(part.value||new Uint8Array(),{stream:!part.done});let index;while((index=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,index).trim();buffer=buffer.slice(index+1);if(line)handle(JSON.parse(line));}if(buffer.length>4*1024*1024)throw new Error('任务响应片段过大，请刷新会话查看保存结果。');if(part.done)break;}
    if(buffer.trim())handle(JSON.parse(buffer));if(runError)throw new Error(runError);if(!completed)throw new Error('任务连接中断；结果可能仍在处理中。');
    clearDraft(runId);$('claudeAgentPrompt').value='';attachments=[];renderAttachments();say('任务已完成。');
   }catch(error){say(safeError(error)+(submitted?' 已保留输入，未自动重发。':''),true);}
   finally{
    streamController=null;busy=false;
    if(runId){try{const result=await local(sessionPath(runId));if(current?.id===runId){current=result.session;renderMessages();renderArtifacts();if(isRunning(current))say('连接已结束，任务仍在执行；正在同步结果…');if(completed&&!runError&&current.artifacts?.length){showArtifacts(true);const html=current.artifacts.find(a=>/\.html?$/i.test(a.path||''));if(html)preview(html);}schedulePoll();}}catch(error){say('读取保存结果失败：'+safeError(error)+'。请重新打开窗口查看。',true);}}
    try{await refreshList();}catch{}syncControls();$('claudeAgentPrompt').focus();
   }
  }
  async function stop(){if(!current||(!busy&&!isRunning(current)))return;$('claudeAgentStop').disabled=true;try{await local(sessionPath()+'/stop',{method:'POST',body:'{}'});say('已请求停止，正在保存已有结果…');if(!busy){const result=await local(sessionPath());current=result.session;renderMessages();renderArtifacts();schedulePoll();syncControls();}}catch(error){say('停止请求未确认：'+safeError(error)+'。请重新查看会话状态。',true);}finally{$('claudeAgentStop').disabled=false;}}
  const ready=(async()=>{try{const saved=JSON.parse(localStorage.getItem(CONFIG_KEY)||'null');if(saved&&typeof saved==='object'){for(const field of ['base','model','protocol','apiVersion'])if(typeof saved[field]==='string')config[field]=saved[field];}if(window.liubaiCredentials){const stored=(await window.liubaiCredentials.load()).claude;if(stored&&stored.base===config.base&&stored.model===config.model)config.key=stored.key;}}catch(error){say('配置读取未完成：'+safeError(error),true);}syncControls();})();
  async function open(){if(!main.open)main.showModal();$('openClaude')?.setAttribute('aria-expanded','true');await ready;if(!current&&!busy&&!loading){try{await refreshList();let id;try{id=localStorage.getItem(ACTIVE_KEY);}catch{}const selected=sessions.find(s=>s.id===id)||sessions[0];if(selected)await openSession(selected.id);else{renderMessages();$('claudeAgentPrompt').value=getDraft('new');}}catch(error){say(safeError(error),true);}}else if(current&&!busy){try{const result=await local(sessionPath());current=result.session;renderMessages();renderArtifacts();schedulePoll();}catch(error){say(safeError(error),true);}}syncControls();if(!config.key&&!busy&&!isRunning(current))openSettings();else $('claudeAgentPrompt').focus();}
  $('openClaude').onclick=open;
  main.addEventListener('close',()=>{$('openClaude')?.setAttribute('aria-expanded','false');rememberDraft();});
  $('claudeAgentClose').onclick=()=>main.close();$('claudeAgentSettings').onclick=openSettings;$('claudeAgentNew').onclick=$('claudeAgentNewMobile').onclick=newSession;$('claudeAgentComposer').onsubmit=run;$('claudeAgentStop').onclick=stop;
  $('claudeAgentPrompt').oninput=rememberDraft;$('claudeAgentPrompt').addEventListener('keydown',event=>{if(event.isComposing)return;if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();void run();}});
  $('claudeAgentAttachCanvas').onclick=openImagePicker;$('claudeAgentUpload').onclick=()=>$('claudeAgentFile').click();$('claudeAgentFile').onchange=event=>{const files=[...event.target.files];event.target.value='';void upload(files);};
  $('claudeAgentPickerClose').onclick=$('claudeAgentPickerDone').onclick=()=>picker.close();
  $('claudeAgentToggleArtifacts').onclick=()=>showArtifacts($('claudeAgentArtifactsPane').hidden);$('claudeAgentHideArtifacts').onclick=()=>showArtifacts(false);$('claudeAgentPreviewReload').onclick=()=>{if(activePreview){$('claudeAgentPreview').src='about:blank';setTimeout(()=>preview(activePreview),30);}};
  $('claudeAgentSettingsClose').onclick=()=>{if(!settingsBusy)settings.close();};settings.addEventListener('cancel',event=>{if(settingsBusy)event.preventDefault();});
  $('claudeAgentSettingsForm').onsubmit=saveSettings;$('claudeAgentTest').onclick=testSettings;$('claudeAgentShowKey').onclick=()=>{const input=$('claudeAgentKey'),show=input.type==='password';input.type=show?'text':'password';$('claudeAgentShowKey').textContent=show?'隐藏':'显示';$('claudeAgentShowKey').setAttribute('aria-label',show?'隐藏密钥':'显示密钥');};
  window.addEventListener('beforeunload',()=>{for(const timer of draftTimers.values())clearTimeout(timer);try{localStorage.setItem(draftKey(current?.id),$('claudeAgentPrompt').value);}catch{}});
  renderMessages();renderAttachments();renderArtifacts();syncControls();
 }
 window.ClaudeAgentUI=Object.freeze({mount});
})();
