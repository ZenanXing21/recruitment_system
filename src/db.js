import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const OLD_STATUS = ['待筛选','待沟通','待面试','面试中','待录用决策','确认录用','不合适','候选人放弃','暂缓推进'];
export const STATUS = ['待筛选','待沟通','已约面','一面','二面','三面','offer','待入职','不合适','暂缓'];
// One organization per SQLite database. All local keys inherit this binding.
const enterpriseSchema = `
 CREATE TABLE organizations(id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN(0,1)));
 CREATE UNIQUE INDEX single_owner ON organizations((1));
 CREATE TRIGGER fixed_owner BEFORE UPDATE OF id ON organizations BEGIN SELECT RAISE(ABORT,'fixed owner'); END;
 CREATE TRIGGER keep_owner BEFORE DELETE ON organizations BEGIN SELECT RAISE(ABORT,'fixed owner'); END;
 CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN(0,1)));
 CREATE TABLE memberships(user_id INTEGER PRIMARY KEY REFERENCES users, organization_id TEXT NOT NULL REFERENCES organizations,
   role TEXT NOT NULL CHECK(role IN('hr','interviewer')), enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN(0,1)));
 CREATE TABLE external_identities(provider TEXT NOT NULL,issuer TEXT NOT NULL,subject TEXT NOT NULL,
   user_id INTEGER NOT NULL REFERENCES users CHECK(user_id>0),PRIMARY KEY(provider,issuer,subject));
 ALTER TABLE interviews ADD COLUMN assigned_user_id INTEGER REFERENCES memberships(user_id);
 ALTER TABLE interviews ADD COLUMN edited_by INTEGER REFERENCES memberships(user_id);
 CREATE INDEX assigned_interviews ON interviews(assigned_user_id);
 ALTER TABLE feedback ADD COLUMN author_id INTEGER REFERENCES memberships(user_id);
 ALTER TABLE feedback ADD COLUMN edited_by INTEGER REFERENCES memberships(user_id);
 CREATE TABLE operation_log(id INTEGER PRIMARY KEY, actor_id INTEGER REFERENCES memberships(user_id),
   resource TEXT NOT NULL,resource_id INTEGER NOT NULL,action TEXT NOT NULL,assigned_user_id INTEGER,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
 ` + ['interviews','feedback'].flatMap(table=>['INSERT','UPDATE'].map(action=>`
 CREATE TRIGGER audit_${table}_${action} AFTER ${action} ON ${table} BEGIN
 INSERT INTO operation_log(actor_id,resource,resource_id,action,assigned_user_id)
 VALUES(NEW.edited_by,'${table}',NEW.id,'${action}',${table==='interviews'?'NEW.assigned_user_id':'NULL'}); END;`)).join('');

