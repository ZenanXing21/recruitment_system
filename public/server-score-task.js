import {summarizeScoreMetrics} from './score-task.js';
export function createServerScoreQueue({api,enabled,onChange,onFinish,onError}) {
  let timer,loading,resync,state,visibleIds=[];
  const dismissed=new Set();
  function publish(next){
    state=next;
    onChange(state);
  }

  function sync(){
    clearTimeout(timer);
    if(!enabled()){
      if(state)publish(null);
      return;
    }
    if(loading){resync=true;return;}
    loading=true;
    void api('/api/score-tasks').then(items=>{
      if(!enabled())return;
      const rows=items.filter(item=>!dismissed.has(item.id));
      visibleIds=rows.map(row=>row.id);
      const wasRunning=state?.running;
      if(!rows.length){
        if(state)publish(null);
        return;
      }
      const count=status=>rows.filter(row=>row.state===status).length;
      const queued=count('queued');
      const active=rows.filter(row=>row.state==='running');
      const running=Boolean(active.length||queued);
      const failed=count('failed');
      const skipped=count('skipped');
      publish({server:true,running,queued,expanded:state?.expanded??false,total:rows.length,
        done:rows.length-queued-count('running'),success:count('success'),failed:failed+skipped,
        skipped,pending:count('pending'),activeCount:active.length,current:active.map(row=>'应聘 #'+row.application_id).join('、'),metrics:summarizeScoreMetrics(rows),
        details:rows.filter(row=>row.error).map(row=>'应聘 #'+row.application_id+' · '+row.error),
        retryIds:[...new Set(rows.filter(row=>['failed','skipped'].includes(row.state)).map(row=>row.application_id))]});
      if(wasRunning&&!running)void Promise.resolve(onFinish()).catch(()=>{});
    }).catch(error=>{
      if(state?.running&&enabled())onError(error.message);
    }).finally(()=>{
      loading=false;
      if(resync){resync=false;sync();}
      else if(state?.running&&enabled())timer=setTimeout(sync,2500);
    });
  }

  function enqueue({ids=[],jobId,model}){
    if(!enabled()||!model?.configured||!jobId&&!ids.length)return false;
    void api('/api/score-tasks','POST',{...(jobId?{job_id:jobId}:{application_ids:ids}),
      confirm_external:true,expected_base_url:model.baseURL,expected_model:model.model})
      .then(()=>sync(),error=>{onError(error.message);sync();});
    return true;
  }
  return {enqueue,sync,get state(){return state;},
    toggle(){if(state)publish({...state,expanded:!state.expanded});},
    dismiss(){if(state&&!state.running){for(const id of visibleIds)dismissed.add(id);publish(null);}}
  };
}
