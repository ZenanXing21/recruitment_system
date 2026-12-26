function reject(status=403){
  throw Object.assign(new Error(status===401?'需要登录':status===404?'记录不存在':'没有访问权限'),{status});
}

export async function principal(db,req,{mode,owner,authenticate,developmentUser}){
  let id;
  if(mode==='personal'||mode==='development'){
    if(req.socket.remoteAddress!=='127.0.0.1'||req.socket.localAddress!=='127.0.0.1'||
       !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host||''))reject();
    id=mode==='personal'?-1:developmentUser;
  }else{
    const identity=await authenticate?.(req);
    if(!identity)reject(401);
    if(identity.organizationId!==owner||!(identity.userId>0))reject();
    id=identity.userId;
  }
  if(!Number.isSafeInteger(id))reject();
  const member=db.prepare(`SELECT m.role,u.id,u.name,m.organization_id FROM memberships m
    JOIN organizations o ON o.id=m.organization_id JOIN users u ON u.id=m.user_id
    WHERE o.id=? AND u.id=? AND m.enabled AND u.enabled AND o.enabled`).get(owner,id);
  if(!member)reject();
  return member;
}

export function interviewers(db){
  return db.prepare("SELECT id,name FROM users JOIN memberships ON user_id=id WHERE users.enabled AND memberships.enabled AND role='interviewer' ORDER BY name,id").all();
}

// Positive projection only. Do not serialize the HR interview object.
export function restrictedInterview(db,phase4,user,method,url,input){
  const path=url.pathname;
  const match=path.match(/^\/api\/interviews\/(\d+)(\/feedback)?$/);
  const edit=method==='PATCH'&&path.match(/^\/api\/feedback\/(\d+)$/);
  const list=method==='GET'&&path==='/api/interviews';
  if(!list&&!edit&&!(match&&(method==='GET'||method==='POST'&&match[2])))reject();
  const sql=`SELECT i.id,i.round,i.scheduled_at,i.duration_minutes,i.method,i.status,
    c.name AS candidate_name,c.education,c.skills_json,j.title AS job_title,j.jd,o.content_json
    FROM interviews i JOIN applications a ON a.id=i.application_id
    JOIN candidates c ON c.id=a.candidate_id JOIN jobs j ON j.id=a.job_id
    LEFT JOIN interview_outlines o ON o.id=i.outline_id AND o.application_id=a.id
    WHERE i.assigned_user_id=? AND i.status IN ('scheduled','completed') AND a.archived_at IS NULL`;
  if(list)return [200,db.prepare(sql+' ORDER BY i.scheduled_at,i.id').all(user.id)
    .map(({jd,content_json,education,skills_json,...item})=>item)];
  const id=edit?db.prepare('SELECT interview_id FROM feedback WHERE id=? AND author_id=?').get(edit[1],user.id)?.interview_id:Number(match[1]);
  if(!Number.isSafeInteger(id))reject(404);
  const row=db.prepare(sql+' AND i.id=?').get(user.id,id);
  if(!row)reject(404);
  if(method!=='GET')return phase4(method,url,input,user.id);
  const feedback=db.prepare('SELECT * FROM feedback WHERE interview_id=? AND author_id=?').all(id,user.id);
  if(match[2])return [200,feedback];
  const {content_json,skills_json,...detail}=row;
  const questions=JSON.parse(content_json||'{}').questions||[];
  return [200,{...detail,skills:JSON.parse(skills_json||'[]'),questions:questions.map(q=>q.question),feedback}];
}