const migrations = [
  `CREATE TABLE jobs (
    id INTEGER PRIMARY KEY, title TEXT NOT NULL, department TEXT NOT NULL DEFAULT '', headcount INTEGER NOT NULL DEFAULT 1 CHECK(headcount>0), salary_range TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '', jd TEXT NOT NULL DEFAULT '', criteria_json TEXT NOT NULL DEFAULT '[]', criteria_version INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE candidates (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, contact_json TEXT NOT NULL DEFAULT '{}', education TEXT NOT NULL DEFAULT '', experience TEXT NOT NULL DEFAULT '', skills_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE resumes (
    id INTEGER PRIMARY KEY, candidate_id INTEGER REFERENCES candidates(id), original_name TEXT NOT NULL, stored_path TEXT NOT NULL UNIQUE, sha256 TEXT, mime_type TEXT, parse_status TEXT NOT NULL DEFAULT 'pending', extracted_text TEXT, structured_json TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE applications (
    id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id), candidate_id INTEGER NOT NULL REFERENCES candidates(id), resume_id INTEGER REFERENCES resumes(id), status TEXT NOT NULL DEFAULT '待筛选' CHECK(status IN ( ${OLD_STATUS.map(s=>`'${s}'`).join(',')})), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(job_id,candidate_id)
  );
  CREATE TABLE evaluations (
    id INTEGER PRIMARY KEY, application_id INTEGER NOT NULL REFERENCES applications(id), total_score REAL CHECK(total_score BETWEEN 0 AND 100), dimensions_json TEXT NOT NULL DEFAULT '[]', evidence_json TEXT NOT NULL DEFAULT '[]', reasoning TEXT, risks_json TEXT, verification_json TEXT, jd_version INTEGER NOT NULL, resume_id INTEGER REFERENCES resumes(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE interview_outlines (id INTEGER PRIMARY KEY, application_id INTEGER NOT NULL REFERENCES applications(id), evaluation_id INTEGER REFERENCES evaluations(id), content_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE interviews (id INTEGER PRIMARY KEY, application_id INTEGER NOT NULL REFERENCES applications(id), outline_id INTEGER REFERENCES interview_outlines(id), round INTEGER NOT NULL CHECK(round>0), scheduled_at TEXT NOT NULL, interviewer TEXT, method TEXT, status TEXT NOT NULL DEFAULT 'scheduled', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE feedback (id INTEGER PRIMARY KEY, interview_id INTEGER NOT NULL REFERENCES interviews(id), rating REAL, comment TEXT NOT NULL DEFAULT '', conclusion TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE communication_logs (id INTEGER PRIMARY KEY, application_id INTEGER NOT NULL REFERENCES applications(id), content TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE status_history (id INTEGER PRIMARY KEY, application_id INTEGER NOT NULL REFERENCES applications(id), from_status TEXT, to_status TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  INSERT INTO settings VALUES ('high_score_threshold','80');
  CREATE INDEX applications_job_status ON applications(job_id,status);
  CREATE INDEX applications_candidate ON applications(candidate_id);
  CREATE INDEX evaluations_application ON evaluations(application_id,created_at);
  CREATE INDEX interviews_schedule ON interviews(scheduled_at);
  CREATE INDEX resumes_hash ON resumes(sha256);`,
  `ALTER TABLE candidates ADD COLUMN resume_text TEXT NOT NULL DEFAULT '';
   ALTER TABLE applications ADD COLUMN archived_at TEXT;
   CREATE INDEX applications_archived ON applications(archived_at);`,
  `ALTER TABLE resumes ADD COLUMN parse_error TEXT;
   ALTER TABLE resumes ADD COLUMN target_job_id INTEGER REFERENCES jobs(id);
   ALTER TABLE resumes ADD COLUMN confirmed_at TEXT;
   ALTER TABLE resumes ADD COLUMN text_version INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE candidates ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE evaluations ADD COLUMN candidate_revision INTEGER;
   ALTER TABLE evaluations ADD COLUMN resume_version INTEGER;
   ALTER TABLE evaluations ADD COLUMN model TEXT;
   CREATE INDEX resumes_candidate ON resumes(candidate_id);`,
  `ALTER TABLE interview_outlines ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
   ALTER TABLE interview_outlines ADD COLUMN model TEXT;
   ALTER TABLE interviews ADD COLUMN duration_minutes INTEGER NOT NULL DEFAULT 30;
   ALTER TABLE interviews ADD COLUMN notes TEXT NOT NULL DEFAULT '';
   ALTER TABLE interviews ADD COLUMN updated_at TEXT;
   ALTER TABLE feedback ADD COLUMN updated_at TEXT;
   CREATE TABLE interview_summaries (id INTEGER PRIMARY KEY, interview_id INTEGER NOT NULL REFERENCES interviews(id), content_json TEXT NOT NULL, model TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
   CREATE TABLE candidate_comparisons (id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id), application_ids_json TEXT NOT NULL, content_json TEXT NOT NULL, model TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
   CREATE INDEX outlines_application ON interview_outlines(application_id,id);
   CREATE INDEX interviews_application ON interviews(application_id,round);
   CREATE INDEX feedback_interview ON feedback(interview_id,id);`,
  `CREATE TABLE applications_new (id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id), candidate_id INTEGER NOT NULL REFERENCES candidates(id), resume_id INTEGER REFERENCES resumes(id), status TEXT NOT NULL DEFAULT '待筛选' CHECK(status IN (${STATUS.map(s=>`'${s}'`).join(',')})), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, archived_at TEXT, UNIQUE(job_id,candidate_id));
   INSERT INTO applications_new SELECT id,job_id,candidate_id,resume_id,CASE status WHEN '待面试' THEN '已约面' WHEN '面试中' THEN '一面' WHEN '待录用决策' THEN '三面' WHEN '确认录用' THEN '待入职' WHEN '候选人放弃' THEN '不合适' WHEN '暂缓推进' THEN '暂缓' ELSE status END,created_at,updated_at,archived_at FROM applications;
   DROP TABLE applications; ALTER TABLE applications_new RENAME TO applications;
   CREATE INDEX applications_job_status ON applications(job_id,status); CREATE INDEX applications_candidate ON applications(candidate_id); CREATE INDEX applications_archived ON applications(archived_at);`,
  `ALTER TABLE resumes ADD COLUMN document_kind TEXT NOT NULL DEFAULT 'resume' CHECK(document_kind IN ('resume','portfolio','combined'));
   ALTER TABLE resumes ADD COLUMN portfolio_text TEXT NOT NULL DEFAULT '';
   CREATE INDEX resumes_document_kind ON resumes(candidate_id,document_kind);`,
  enterpriseSchema,
  `CREATE TABLE pxb_accounts (
    user_id INTEGER PRIMARY KEY REFERENCES users CHECK(user_id>0),
    company_id TEXT NOT NULL, student_id TEXT NOT NULL, UNIQUE(company_id,student_id)
   );
   CREATE TABLE login_sessions (
    token_hash TEXT PRIMARY KEY NOT NULL, user_id INTEGER NOT NULL REFERENCES pxb_accounts(user_id),
    expires_at INTEGER NOT NULL
   );
   CREATE INDEX login_sessions_user ON login_sessions(user_id);
   CREATE INDEX login_sessions_expiry ON login_sessions(expires_at);
   CREATE TABLE identity_audit (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES pxb_accounts(user_id),
    action TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
   );`,
  `CREATE TABLE score_tasks (
    id INTEGER PRIMARY KEY, batch_id TEXT NOT NULL,
    author_id INTEGER NOT NULL REFERENCES memberships(user_id),
    application_id INTEGER NOT NULL REFERENCES applications(id),
    source_version TEXT NOT NULL, base_url TEXT NOT NULL, model TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','running','success','pending','failed','skipped')),
    error TEXT, lease_until INTEGER, created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    finished_at INTEGER
   );
   CREATE INDEX score_tasks_author ON score_tasks(author_id,application_id,id);
   CREATE INDEX score_tasks_state ON score_tasks(state,id);
   CREATE UNIQUE INDEX active_application_score ON score_tasks(application_id) WHERE state IN ('queued','running');`,
  `ALTER TABLE evaluations ADD COLUMN score_metrics_json TEXT;
   ALTER TABLE score_tasks ADD COLUMN score_metrics_json TEXT;`,
  `CREATE TABLE pxb_candidates (
    user_id INTEGER PRIMARY KEY REFERENCES pxb_accounts(user_id),
    candidate_id INTEGER NOT NULL UNIQUE REFERENCES candidates(id) ON DELETE CASCADE
  );`
];

