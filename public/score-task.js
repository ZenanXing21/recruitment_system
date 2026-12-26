// Bounded background scoring, independent from dialogs and route changes.
export const scoreProviderBlocked=message=>/鉴权|身份验证|API Key 无效|HTTP (401|402|403|404|429)\b|尚未配置|模型配置已变更/i.test(message||'');
export const SCORE_CONCURRENCY=3;
export function summarizeScoreMetrics(rows){
 const stats={attempts:0,retries:0,model_ms:0,scored_items:0,usage_calls:0,total_tokens:null,prompt_tokens:null,completion_tokens:null,reasoning_tokens:null,source_chars:0,sent_chars:0};
 for(const row of rows){
  const m=row?.score_metrics;if(!m)continue;
  for(const k of ['attempts','retries','model_ms','usage_calls','source_chars','sent_chars'])if(Number.isFinite(m[k])&&m[k]>=0)stats[k]+=m[k];
  if(m.attempts>0)stats.scored_items++;
  for(const k of ['total_tokens','prompt_tokens','completion_tokens','reasoning_tokens'])if(Number.isFinite(m[k])&&m[k]>=0)stats[k]=(stats[k]??0)+m[k];
 }
 return stats;
}
export function createScoreQueue({api,onChange=()=>{},onFinish=()=>{},unavailable=scoreProviderBlocked,concurrency=SCORE_CONCURRENCY}){
 const batches=[],reserved=new Set(),jobs=new Set(),measured=[];
 let state=null,running=false;
 const limit=Math.max(1,Math.min(SCORE_CONCURRENCY,Number.isInteger(concurrency)?concurrency:SCORE_CONCURRENCY));
 const publish=patch=>{state={...state,...patch};onChange(state);};
 function enqueue({ids=[],jobId=null,model,label='AI 评分'}){
  const unique=[...new Set(ids.map(Number).filter(n=>Number.isInteger(n)&&n>0))].filter(id=>!reserved.has(id));
  if(!jobId&&!unique.length||jobId&&jobs.has(jobId)||!model?.configured)return false;
  if(!running){measured.length=0;state={running:true,expanded:false,total:0,done:0,success:0,failed:0,skipped:0,pending:0,details:[],retryIds:[],queued:0,current:'',activeCount:0,metrics:summarizeScoreMetrics([])};}
  if(jobId)jobs.add(jobId);else unique.forEach(id=>reserved.add(id));
  batches.push({ids:unique,jobId,model:{baseURL:model.baseURL,model:model.model},label});
  publish({running:true,queued:batches.length});
  if(!running){running=true;void drain();}
  return true;
 }
 async function drain(){
  try{
   while(batches.length){
    const batch=batches.shift();publish({queued:batches.length,current:batch.label});
    let rows=batch.ids.map(id=>({id,name:'#'+id}));
    if(batch.jobId){
     try{const job=await api('/api/jobs/'+batch.jobId);rows=job.applications.filter(a=>!a.archived_at&&a.score==null&&!reserved.has(a.id)).map(a=>({id:a.id,name:a.candidate_name||'#'+a.id}));rows.forEach(row=>reserved.add(row.id));}
     catch(err){jobs.delete(batch.jobId);publish({details:[...state.details,batch.label+'：无法读取待评分记录，'+err.message]});continue;}
    }
    publish({total:state.total+rows.length});
    let blocked='',next=0;const active=new Map();
    const showActive=()=>publish({activeCount:active.size,current:[...active.values()].join('、')||batch.label});
    const addMetrics=(row,m)=>{if(m){measured.push({application_id:row.id,score_metrics:m});publish({metrics:summarizeScoreMetrics(measured)});}};
    const worker=async()=>{
     while(next<rows.length){
      const row=rows[next++],prefix=batch.label+' · '+row.name;
      if(blocked){reserved.delete(row.id);publish({done:state.done+1,failed:state.failed+1,skipped:state.skipped+1,details:[...state.details,prefix+'：未执行（'+blocked+'）'],retryIds:[...state.retryIds,row.id]});continue;}
      active.set(row.id,prefix);showActive();
      try{
       const out=await api('/api/applications/'+row.id+'/evaluations','POST',{confirm_external:true,expected_base_url:batch.model.baseURL,expected_model:batch.model.model});
       addMetrics(row,out?.score_metrics);
       if(out?.total_score==null)publish({done:state.done+1,pending:state.pending+1,details:[...state.details,prefix+'：'+(out?.verification?.find(v=>/^资料解析异常：|^证据不足：|^作品集待评估：/.test(v))||'待评估（证据或作品集资料不足）')]});
       else publish({done:state.done+1,success:state.success+1});
      }catch(err){
       const message=String(err?.message||err);if(unavailable(message))blocked=message;
       addMetrics(row,err?.score_metrics);publish({done:state.done+1,failed:state.failed+1,details:[...state.details,prefix+'：'+message],retryIds:[...state.retryIds,row.id]});
      }finally{active.delete(row.id);reserved.delete(row.id);showActive();}
     }
    };
    await Promise.all(Array.from({length:Math.min(limit,rows.length)},worker));
    if(batch.jobId)jobs.delete(batch.jobId);
   }
  }finally{
   running=false;publish({running:false,current:'',activeCount:0,queued:0});try{await onFinish(state);}catch{}
  }
 }
 return {enqueue,get state(){return state;},toggle(){if(state)publish({expanded:!state.expanded});},dismiss(){if(state&&!running){state=null;onChange(null);}}};
}
