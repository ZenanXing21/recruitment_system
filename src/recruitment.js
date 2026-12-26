import {defaultCriteria} from './portfolio.js';
import { STATUS } from './db.js';

export const DEFAULT_CRITERIA = [ { name:'核心技能',weight:35 },{ name:'相关经验',weight:30 },{ name:'项目业务经验',weight:20 },{ name:'其他必要要求',weight:15 } ];
export const TRANSITIONS = Object.fromEntries(STATUS.map(status=>[status,STATUS.filter(s=>s!==status)]));
class ApiError extends Error { constructor(status,message){super(message);this.status=status;} }
const invalid=message=>{throw new ApiError(400,message);};
const conflict=message=>{throw new ApiError(409,message);};
const missing=message=>{throw new ApiError(404,message);};
const str=(value,label,max,required=false)=>{if(typeof value!=='string')invalid(`${label}必须为文本`);const v=value.trim();if(required&&!v)invalid(`${label}不能为空`);if(v.length>max)invalid(`${label}最多${max}字`);return v;};
const idOf=value=>{if(typeof value!=='number'&&(typeof value!=='string'||!/^\d+$/.test(value)))invalid('记录编号不正确');const n=Number(value);if(!Number.isSafeInteger(n)||n<1)invalid('记录编号不正确');return n;};
const obj=(v)=>{if(!v||typeof v!=='object'||Array.isArray(v))invalid('无效的 JSON 对象');return v;};
const keys=(v,allowed)=>{obj(v);for(const k of Object.keys(v))if(!allowed.includes(k))invalid(`不支持字段：${k}`);};
const parse=(value,fallback)=>{try{return JSON.parse(value);}catch{return fallback;}};
const tx=(db,fn)=>{db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}};
function criteria(value){if(!Array.isArray(value)||!value.length||value.length>12)invalid('评分规则需包含1至12个维度');const result=value.map(x=>{keys(x,['name','weight','standard']);const name=str(x.name,'规则名称',60,true);if(typeof x.weight!=='number'||!Number.isInteger(x.weight)||x.weight<0||x.weight>100)invalid('权重必须是0至100的整数');const standard=x.standard===undefined?'':str(x.standard,'评分标准',2000);return {name,weight:x.weight,...(standard?{standard}:{})};});if(new Set(result.map(x=>x.name)).size!==result.length)invalid('规则名称不能重复');if(result.reduce((n,x)=>n+x.weight,0)!==100)invalid('权重合计必须为100');return result;}
const jobFields=['title','department','headcount','salary_range','location','jd','criteria','status'];
function jobInput(input,old={}){keys(input,jobFields);const v={title:old.title??'',department:old.department??'',headcount:old.headcount??1,salary_range:old.salary_range??'',location:old.location??'',jd:old.jd??'',criteria:old.criteria??defaultCriteria(input.title??old.title??''),status:old.status??'open',...input};for(const [k,l,max,req] of [['title','岗位名称',120,true],['department','部门',100],['salary_range','薪资范围',100],['location','工作地点',120],['jd','JD',50000]])v[k]=str(v[k],l,max,req);if(!Number.isInteger(v.headcount)||v.headcount<1||v.headcount>10000)invalid('招聘人数必须为1至10000的整数');if(!['open','closed'].includes(v.status))invalid('岗位状态不正确');v.criteria=criteria(v.criteria);return v;}
const jobOut=row=>{const {criteria_json,...r}=row;return {...r,criteria:parse(criteria_json,[])};};
const candidateOut=row=>{const {contact_json,skills_json,...r}=row;return {...r,contact:parse(contact_json,{}),skills:parse(skills_json,[])};};
const jobQuery=`SELECT j.*, (SELECT COUNT(*) FROM applications a WHERE a.job_id=j.id AND a.archived_at IS NULL) AS candidate_count, (SELECT COUNT(*) FROM applications a WHERE a.job_id=j.id AND a.archived_at IS NULL AND a.status='待入职') AS hired_count FROM jobs j`;
const appQuery=`SELECT a.*,j.title AS job_title,j.status AS job_status,c.name AS candidate_name,c.education,c.experience,ev.total_score AS score,ev.id AS evaluation_id,CASE WHEN ev.id IS NOT NULL AND ev.total_score IS NULL AND instr(COALESCE(ev.verification_json,''),'作品集待评估')>0 THEN 1 ELSE 0 END AS score_pending_portfolio,CASE WHEN ev.id IS NOT NULL AND ev.total_score IS NULL AND instr(COALESCE(ev.verification_json,''),'资料解析异常：')>0 THEN 1 ELSE 0 END AS score_pending_material,CASE WHEN ev.id IS NOT NULL AND ev.total_score IS NULL AND instr(COALESCE(ev.verification_json,''),'证据不足：')>0 THEN 1 ELSE 0 END AS score_pending_evidence,CASE WHEN ev.id IS NOT NULL AND (instr(COALESCE(ev.verification_json,''),'加分证据未核实')>0 OR instr(COALESCE(ev.verification_json,''),'部分引用未核实')>0) THEN 1 ELSE 0 END AS score_needs_review,(SELECT COUNT(*) FROM evaluations ex WHERE ex.application_id=a.id) AS evaluation_count FROM applications a JOIN jobs j ON j.id=a.job_id JOIN candidates c ON c.id=a.candidate_id LEFT JOIN resumes r ON r.id=a.resume_id LEFT JOIN evaluations ev ON ev.id=(SELECT e.id FROM evaluations e WHERE e.application_id=a.id AND e.jd_version=j.criteria_version AND e.candidate_revision=c.revision AND e.resume_id IS a.resume_id AND e.resume_version IS r.text_version ORDER BY e.id DESC LIMIT 1)`;
function job(db,id){const r=db.prepare(jobQuery+' WHERE j.id=?').get(id);if(!r)missing('岗位不存在');return jobOut(r);}
function candidate(db,id){const r=db.prepare('SELECT * FROM candidates WHERE id=?').get(id);if(!r)missing('候选人不存在');return candidateOut(r);}
function application(db,id){const r=db.prepare(appQuery+' WHERE a.id=?').get(id);if(!r)missing('应聘记录不存在');return {...r,allowed_statuses:TRANSITIONS[r.status]||[]};}
function applications(db,clause='',args=[]){return db.prepare(appQuery+clause+' ORDER BY a.updated_at DESC,a.id DESC').all(...args).map(r=>({...r,allowed_statuses:TRANSITIONS[r.status]||[]}));}
function history(db,id){application(db,id);return db.prepare('SELECT * FROM status_history WHERE application_id=? ORDER BY id DESC').all(id);}
function historyWrite(db,id,from,to,note){db.prepare('INSERT INTO status_history(application_id,from_status,to_status,note) VALUES (?,?,?,?)').run(id,from,to,note);}
const candFields=['name','contact','education','experience','skills','resume_text'];
function candidateInput(input,old={}){keys(input,candFields);const v={name:old.name??'',contact:old.contact??{},education:old.education??'',experience:old.experience??'',skills:old.skills??[],resume_text:old.resume_text??'',...input};for(const [k,l,max,req] of [['name','姓名',100,true],['education','教育经历',5000],['experience','工作/项目经历',30000],['resume_text','简历文本',100000]])v[k]=str(v[k],l,max,req);keys(v.contact,['phone','email','other']);v.contact={phone:str(v.contact.phone??'','电话',80),email:str(v.contact.email??'','邮箱',150).toLowerCase(),other:str(v.contact.other??'','其他联系方式',200)};if(!Array.isArray(v.skills)||v.skills.length>80)invalid('技能列表无效');v.skills=[...new Set(v.skills.map(s=>str(s,'技能',80,true)))];return v;}
function uniqueContact(db,v,id=0){const phone=v.contact.phone.replace(/[^0-9+]/g,'');for(const r of db.prepare('SELECT id,name,contact_json FROM candidates WHERE id<>?').all(id)){const c=parse(r.contact_json,{});const p=String(c.phone??'').replace(/[^0-9+]/g,'');const e=String(c.email??'').trim().toLowerCase();if((phone&&p===phone)||(v.contact.email&&e===v.contact.email))conflict(`联系方式已存在：${r.name}（ID ${r.id}），请使用已有候选人`);}}
function queryText(url,key,max=200){return str(url.searchParams.get(key)??'',key,max).toLowerCase();}
function matching(row,q,fields){return !q||fields.some(f=>String(row[f]??'').toLowerCase().includes(q));}
export function handleRecruitment(db,method,url,input={}){
 const p=url.pathname;
 if(p==='/api/jobs'){
  if(method==='GET'){const q=queryText(url,'q'),status=url.searchParams.get('status')||'';if(status&&!['open','closed'].includes(status))invalid('岗位状态筛选无效');return [200,db.prepare(jobQuery+' ORDER BY j.updated_at DESC,j.id DESC').all().map(jobOut).filter(r=>(!status||r.status===status)&&matching(r,q,['title','department','location','jd']))];}
  if(method==='POST'){const v=jobInput(input);const r=db.prepare('INSERT INTO jobs(title,department,headcount,salary_range,location,jd,criteria_json,status) VALUES (?,?,?,?,?,?,?,?)').run(v.title,v.department,v.headcount,v.salary_range,v.location,v.jd,JSON.stringify(v.criteria),v.status);return [201,job(db,Number(r.lastInsertRowid))];}
 }
 let m=p.match(/^\/api\/jobs\/(\d+)$/);
 if(m){const id=idOf(m[1]),old=job(db,id);
  if(method==='GET')return [200,{...old,applications:applications(db,' WHERE a.job_id=?',[id])}];
  if(method==='PATCH'){const v=jobInput(input,old);const changed=v.jd!==old.jd||JSON.stringify(v.criteria)!==JSON.stringify(old.criteria);db.prepare('UPDATE jobs SET title=?,department=?,headcount=?,salary_range=?,location=?,jd=?,criteria_json=?,status=?,criteria_version=criteria_version+?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(v.title,v.department,v.headcount,v.salary_range,v.location,v.jd,JSON.stringify(v.criteria),v.status,changed?1:0,id);return [200,job(db,id)];}
  if(method==='DELETE'){if(db.prepare('SELECT 1 FROM applications WHERE job_id=?').get(id)||db.prepare('SELECT 1 FROM resumes WHERE target_job_id=?').get(id))conflict('岗位已有应聘历史，不能删除，请关闭岗位');db.prepare('DELETE FROM jobs WHERE id=?').run(id);return [200,{ok:true}];}
 }
 if(p==='/api/candidates'){
  if(method==='GET'){const q=queryText(url,'q'),jobId=url.searchParams.get('job_id'),status=url.searchParams.get('status');if(jobId)idOf(jobId);if(status&&!STATUS.includes(status))invalid('应聘状态筛选无效');const apps=applications(db,' WHERE a.archived_at IS NULL');return [200,db.prepare('SELECT * FROM candidates ORDER BY updated_at DESC,id DESC').all().map(candidateOut).map(c=>({...c,applications:apps.filter(a=>a.candidate_id===c.id)})).filter(c=>(!jobId&&!status||c.applications.some(a=>(!jobId||a.job_id===Number(jobId))&&(!status||a.status===status)))&&(matching(c,q,['name','education','experience','resume_text'])||JSON.stringify(c.contact).toLowerCase().includes(q)||c.skills.join(' ').toLowerCase().includes(q)))];}
  if(method==='POST'){const v=candidateInput(input);uniqueContact(db,v);const r=db.prepare('INSERT INTO candidates(name,contact_json,education,experience,skills_json,resume_text) VALUES (?,?,?,?,?,?)').run(v.name,JSON.stringify(v.contact),v.education,v.experience,JSON.stringify(v.skills),v.resume_text);return [201,candidate(db,Number(r.lastInsertRowid))];}
 }
 m=p.match(/^\/api\/candidates\/(\d+)$/);
 if(m){const id=idOf(m[1]),old=candidate(db,id);
  if(method==='GET')return [200,{...old,applications:applications(db,' WHERE a.candidate_id=?',[id]),portfolios:db.prepare("SELECT id,original_name,document_kind,parse_status,parse_error,length(portfolio_text) AS text_length FROM resumes WHERE candidate_id=? AND document_kind IN ('portfolio','combined') ORDER BY id DESC").all(id)}];
  if(method==='PATCH'){const v=candidateInput(input,old);uniqueContact(db,v,id);db.prepare('UPDATE candidates SET name=?,contact_json=?,education=?,experience=?,skills_json=?,resume_text=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(v.name,JSON.stringify(v.contact),v.education,v.experience,JSON.stringify(v.skills),v.resume_text,id);return [200,candidate(db,id)];}
  if(method==='DELETE'){if(db.prepare('SELECT 1 FROM applications WHERE candidate_id=?').get(id)||db.prepare('SELECT 1 FROM resumes WHERE candidate_id=?').get(id))conflict('候选人已有应聘或简历历史，不能删除档案');db.prepare('DELETE FROM candidates WHERE id=?').run(id);return [200,{ok:true}];}
 }
 if(p==='/api/applications'){
  if(method==='GET'){const q=queryText(url,'q'),jid=url.searchParams.get('job_id'),cid=url.searchParams.get('candidate_id'),status=url.searchParams.get('status'),archived=url.searchParams.get('archived')==='1';if(jid)idOf(jid);if(cid)idOf(cid);if(status&&!STATUS.includes(status))invalid('应聘状态筛选无效');return [200,applications(db,archived?'':' WHERE a.archived_at IS NULL').filter(a=>(!jid||a.job_id===Number(jid))&&(!cid||a.candidate_id===Number(cid))&&(!status||a.status===status)&&matching(a,q,['candidate_name','job_title','education','experience']))];}
  if(method==='POST'){keys(input,['job_id','candidate_id']);const jid=idOf(input.job_id),cid=idOf(input.candidate_id);if(job(db,jid).status!=='open')conflict('岗位已关闭，请先重新开启');candidate(db,cid);return tx(db,()=>{const old=db.prepare('SELECT * FROM applications WHERE job_id=? AND candidate_id=?').get(jid,cid);if(old&&!old.archived_at)conflict('该候选人已关联此岗位');if(old){db.prepare('UPDATE applications SET archived_at=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(old.id);historyWrite(db,old.id,old.status,old.status,'恢复应聘记录');return [200,application(db,old.id)];}const r=db.prepare('INSERT INTO applications(job_id,candidate_id) VALUES (?,?)').run(jid,cid);const id=Number(r.lastInsertRowid);historyWrite(db,id,null,'待筛选','建立应聘记录');return [201,application(db,id)];});}
 }
 m=p.match(/^\/api\/applications\/(\d+)(\/history)?$/);
 if(m){const id=idOf(m[1]),old=application(db,id);if(m[2]&&method==='GET')return [200,history(db,id)];if(m[2])return [405,{error:'不支持此操作'}];
  if(method==='GET')return [200,{...old,history:history(db,id)}];
  if(method==='PATCH'){keys(input,['status','note']);if(old.archived_at)conflict('应聘记录已归档，请重新关联后再修改');const to=input.status;if(!STATUS.includes(to))invalid('无效的应聘状态');if(to===old.status)invalid('请选择不同的状态');if(!TRANSITIONS[old.status]?.includes(to))invalid(`不能从 ${old.status} 直接变为 ${to}`);const note=str(input.note??'','备注',2000);return tx(db,()=>{db.prepare('UPDATE applications SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(to,id);historyWrite(db,id,old.status,to,note||'人工推进');return [200,application(db,id)];});}
  if(method==='DELETE'){if(old.archived_at)conflict('应聘记录已归档');return tx(db,()=>{db.prepare('UPDATE applications SET archived_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(id);historyWrite(db,id,old.status,old.status,'归档应聘记录');return [200,{ok:true}];});}
 }
 if(/^\/api\/(jobs|candidates|applications)(\/|$)/.test(p))return [405,{error:'不支持此操作'}];
 return null;
}


