import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openDatabase, transaction} from './db.js';
import {auditIdentity, pxbIssuer} from './pxb-auth.js';
import {storagePaths} from './storage-paths.js';

const memberQuery = `
  SELECT e.subject,p.student_id,p.company_id,u.name,u.enabled AS user_enabled,
    m.role,m.enabled AS member_enabled,u.id
  FROM external_identities e JOIN pxb_accounts p ON p.user_id=e.user_id
  JOIN users u ON u.id=p.user_id LEFT JOIN memberships m ON m.user_id=u.id
  WHERE e.provider='pxb' AND e.issuer=?`;

export function listPxbMembers(db, issuer = pxbIssuer) {
  return db.prepare(memberQuery+' ORDER BY u.id').all(issuer.replace(/\/$/,''));
}

export function configurePxbMember(db, {action, subject, role, issuer = pxbIssuer}) {
  if (!['grant','disable','revoke'].includes(action) || !subject ||
      (action === 'grant' ? !['hr','interviewer'].includes(role) : role !== undefined)) {
    throw Error('用法：list | grant <sub> <hr|interviewer> | disable <sub> | revoke <sub>');
  }
  return transaction(db, () => {
    const user=db.prepare(memberQuery+' AND e.subject=?').get(issuer.replace(/\/$/,''),subject);
    if (!user) throw Error('未找到该培训宝身份，请核对 sub 与首次登录记录');
    if (action === 'grant') {
      const {id:organizationId}=db.prepare('SELECT id FROM organizations').get();
      db.prepare('UPDATE users SET enabled=1 WHERE id=?').run(user.id);
      db.prepare(`
        INSERT INTO memberships(user_id,organization_id,role,enabled) VALUES (?,?,?,1)
        ON CONFLICT(user_id) DO UPDATE SET role=excluded.role,enabled=1
      `).run(user.id,organizationId,role);
    }
    if (action === 'disable') {
      db.prepare('UPDATE users SET enabled=0 WHERE id=?').run(user.id);
      db.prepare('UPDATE memberships SET enabled=0 WHERE user_id=?').run(user.id);
    }
    const {changes}=db.prepare('DELETE FROM login_sessions WHERE user_id=?').run(user.id);
    auditIdentity(db,user.id,action==='grant'?'grant_'+role:action);
    return {action,role,userId:user.id,revokedSessions:changes};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [action,subject,role,...extra]=process.argv.slice(2);
    if (!action || extra.length || action==='list'&&subject!==undefined) {
      throw Error('用法：list | grant <sub> <hr|interviewer> | disable <sub> | revoke <sub>');
    }
    const path=storagePaths(process.env.RECRUITMENT_DATA_DIR).database;
    if (!existsSync(path)) throw Error('找不到内部企业数据库');
    const db=openDatabase(path);
    try {
      if(action==='list')console.table(listPxbMembers(db));
      else console.log(configurePxbMember(db,{action,subject,role}));
    } finally {db.close();}
  } catch(error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