export function transaction(db, write) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = write();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openDatabase(file = resolve('data/recruitment.sqlite'), owner='internal',verifyMigration) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
    let version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > migrations.length) throw new Error('Database schema is newer than this application');
    if(version>0 && version<7 && owner!=='internal') throw Error('Legacy owner must be internal');
    while (version < migrations.length) {
      if(version===4)db.exec('PRAGMA foreign_keys=OFF');
      db.exec('BEGIN IMMEDIATE');
      try {
        // Another local process may have upgraded the database while we waited.
        const current=db.prepare('PRAGMA user_version').get().user_version;
        if(current!==version){
          if(current>migrations.length)throw Error('Database schema is newer than this application');
          db.exec('ROLLBACK; PRAGMA foreign_keys=ON;');
          version=current;
          continue;
        }
        if(version===6)verifyMigration?.(db);
        db.exec(migrations[version]);
        if(version===6){
          db.prepare('INSERT INTO organizations(id,name) VALUES (?,?)').run(owner,owner==='internal'?'内部企业':owner);
          if(owner==='internal')db.exec("INSERT INTO users VALUES(-1,'本地个人',1); INSERT INTO memberships VALUES(-1,'internal','hr',1)");
          verifyMigration?.(db);
          if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
        }
        if(version===4 && db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Migration foreign key check failed');
        db.exec(`PRAGMA user_version=${version+1}; COMMIT;`);
        if(version===4)db.exec('PRAGMA foreign_keys=ON');
        version++;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
    if(db.prepare('SELECT id FROM organizations').get()?.id!==owner)throw Error('Organization mismatch');
    return db;
  } catch (error) { db.close(); throw error; }
}

export function getOverview(db) {
  return { openJobs: db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status='open'").get().n,
    candidates: db.prepare('SELECT COUNT(*) AS n FROM candidates').get().n, pendingJd: db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status='open' AND trim(jd)=''").get().n,
    screening: db.prepare("SELECT COUNT(*) AS n FROM applications WHERE status='待筛选' AND archived_at IS NULL").get().n,
    interviewing: db.prepare("SELECT COUNT(*) AS n FROM applications WHERE status='已约面' AND archived_at IS NULL").get().n,
    statuses: Object.fromEntries(STATUS.map(s=>[s, db.prepare('SELECT COUNT(*) AS n FROM applications WHERE status=? AND archived_at IS NULL').get(s).n])),
    recentActivity: db.prepare(`SELECT h.id,h.from_status,h.to_status,h.note,h.created_at,a.candidate_id,a.job_id,c.name AS candidate_name,j.title AS job_title FROM status_history h JOIN applications a ON a.id=h.application_id JOIN candidates c ON c.id=a.candidate_id JOIN jobs j ON j.id=a.job_id ORDER BY h.id DESC LIMIT 8`).all(),
    recentInterviews: db.prepare(`SELECT i.id,i.application_id,i.round,i.scheduled_at,i.interviewer,i.method,i.status,c.name AS candidate_name,j.title AS job_title FROM interviews i JOIN applications a ON a.id=i.application_id JOIN candidates c ON c.id=a.candidate_id JOIN jobs j ON j.id=a.job_id WHERE i.status='scheduled' AND a.archived_at IS NULL ORDER BY i.scheduled_at LIMIT 6`).all(),
    pendingFeedback: db.prepare("SELECT COUNT(*) AS n FROM interviews i JOIN applications a ON a.id=i.application_id WHERE i.status='completed' AND a.archived_at IS NULL AND NOT EXISTS(SELECT 1 FROM feedback f WHERE f.interview_id=i.id)").get().n,
    pendingDecision: db.prepare("SELECT COUNT(*) AS n FROM applications WHERE status='offer' AND archived_at IS NULL").get().n };
}
