import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../src/server.js';
import {openDatabase} from '../src/db.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

async function fixture(t,owner='a'){
  let identity={organizationId:owner,userId:1};
  const {server,db}=createApp({owner,databasePath:':memory:',authenticate:()=>identity});
  db.exec(`INSERT INTO users VALUES(1,'HR',1),(2,'I',1),(3,'II',1),(4,'New',1);
    INSERT INTO memberships VALUES(1,'${owner}','hr',1),(2,'${owner}','interviewer',1),(3,'${owner}','interviewer',1);
    INSERT INTO jobs(id,title,jd,salary_range) VALUES(1,'Job-${owner}','Description','PRIVATE');
    INSERT INTO candidates(id,name,contact_json,resume_text) VALUES(1,'Candidate-${owner}','{"phone":"PRIVATE"}','PRIVATE');
    INSERT INTO applications(id,job_id,candidate_id,status) VALUES(1,1,1,'待沟通');`);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  async function request(path,status=200,body,method=body?'POST':'GET'){
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{method,
      headers:{'content-type':'application/json','x-user-id':'1','x-role':'hr','x-organization-id':'b'},
      body:JSON.stringify(body)});
    const data=await r.json();
    assert.equal(r.status,status,path+' '+JSON.stringify(data).slice(0,140));
    return data;
  }
  return {db,request,as:(id,org=owner)=>identity=id?{userId:id,organizationId:org}:null};
}

