const e=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function createAssistant({refresh}){
 let messages=[],busy=false,draft='',currentModel=null,questionModel='';
 async function api(path,body){const r=await fetch('/api/assistant/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw Error(d.error||'助手请求失败');return d;}
 const button=(label,kind,token,primary=true)=>'<button type="button" class="btn '+(primary?'primary':'secondary')+'" data-assistant-'+kind+'="'+e(token)+'" '+(busy?'disabled':'')+'>'+e(label)+'</button>';
 function response(d){
  const refs=d.refs?.length?'<div class="assistant-refs">'+d.refs.map(r=>'<a href="'+e(r.path)+'" data-nav class="text-link">'+e(r.label)+' ›</a>').join('')+'</div>':'';
  let actions='';
  if(!d.resolved&&d.preview)actions='<div class="assistant-preview"><small>仅预览 · 尚未写入</small><div>'+button('确认保存','confirm',d.preview.token)+' '+button('取消','cancel',d.preview.token,false)+'</div></div>';
  else if(!d.resolved&&d.action)actions='<div class="assistant-action">'+button(d.action.label,'action',d.action.token)+' '+button('取消','cancel',d.action.token,false)+'</div>';
  else if(!d.resolved&&d.choices)actions='<div class="assistant-action choices">'+d.choices.map(c=>button(c.label,'action',c.token,false)).join('')+'</div>';
  else if(d.resolved)actions='<small class="muted-text">'+e(d.resolved)+'</small>';
  return '<div class="assistant-answer">'+e(d.text)+(d.details?.length?'<div class="assistant-facts">'+d.details.map(([label,value])=>'<div><b>'+e(label)+'</b><span>'+e(value)+'</span></div>').join('')+'</div>':'')+refs+actions+'</div>';
 }
 const shortcuts=[['progress','招聘进度'],['todos','待办事项'],['jobs','岗位列表'],['candidates','候选人'],['interviews','面试安排'],['outline','生成面试提纲'],['summary','总结面试反馈'],['compare','候选人对比'],['status','推进招聘状态']];
 function quickbar(){return '<div class="assistant-quick" aria-label="快捷功能">'+shortcuts.map(([tool,label])=>button(label,'quick',tool,false)).join('')+'</div>';}
 async function send(path,body,text){if(busy)return;messages.push({role:'user',text});busy=true;update();try{messages.push(await api(path,body));}catch(err){messages.push({text:'这次没有完成：'+err.message});}finally{busy=false;update();}}
 function render(model){
  const suggestion='点击快捷功能开始，也可以直接输入问题。';
  return '<section class="panel assistant-chat"><div class="panel-head"><h2>招聘助手</h2><span class="muted-text">本地数据 · 人工确认写入</span></div>'+quickbar()+'<div class="assistant-thread" role="log" aria-live="polite">'+(messages.length?messages.map(m=>m.role==='user'?'<div class="assistant-user">'+e(m.text)+'</div>':response(m)).join(''):'<div class="assistant-welcome"><h3>今天想了解什么？</h3><p>'+suggestion+'</p></div>')+(busy?'<div class="assistant-answer muted-text">正在处理，请稍候…</div>':'')+'</div><form id="assistant-form" class="assistant-compose"><label for="assistant-message" class="sr-only">招聘问题</label><textarea id="assistant-message" rows="3" maxlength="1500" placeholder="直接输入你的招聘问题…" '+(busy?'disabled':'')+'>'+e(draft)+'</textarea><div class="assistant-send"><small class="muted-text">'+(model?.configured?'<label title="仅当本地无法理解时，把本次问题发送到 '+e(model.baseURL+' · '+model.model)+'；简历与业务材料另行授权。"><input id="assistant-question-mode" type="checkbox" '+(questionModel?'checked':'')+' '+(busy?'disabled':'')+'> 本次会话自动使用 AI 理解问题（仅问题文字）</label>':e('尚未配置模型；本地招聘查询仍可使用。'))+'</small><button class="btn primary" '+(busy?'disabled':'')+' type="submit">发送</button></div></form></section>';
 }
 function update(){const host=document.querySelector('#assistant-host');if(!host)return;host.innerHTML=render(currentModel);const thread=host.querySelector('.assistant-thread');if(thread)thread.scrollTop=thread.scrollHeight;}
 function mount(model){const host=document.querySelector('#assistant-host');if(host?.childElementCount&&JSON.stringify(currentModel)===JSON.stringify(model))return;if(currentModel?.baseURL!==model?.baseURL||currentModel?.model!==model?.model)questionModel='';currentModel=model;update();}
 document.addEventListener('input',ev=>{if(ev.target.id==='assistant-message')draft=ev.target.value;if(ev.target.id==='assistant-question-mode')questionModel=ev.target.checked&&currentModel?.configured?currentModel.baseURL+' · '+currentModel.model:'';});
 document.addEventListener('submit',async ev=>{
  if(ev.target.id!=='assistant-form')return;ev.preventDefault();if(busy||!draft.trim())return;const text=draft.trim();draft='';await send('chat',{message:text,question_model:questionModel},text);
 });
 document.addEventListener('click',async ev=>{
  const shortcut=ev.target.closest('[data-assistant-quick]');if(shortcut){const tool=shortcut.dataset.assistantQuick;const label=shortcuts.find(([key])=>key===tool)?.[1];if(label)await send('quick',{tool},label);return;}
  const b=ev.target.closest('[data-assistant-confirm],[data-assistant-cancel],[data-assistant-action]');if(!b||busy)return;
  const kind=b.dataset.assistantAction?'action':b.dataset.assistantConfirm?'confirm':'cancel',token=b.dataset.assistantAction||b.dataset.assistantConfirm||b.dataset.assistantCancel;
  const m=messages.find(m=>m.preview?.token===token||m.action?.token===token||m.choices?.some(c=>c.token===token));
  busy=true;update();try{const d=await api(kind,{token,...(kind==='cancel'?{}:{confirm:true})});if(m)m.resolved=kind==='confirm'?'已确认保存':kind==='cancel'?'已取消':'已确认';messages.push(d);if(kind==='confirm')await refresh();}catch(err){if(m)m.resolved='操作未完成';messages.push({text:'这次没有完成：'+err.message});}finally{busy=false;update();}
 });
 return {mount};
}

