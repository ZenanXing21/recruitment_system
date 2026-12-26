import {randomUUID} from 'node:crypto';
import {transaction} from './db.js';
import {handleRecruitment} from './recruitment.js';

const queueLimit=500;
const leaseSeconds=360;
const concurrency=3;
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const terminalModelError=message=>/鉴权|身份验证|API Key 无效|HTTP (401|402|403|404|429)\b|尚未配置|模型配置已变更/i.test(message);
const numberId=value=>Number.isSafeInteger(value)&&value>0;
const ready="state IN ('queued','running')";

export function createScoreTasks(db,model,phase3) {
  const source=db.prepare(`
    SELECT a.candidate_id,a.job_id,a.resume_id,j.criteria_version,c.revision,r.text_version
    FROM applications a JOIN jobs j ON j.id=a.job_id JOIN candidates c ON c.id=a.candidate_id
    LEFT JOIN resumes r ON r.id=a.resume_id
    WHERE a.id=? AND a.archived_at IS NULL AND j.status='open' AND trim(j.jd)<>''
  `);
  const member=db.prepare(`
    SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id JOIN organizations o ON o.id=m.organization_id
    WHERE m.user_id=? AND m.role='hr' AND m.enabled AND u.enabled AND o.enabled
  `);
  const claim=db.prepare(`
    UPDATE score_tasks SET state='running',lease_until=unixepoch()+?
    WHERE id=(SELECT id FROM score_tasks WHERE state='queued' ORDER BY id LIMIT 1)
      AND (SELECT count(*) FROM score_tasks WHERE state='running') < ${concurrency}
    RETURNING *
  `);
  const ticket=db.prepare("SELECT 1 FROM score_tasks WHERE id=? AND state='running' AND lease_until>unixepoch()");
  const finish=db.prepare(`
    UPDATE score_tasks SET state=?,error=?,score_metrics_json=?,finished_at=unixepoch(),lease_until=NULL
    WHERE id=? AND state='running'
  `);
  let timer, stopped=false;
  const active=new Set();
  const version=id=>{
    const row=source.get(id);
    return row ? JSON.stringify(row) : null;
  };
  const matches=(base, name)=>{
    const destination=model.status();
    return destination.configured&&destination.baseURL===base&&destination.model===name;
  };

  function enqueue(author,input) {
    if(input.confirm_external!==true)fail(400,'请先确认评分数据外发授权');
    if(!matches(input.expected_base_url,input.expected_model))fail(409,'模型配置已变更或尚未配置，请重新确认评分授权');
    let ids;
    if(input.job_id!==undefined){
      if(!numberId(input.job_id)||input.application_ids!==undefined)fail(400,'无效的岗位编号');
      const [,job]=handleRecruitment(db,'GET',new URL('http://local/api/jobs/'+input.job_id));
      ids=job.applications.filter(row=>!row.archived_at&&row.score==null).map(row=>row.id);
    }else{
      if(!Array.isArray(input.application_ids)||!input.application_ids.every(numberId))fail(400,'请提供有效的应聘编号');
      ids=[...new Set(input.application_ids)];
    }
    if(!ids.length)fail(400,'没有待评分的应聘记录');
    if(ids.length>queueLimit)fail(400,'单次最多提交 500 条应聘记录');
    const batch=randomUUID();
    const added=transaction(db,()=>{
      if(!member.get(author))fail(403,'没有评分权限');
      const current=db.prepare('SELECT count(*) n FROM score_tasks WHERE '+ready).get().n;
      const already=db.prepare('SELECT 1 FROM score_tasks WHERE application_id=? AND '+ready);
      const pending=ids.filter(id=>!already.get(id));
      if(!pending.length)fail(409,'所选应聘记录已在评分队列中');
      if(current+pending.length>queueLimit)fail(503,'评分队列已满，请稍后重试');
      const insert=db.prepare(`
        INSERT INTO score_tasks(batch_id,author_id,application_id,source_version,base_url,model,state)
        VALUES (?,?,?,?,?,?,'queued')
      `);
      for(const id of pending){
        const snapshot=version(id);
        if(!snapshot)fail(409,'有应聘记录已归档或岗位缺少 JD，请刷新后重选');
        insert.run(batch,author,id,snapshot,input.expected_base_url,input.expected_model);
      }
      return pending.length;
    });
    kick();
    return {added,batch};
  }

  function list(author) {
    return db.prepare(`
      SELECT item.id,item.application_id,item.state,item.error,item.score_metrics_json FROM score_tasks item
      WHERE item.author_id=? AND (${ready} OR item.finished_at>=unixepoch()-86400)
        AND NOT EXISTS(SELECT 1 FROM score_tasks newer WHERE newer.author_id=item.author_id
          AND newer.application_id=item.application_id AND newer.id>item.id)
      ORDER BY CASE WHEN ${ready} THEN 0 ELSE 1 END,id DESC LIMIT ?
    `).all(author,queueLimit).map(({score_metrics_json,...row})=>({...row,score_metrics:score_metrics_json?JSON.parse(score_metrics_json):null}));
  }

  async function runTask(item) {
    function verify() {
      if(!ticket.get(item.id))fail(409,'评分任务已中断，请核对结果后重试');
      if(!member.get(item.author_id))fail(403,'提交人的评分权限已停用');
      if(!matches(item.base_url,item.model))fail(409,'模型配置已变更或尚未配置，请重新确认评分授权');
      if(version(item.application_id)!==item.source_version)fail(409,'岗位或简历在排队期间已更新，请重新确认评分');
    }
    try {
      verify();
      await phase3('POST',new URL('http://local/api/applications/'+item.application_id+'/evaluations'),
        {confirm_external:true,expected_base_url:item.base_url,expected_model:item.model},{
          verify,save:write=>transaction(db,()=>{
            verify();
            const result=write();
            const evaluation=result[1];
            const pending=evaluation.total_score==null;
            const reason=pending?(evaluation.verification?.[0]||'证据或作品集资料不足'):null;
            finish.run(pending?'pending':'success',reason,evaluation.score_metrics?JSON.stringify(evaluation.score_metrics):null,item.id);
            return result;
          })
        });
    } catch(error) {
      const message=error.status?String(error.message).slice(0,450):'评分执行异常，请稍后重试';
      transaction(db,()=>{
        finish.run('failed',message,error.score_metrics?JSON.stringify(error.score_metrics):null,item.id);
        if(terminalModelError(message)||error.status===403)db.prepare(`
          UPDATE score_tasks SET state='skipped',error=?,finished_at=unixepoch()
          WHERE batch_id=? AND state='queued'
        `).run(message,item.batch_id);
      });
    }
  }

  function kick() {
    if(stopped)return;
    try{
      db.prepare(`
          UPDATE score_tasks SET state='failed',error='任务中断，确认后可重评',
            finished_at=unixepoch(),lease_until=NULL WHERE state='running' AND lease_until<=unixepoch()
        `).run();
      while(!stopped&&active.size<concurrency){
        const item=claim.get(leaseSeconds);
        if(!item)break;
        const task=runTask(item).catch(()=>console.error('Score queue execution failed')).finally(()=>{active.delete(task);kick();});
        active.add(task);
      }
    }catch{console.error('Score queue dispatch failed');}
  }

  return {enqueue,list,start(){
    timer=setInterval(kick,2000).unref();
    kick();
  },stop(){
    stopped=true;
    clearInterval(timer);
    return Promise.all([...active]);
  }};
}
