import {createBusiness} from './business.js';
import {createAssistant} from './phase5-ui.js';
import {createAssistantDock} from './assistant-dock.js';
import {openMembers} from './members.js';
import {accountMenu,loginView,interviewerView} from './workspaces.js';
const root=document.querySelector('#app');
const icons={home:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',jobs:'<rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V4h8v3M3 13h18M10 13v2h4v-2"/>',people:'<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M17 5a3 3 0 0 1 0 6m1 3a5 5 0 0 1 3 4v3"/>',pipeline:'<rect x="3" y="4" width="5" height="16" rx="1"/><rect x="10" y="4" width="5" height="11" rx="1"/><rect x="17" y="4" width="4" height="8" rx="1"/>',calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18M8 15h3m2 0h3"/>',spark:'<path d="m12 2 2.7 7.3L22 12l-7.3 2.7L12 22l-2.7-7.3L2 12l7.3-2.7L12 2Z"/>',arrow:'<path d="M5 12h14m-6-6 6 6-6 6"/>',back:'<path d="M19 12H5m6-6-6 6 6 6"/>',check:'<path d="m5 12 4 4L19 6"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',doc:'<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>',refresh:'<path d="M20 11a8 8 0 1 0-2 6M20 4v7h-7"/>',inbox:'<path d="M4 4h16l2 11v5H2v-5L4 4Z M2 15h6l2 3h4l2-3h6"/>',alert:'<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4h.01"/>',chevron:'<path d="m9 18 6-6-6-6"/>'};
const icon=(name,cls='')=>`<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||icons.doc}</svg>`;
const pages=[{path:'/',name:'工作台',icon:'home',desc:'掌握招聘进度与待办'},{path:'/jobs',name:'岗位管理',icon:'jobs',desc:'集中管理招聘岗位与筛选标准'},{path:'/candidates',name:'候选人管理',icon:'people',desc:'管理候选人档案与岗位匹配结果'},{path:'/pipeline',name:'招聘看板',icon:'pipeline',desc:'按招聘阶段查看候选人进展'},{path:'/interviews',name:'面试管理',icon:'calendar',desc:'集中查看面试日程、提纲与反馈'}];
const statuses=['待筛选','待沟通','已约面','一面','二面','三面','offer','待入职','不合适','暂缓'].slice(0,8);
let state={loading:true,overview:null,health:null,model:null,error:null};
let session;
const escapeHTML=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const link=(path,label,cls='text-link',ico='arrow')=>`<a class="${cls}" href="${path}" data-nav>${escapeHTML(label)} ${icon(ico)}</a>`;
const empty=(title,desc,ico='inbox',action='')=>`<div class="empty"><div class="empty-icon">${icon(ico)}</div><strong>${title}</strong><p>${desc}</p>${action}</div>`;
const phase=(n,text)=>`<div class="phase-note">${icon('clock')}<span><b>第 ${n} 阶段开放</b> · ${text}</span></div>`;
const panel=(title,content,extra='')=>`<section class="panel"><div class="panel-head"><h2>${title}</h2>${extra}</div>${content}</section>`;
const count=n=>state.loading?'—':state.overview?Number(n??0):'—';
function dashboard(){const o=state.overview||{};const stats=[['招聘中岗位',o.openJobs,'jobs','/jobs?status=open'],['候选人总数',o.candidates,'people','/candidates'],['待筛选',o.screening,'doc','/candidates?status=%E5%BE%85%E7%AD%9B%E9%80%89'],['已约面',o.interviewing,'calendar','/candidates?status=%E5%B7%B2%E7%BA%A6%E9%9D%A2']];
return `
<div class="stat-grid">${stats.map(([name,n,i,path])=>`<a href="${path}" data-nav class="stat"><div class="stat-top"><span>${name}</span><div class="stat-icon">${icon(i)}</div></div><div class="stat-bottom"><strong>${count(n)}</strong>${icon('arrow','muted')}</div></a>`).join('')}</div>
${panel('招聘流程',`<div class="flow-stats">${statuses.map((s,i)=>`<div class="flow-step"><div class="flow-circle ${i===7?'last':''}">${count(o.statuses?.[s])}</div><span>${s}</span></div>`).join('')}</div>`,link('/pipeline','查看看板'))}
<div class="dashboard-grid">${panel('近期面试',o.recentInterviews?.length?`<div class="activity-list">${o.recentInterviews.map(i=>`<a class="activity-row" data-nav href="/interviews?id=${i.id}"><div><b>${escapeHTML(i.candidate_name)} · ${escapeHTML(i.job_title)}</b><p>第 ${i.round} 轮 · ${escapeHTML(i.interviewer||'')}</p></div><time>${escapeHTML(new Date(i.scheduled_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}))}</time></a>`).join('')}</div>`:empty('暂无面试安排','安排面试后将在此显示。','calendar',link('/interviews','进入面试管理')),link('/interviews','全部面试'))}${panel('待办事项',`<div class="dashboard-todos">${[['待筛选',o.statuses?.['待筛选'],'/candidates?status=待筛选'],['待沟通',o.statuses?.['待沟通'],'/candidates?status=待沟通'],['已约面',o.statuses?.['已约面'],'/candidates?status=已约面'],['待补充 JD',o.pendingJd,'/jobs?jd=missing&status=open'],['待补反馈',o.pendingFeedback,'/interviews?pending=1'],['待发offer / 决策',o.pendingDecision,'/candidates?status=offer']].map(([s,n,path])=>`<a data-nav href="${path}"><span>${s}</span><b>${count(n)}</b>${icon('arrow')}</a>`).join('')}</div>`)}</div>
${panel('近期动态',o.recentActivity?.length?`<div class="activity-list">${o.recentActivity.map(a=>`<div class="activity-row"><div><a data-nav href="/candidates?id=${a.candidate_id}">${escapeHTML(a.candidate_name)}</a> · <a data-nav href="/jobs?id=${a.job_id}">${escapeHTML(a.job_title)}</a><p>${escapeHTML(a.from_status?a.from_status+' → '+a.to_status:a.to_status)} · ${escapeHTML(a.note||'')}</p></div><time>${escapeHTML(a.created_at)}</time></div>`).join('')}</div>`:empty('暂无招聘动态','建立应聘记录或修改状态后会显示在这里。','clock'))}`;}
function table(headers,body){return `<div class="table-scroll"><table><thead><tr>${headers.map(h=>`<th>${h}</th>`).join('')}</tr></thead></table>${body}</div>`;}
function body(page){const o=state.overview||{};if(page.path==='/')return dashboard();if(['/jobs','/candidates','/pipeline','/interviews'].includes(page.path))return business.render(page.path);if(page.path==='/interviews')return `${panel('面试安排',table(['候选人','应聘岗位','面试时间','轮次','面试官','状态'],empty('暂无面试安排','安排面试后，日程和面试记录会在此显示。','calendar')),`<span class="subtle-count">面试列表</span>`)}`;
return dashboard(); }function render(){const page=pages.find(p=>p.path===location.pathname)||pages[0];document.title=`${page.name} · 招聘管理智能体`;root.innerHTML=`<div class="shell"><aside class="sidebar"><a class="brand" href="/" data-nav><img src="/favicon.svg" alt=""/><div><strong>招聘管理</strong><small>Recruitment Agent</small></div></a><div class="nav-caption">招聘管理</div><nav aria-label="主要导航">${pages.map(p=>`<a data-nav href="${p.path}" aria-label="${p.name}" title="${p.name}" class="nav-item ${p.path===page.path?'active':''}" ${p.path===page.path?'aria-current="page"':''}>${icon(p.icon)}<span>${p.name}</span>${p.path===page.path?icon('chevron','nav-caret'):''}</a>`).join('')}</nav><div class="sidebar-bottom"><div class="local-status"><i class="status-dot ${state.health?.database==='ready'?'online':''}"></i><div><b>${state.loading?'连接中':state.health?.database==='ready'?'本地服务运行中':'服务连接异常'}</b><small>${session?.mode === 'personal' ? '本地工作区' : '企业工作区'}</small></div></div><div class="version">V0.9 · 招聘管理</div></div></aside><div class="main"><header class="topbar"><div class="breadcrumb"><span>招聘管理</span>${icon('chevron')}<b>${page.name}</b></div><div class="assistant-topbar">${accountMenu(session)||'<div class="local-tag"><span></span>本地工作空间</div>'}</div></header><main class="content">${state.loading?'<div class="feedback" role="status">正在读取本地数据…</div>':state.error?`<div class="feedback error" role="alert">${icon('alert')} 数据加载失败：${escapeHTML(state.error)} <button id="retry">${icon('refresh')}重试</button></div>`:''}${(state.loading||state.error)?'':body(page)}</main></div></div>`;document.querySelector('#retry')?.addEventListener('click',load);dock.sync();if(!state.loading&&!state.error)dock.updateModel(state.model);}
async function request(path,options){
  const res=await fetch(path,{cache:'no-store',...options});
  if(res.status===204)return;
  const data=await res.json();
  if(!res.ok)throw Object.assign(Error(data.error||`HTTP ${res.status}`),{status:res.status});
  return data;
}
let sequence=0;
async function load(){
  if(location.pathname==='/assistant')history.replaceState({},'','/');
  const seq=++sequence;
  try{
    const health=await request('/api/health');
    if(health.build!=='0.10-enterprise-2')throw Error('后台版本与页面不一致，请重启当前服务后刷新。');
    const current=await request('/api/session');
    if(seq!==sequence)return;
    session=current;
    business.syncScoreTasks();
    if(!session.user){
      showLogin();
      return;
    }
    if(session.user.role==='candidate'){
      hideAssistant();
      history.replaceState({},'','/');
      const rows=await request('/api/my-applications');
      if(seq!==sequence)return;
      const labels={scheduled:'已安排',cancelled:'已取消',completed:'已完成'};
      root.innerHTML=`<main class="candidate-home"><header class="account-menu">
        <strong>面试者 · ${escapeHTML(session.user.name)}</strong>
        <button class="btn secondary" data-logout>退出本系统</button><span class="account-error"></span>
      </header><h1>我的应聘与面试</h1>
      ${rows.map(r=>`<article class="panel"><h2>${escapeHTML(r.title)}</h2><p>应聘进度 · ${escapeHTML(r.status)}</p>
        ${r.round?`<p>第 ${Number(r.round)} 轮 · ${escapeHTML(labels[r.interview_status]||'待确认')} · ${escapeHTML(r.method||'方式待定')}</p>
        <strong>${escapeHTML(new Date(r.scheduled_at).toLocaleString('zh-CN'))}</strong>`:'<p>暂未安排面试</p>'}</article>`).join('')||
        '<section class="panel"><h2>暂无应聘记录</h2><p>你的候选人档案已建立。HR 添加应聘记录后，岗位进度和面试安排会显示在这里。</p></section>'}
      </main>`;
      return;
    }
    if(session.user.role==='interviewer'){
      await loadInterviewer(seq);
      return;
    }
    if(['/login','/my-interviews'].includes(location.pathname))history.replaceState({},'','/');
    const {pathname:path,search}=location;
    state={loading:true,overview:null,health,model:null,error:null};
    render();
    const [overview,model,biz]=await Promise.all([request('/api/overview'),request('/api/model/status'),
      ['/jobs','/candidates','/pipeline','/interviews'].includes(path)?business.load(path,search):Promise.resolve(null)]);
    if(seq!==sequence)return;
    if(biz)business.set(biz);state={loading:false,overview,health,model,error:null};
  }catch(error){
    if(seq!==sequence)return;
    if(!session?.user||session.user.role==='candidate'||[401,403].includes(error.status)){showLogin(error.message);return;}
    state={loading:false,overview:null,health:null,model:null,error:error.message};
  }
  render();
}
function hideAssistant(){
  dock.setOpen(false);
  document.querySelector('#assistant-launcher').hidden=true;
}
function showLogin(error){
  hideAssistant();
  document.title='登录 · 招聘管理';
  root.innerHTML=loginView(session,error);
}
async function loadInterviewer(seq){
  hideAssistant();
  if(location.pathname!=='/my-interviews')history.replaceState({},'','/my-interviews');
  document.title='我的面试 · 招聘管理';
  root.innerHTML=interviewerView(session,{loading:true});
  const id=new URLSearchParams(location.search).get('id');
  const selected=id&&/^\d+$/.test(id);
  const details=selected?request('/api/interviews/'+id).catch(error=>{
    if(error.status===404)return {detailError:'该面试已取消或已不再分配给你。'};
    throw error;
  }):Promise.resolve(null);
  try{
    const [rows,result]=await Promise.all([request('/api/interviews'),details]);
    if(seq!==sequence)return;
    root.innerHTML=interviewerView(session,{rows,...(result?.detailError?result:{detail:result})});
  }catch(error){
    if(seq!==sequence)return;
    if([401,403].includes(error.status)){showLogin(error.message);return;}
    root.innerHTML=interviewerView(session,{rows:[],detailError:error.message});
  }
}
async function navigate(target){
  if(target==='/assistant')target='/';
  if(location.pathname+location.search!==target)history.pushState({},'',target);
  await load();window.scrollTo(0,0);
}
const assistant=createAssistant({refresh:load});
const business=createBusiness({panel,empty,icon,navigate,refresh:load,canReadLocalFolder:()=>session?.mode==='personal',
  useServerScores:()=>session?.mode==='multi'&&session.user?.role==='hr',
  canEditInterviewFeedback:feedback=>feedback.author_id===null||feedback.author_id===session?.user?.id});