test('bound organization and external identity constraints survive repeated open',()=>{
  const dir=mkdtempSync(join(tmpdir(),'org-fixture-')),path=join(dir,'db');
  try{
    let db=openDatabase(path,'a');
    db.exec("INSERT INTO users VALUES(1,'New',1); INSERT INTO external_identities VALUES('p','issuer','sub',1)");
    assert.throws(()=>db.exec("INSERT INTO external_identities VALUES('p','issuer','sub',1)"));
    assert.throws(()=>db.exec("INSERT INTO memberships VALUES(1,'b','hr',1)"));
    assert.throws(()=>db.exec("INSERT INTO organizations VALUES('b','B',1)"));
    db.close();
    assert.throws(()=>openDatabase(path,'b'));
    db=openDatabase(path,'a');
    assert.equal(db.prepare('SELECT count(*) n FROM memberships').get().n,0);
    db.close();
    assert.throws(()=>createApp({mode:'development',developmentUser:1,databasePath:path}));
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('no identity, wrong organization, missing or disabled membership deny access',async t=>{
  const {db,request,as}=await fixture(t);
  as(null); await request('overview',401);
  as(4); await request('jobs',403);
  as(1,'b'); await request('candidates',403);
  as(1);
  for(const [table,key] of [['memberships','user_id=1'],['users','id=1'],['organizations','1']]){
    db.exec(`UPDATE ${table} SET enabled=0 WHERE ${key}`);
    await request('assistant/quick',403,{});
    db.exec(`UPDATE ${table} SET enabled=1 WHERE ${key}`);
  }
});

test('separate HR stores isolate same IDs, foreign file, batch and AI targets',async t=>{
  const a=await fixture(t), b=await fixture(t,'b');
  b.db.exec("INSERT INTO candidates(id,name) VALUES(72,'Only-B'); INSERT INTO resumes(id,original_name,stored_path) VALUES(72,'b.txt','b.txt')");
  assert.equal((await b.request('candidates/72')).name,'Only-B');
  assert.equal((await a.request('candidates/1')).name,'Candidate-a');
  assert.equal(JSON.stringify(await a.request('candidates?organization_id=b')).includes('Only-B'),false);
  for(const path of ['candidates/72','resumes/72/download','applications/72/evaluations'])await a.request(path,404);
  await a.request('jobs/72/ai-jd',404,{confirm_external:true});
  await a.request('resumes/folder/scan',403,{path:'other'});
  await a.request('resumes/72/auto',404,{job_id:1});
  const draft=await b.request('assistant/chat',200,{message:'/移动 #1 | 已约面'});
  const command={token:draft.preview.token,confirm:true};
  await a.request('assistant/confirm',404,command);
  await b.request('assistant/confirm',200,command);
  assert.equal((await a.request('applications/1')).status,'待沟通');
  await a.request('applications/72',404,{status:'一面'},'PATCH');
});

test('assignment grants minimal detail and own feedback only, reassignment revokes immediately',async t=>{
  const {db,as,request}=await fixture(t);
  const schedule={application_id:1,scheduled_at:'2027-01-01T08:00:00Z',interviewer:'Manual',notes:'PRIVATE',assigned_user_id:2};
  assert.equal((await request('interviewers')).length,2);
  await request('interviews',400,{...schedule,assigned_user_id:1});
  await request('interviews',201,schedule);
  await request('interviews',201,{...schedule,round:2,assigned_user_id:null});
  as(2);
  assert.equal((await request('interviews')).length,1);
  const detail=await request('interviews/1');
  assert.equal(detail.jd,'Description');
  assert.ok(!JSON.stringify(detail).includes('PRIVATE'));
  await request('interviews/2',404);
  for(const p of ['overview','jobs','candidates/1','resumes/1/download','model/status','applications/1','interviewers'])await request(p,403);
  for(const p of ['assistant/chat','interviews/1/summary','resumes/folder/import'])await request(p,403,{role:'hr'});
  await request('applications/1',403,{status:'offer'},'PATCH');
  const f=await request('interviews/1/feedback',201,{rating:75,comment:'ok',author_id:3});
  assert.equal(f.author_id,2);
  await request('feedback/1',200,{rating:80},'PATCH');
  as(1);await request('interviews/1',200,{assigned_user_id:3},'PATCH');
  as(2);await request('feedback/1',404,{rating:99},'PATCH');
  as(3);await request('feedback/1',404,{rating:99},'PATCH');
  assert.deepEqual(await request('interviews/1/feedback'),[]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM operation_log WHERE actor_id=2').get().n,2);
});

test('schema 6 rollback and retry preserve legacy interview names without granting access',()=>{
  const dir=mkdtempSync(join(tmpdir(),'legacy-')),path=join(dir,'legacy.db');
  try{
    let db=openDatabase(path);
    db.exec('ALTER TABLE evaluations DROP COLUMN score_metrics_json; DROP TABLE score_tasks; DROP TABLE identity_audit; DROP TABLE login_sessions; DROP TABLE pxb_candidates; DROP TABLE pxb_accounts;');
    db.exec(`DROP TRIGGER audit_interviews_INSERT; DROP TRIGGER audit_interviews_UPDATE;
      DROP TRIGGER audit_feedback_INSERT; DROP TRIGGER audit_feedback_UPDATE;
      DROP TABLE operation_log; DROP INDEX assigned_interviews;
      ALTER TABLE interviews DROP COLUMN assigned_user_id;
      ALTER TABLE interviews DROP COLUMN edited_by;
      ALTER TABLE feedback DROP COLUMN author_id;
      ALTER TABLE feedback DROP COLUMN edited_by;
      DROP TABLE external_identities; DROP TABLE memberships; DROP TABLE users; DROP TABLE organizations;
      INSERT INTO jobs(title) VALUES('Example'); INSERT INTO candidates(name) VALUES('Sample');
      INSERT INTO applications(job_id,candidate_id,status) VALUES(1,1,'待沟通');
      INSERT INTO interviews(application_id,round,scheduled_at,interviewer) VALUES(1,1,'2027-01-01','Manual');
      INSERT INTO feedback(interview_id,comment) VALUES(1,'legacy');
      PRAGMA user_version=6;`);
    db.close();
    let calls=0;
    assert.throws(()=>openDatabase(path,'internal',()=>{if(++calls===2)throw Error('reject');}),/reject/);
    assert.throws(()=>openDatabase(path,'other'),/Legacy/);
    db=openDatabase(path);
    assert.equal(db.prepare('SELECT interviewer FROM interviews').get().interviewer,'Manual');
    assert.equal(db.prepare('SELECT assigned_user_id FROM interviews').get().assigned_user_id,null);
    assert.equal(db.prepare('SELECT author_id FROM feedback').get().author_id,null);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
    db.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});
