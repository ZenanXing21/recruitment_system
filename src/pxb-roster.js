import {parse} from 'csv-parse/sync';
import {transaction} from './db.js';
import {auditIdentity, createAccount} from './pxb-auth.js';

function fail(message, status=400) {
  throw Object.assign(Error(message), {status});
}

export function roster(db, config) {
  const members = db.prepare(`
    SELECT u.id,u.name,p.student_id,m.role,u.enabled AS user_enabled,m.enabled AS member_enabled,
      u.id IN (SELECT user_id FROM external_identities WHERE provider='pxb' AND issuer=?) AS verified
    FROM pxb_accounts p JOIN users u ON u.id=p.user_id
    LEFT JOIN memberships m ON m.user_id=u.id
    WHERE p.company_id=? ORDER BY verified DESC,m.role IS NOT NULL,u.id DESC
  `).all(config.issuer.replace(/\/$/,''), config.companyId);
  return {company:config.companyId, members, syncAvailable:Boolean(config.directory)};
}

function readRows(text, company) {
  if (typeof text !== 'string' || text.includes('\uFFFD')) fail('请选择 UTF-8 CSV 文件或粘贴 Excel 表格');
  let records;
  try {
    records = parse(text, {bom:true, trim:true, skip_empty_lines:true,
      delimiter:text.split(/\r?\n/,1)[0].includes('\t') ? '\t' : ',', max_record_size:64000});
  } catch {
    fail('名单格式错误，请检查引号和每行列数');
  }
  if (records.length < 2 || records.length > 50001) fail('每次请导入 1 至 50000 人');
  const headers = records.shift();
  function column(names, required=true) {
    const matches=headers.flatMap((name,i)=>names.includes(name) ? [i] : []);
    if (matches.length>1 || (required && !matches.length)) fail('请检查表头，需唯一的'+names[0]+'列');
    return matches[0];
  }
  const id=column(['学员ID','学员 ID','student_id','pxb_student_id']);
  const name=column(['姓名','学员姓名','name']);
  const root=column(['根企业ID','企业ID','pxb_root_company_id','company_id'],false);
  return validateRows(records,id,name,root,company);
}

function validateRows(records,id,name,root,company) {
  const rows=new Map();
  for (const [index,record] of records.entries()) {
    const student=record[id].trim(), label=record[name].trim();
    if (root!==undefined && record[root].trim()!==company) fail('第 '+(index+2)+' 行企业 ID 不匹配');
    if (!/^[1-9]\d{0,19}$/.test(student) || !label || label.length>150 || /[\x00-\x1f]/.test(label)) {
      fail('第 '+(index+2)+' 行学员 ID 或姓名无效');
    }
    if (rows.has(student) && rows.get(student)!==label) fail('第 '+(index+2)+' 行学员 ID 对应多个姓名');
    rows.set(student,label);
  }
  return rows;
}

export function importRoster(db, config, actor, input) {
  if (input.company!==config.companyId) fail('请确认当前企业');
  return applyRows(db,config,actor,readRows(input.text,config.companyId));
}

function applyRows(db,config,actor,rows) {
  return transaction(db,()=>{
    const find=db.prepare('SELECT user_id FROM pxb_accounts WHERE company_id=? AND student_id=?');
    const rename=db.prepare('UPDATE users SET name=? WHERE id=? AND name<>?');
    let added=0, updated=0;
    for (const [student,name] of rows) {
      const current=find.get(config.companyId,student);
      if (!current) {
        const id=createAccount(db,config.companyId,student,name);
        auditIdentity(db,id,'import_by_'+actor.id);
        added++;
      } else if (rename.run(name,current.user_id,name).changes) {
        auditIdentity(db,current.user_id,'rename_by_'+actor.id);
        updated++;
      }
    }
    return {added,updated,unchanged:rows.size-added-updated};
  });
}

export function assignRole(db, config, actor, {id,action,role='interviewer'}) {
  if (!['hr','interviewer'].includes(role)) fail('请选择有效角色');
  if (!Number.isSafeInteger(id) || !['grant','remove'].includes(action)) fail('请选择成员和操作');
  return transaction(db,()=>{
    const member=db.prepare(`
      SELECT m.role,m.enabled FROM pxb_accounts p JOIN users u ON p.user_id=u.id
      JOIN external_identities e ON e.user_id=u.id LEFT JOIN memberships m ON u.id=m.user_id
      WHERE p.company_id=? AND u.id=? AND u.enabled AND e.provider='pxb' AND e.issuer=?
    `).get(config.companyId,id,config.issuer.replace(/\/$/,''));
    if (!member || id===actor.id) fail('请由其他 HR 管理已登录且启用的账号',403);
    if (member.enabled && member.role!==role && action==='remove') fail('角色已变更，请刷新后重试',409);
    if (member.enabled && member.role==='hr' && role!=='hr') fail('请先撤销 HR 权限',409);
    const enabled=action==='grant' ? 1 : 0;
    if ((member.enabled ?? 0)===enabled && (!enabled || member.role===role)) return {changed:false};
    db.prepare(`
      INSERT INTO memberships(user_id,organization_id,role,enabled) VALUES (?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled,role=excluded.role
    `).run(id,actor.organization_id,role,enabled);
    db.prepare('DELETE FROM login_sessions WHERE user_id=?').run(id);
    auditIdentity(db,id,action+'_'+role+'_by_'+actor.id);
    return {changed:true};
  });
}

export async function syncDirectory(db,config,authorize,fetcher=fetch) {
  if (!config.directory) fail('请联系运维配置培训宝通讯录接口',503);
  const {url,token}=config.directory;
  const records=[];
  const signal=AbortSignal.timeout(60000);
  let total;
  try {
    const endpoint=new URL(url);
    if(endpoint.protocol!=='https:' || endpoint.username || endpoint.password) throw Error();
    endpoint.searchParams.set('pxb_root_company_id',config.companyId);
    endpoint.searchParams.set('page_size','200');
    for(let page=1;page<=250;page++){
      endpoint.searchParams.set('page',String(page));
      const response=await fetcher(endpoint.href,{signal,redirect:'error',headers:{
        Authorization:'Bearer '+token,Accept:'application/json'
      }});
      if(!response.ok)throw Error();
      const data=await response.json();
      total??=data.total;
      if(!Number.isSafeInteger(total)||total<0||total>50000||total!==data.total||
        !Array.isArray(data.items)||data.items.length>200||(!data.items.length&&total))throw Error();
      for(const item of data.items){
        const id=item.pxb_student_id;
        if(!(typeof id==='string'||Number.isSafeInteger(id))||typeof item.name!=='string'||
           String(item.pxb_root_company_id)!==config.companyId)throw Error();
        records.push([String(id),item.name,config.companyId]);
      }
      if(records.length>=total)break;
    }
    if(records.length!==total)throw Error();
  }catch{fail('通讯录拉取失败，请检查接口授权、企业 ID 和分页格式。未更改名单。',502);}
  const rows=validateRows(records,0,1,2,config.companyId);
  if(rows.size!==total)fail('通讯录分页中有重复学员，未更改名单',502);
  const actor=await authorize();
  if(actor.role!=='hr')fail('需要 HR 权限',403);
  return applyRows(db,config,actor,rows);
}