const dock=createAssistantDock({assistant,modelPanel:business.modelPanel,navigate});
root.addEventListener('click',event=>{const anchor=event.target.closest('a[data-nav]');if(!anchor||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||event.button!==0)return;event.preventDefault();navigate(anchor.getAttribute('href'));});
root.addEventListener('click',async event=>{
  if(event.target.closest('[data-members]'))return openMembers(request);
  const button=event.target.closest('[data-logout]');
  if(!button)return;
  button.disabled=true;
  try{await request('/auth/logout',{method:'POST'});location.replace('/login');}
  catch(error){
    button.closest('.account-menu,.login-panel').querySelector('.account-error').textContent=error.message;
    button.disabled=false;
  }
});
root.addEventListener('submit',async event=>{
  const form=event.target.closest('form[data-review-interview]');
  if(!form)return;
  event.preventDefault();
  const button=form.querySelector('[type=submit]');
  if(button.disabled)return;
  button.disabled=true;
  const fields=new FormData(form);
  const id=form.dataset.reviewInterview,review=form.dataset.reviewId;
  try{
    await request(review?'/api/feedback/'+review:`/api/interviews/${id}/feedback`,{
      method:review?'PATCH':'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({rating:Number(fields.get('rating')),comment:fields.get('comment'),conclusion:fields.get('conclusion')})
    });
    if(!form.isConnected)return;
    await load();
    const status=document.querySelector('#review-status');
    if(status){status.textContent='反馈已保存。';document.querySelector('#review-heading').focus();}
  }catch(error){
    if([401,403,404].includes(error.status)){await load();return;}
    form.querySelector('.account-error').textContent=error.message;
    button.disabled=false;
  }
});
window.addEventListener('popstate',()=>{load();window.scrollTo(0,0);});
load();




