import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../src/server.js';
import { DatabaseSync } from 'node:sqlite';

async function serve(databasePath=':memory:'){
  const app=createApp({mode:'personal',databasePath});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const base=`http://127.0.0.1:${app.server.address().port}`;
  return {app,async req(path,method='GET',body,headers={}){const res=await fetch(base+path,{method,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:res.status,data:await res.json()};},async close(){app.server.close();await once(app.server,'close');}};
}
const ok=(result,status=200)=>{assert.equal(result.status,status,JSON.stringify(result.data));return result.data;};
test('job and candidate CRUD, search, one person multiple jobs, validation, status history and restart',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'recruitment-phase2-'));const path=join(dir,'phase2.sqlite');let s=await serve(path);
 try{
  let result=await s.req('/api/jobs','POST',{title:'测试视觉设计师',criteria:[{name:'技能',weight:90}]});assert.equal(result.status,400);assert.match(result.data.error,/100/);
  const j1=ok(await s.req('/api/jobs','POST',{title:'测试视觉设计师',department:'设计',headcount:2,jd:'虚构 JD'}),201);
  const j2=ok(await s.req('/api/jobs','POST',{title:'测试产品经理',department:'产品',headcount:1}),201);
  assert.equal(j1.criteria.reduce((n,c)=>n+c.weight,0),100);
  const edited=ok(await s.req(`/api/jobs/${j1.id}`,'PATCH',{jd:'更新虚构 JD',criteria:[{name:'作品',weight:60},{name:'经验',weight:40}]}));assert.equal(edited.criteria_version,2);
  const c=ok(await s.req('/api/candidates','POST',{name:'虚构候选人A',contact:{phone:'000-0001',email:'test@example.invalid'},skills:['Figma'],resume_text:'测试文本'}),201);
  const cp=ok(await s.req(`/api/candidates/${c.id}`,'PATCH',{experience:'虚构项目经验'}));assert.equal(cp.resume_text,'测试文本');assert.equal(cp.experience,'虚构项目经验');
  assert.equal((await s.req('/api/candidates','POST',{name:'重复测试',contact:{phone:'0000001'}})).status,409);
  assert.equal((await s.req('/api/candidates?q=Figma')).data.length,1);
  const a1=ok(await s.req('/api/applications','POST',{candidate_id:c.id,job_id:j1.id}),201);
  const a2=ok(await s.req('/api/applications','POST',{candidate_id:c.id,job_id:j2.id}),201);
  assert.equal((await s.req('/api/applications','POST',{candidate_id:c.id,job_id:j1.id})).status,409);
  assert.equal((await s.req(`/api/applications/${a1.id}`,'PATCH',{status:'错误状态'})).status,400);
  assert.equal((await s.req(`/api/applications/${a1.id}`,'PATCH',{status:'确认录用'})).status,400);
  ok(await s.req(`/api/applications/${a1.id}`,'PATCH',{status:'待沟通',note:'测试推进'}));
  assert.equal(ok(await s.req(`/api/applications/${a2.id}`)).status,'待筛选');
  const history=ok(await s.req(`/api/applications/${a1.id}/history`));assert.equal(history.length,2);assert.equal(history[0].note,'测试推进');
  const detail=ok(await s.req(`/api/jobs/${j1.id}`));assert.equal(detail.candidate_count,1);assert.equal(detail.applications[0].candidate_id,c.id);
  assert.equal(ok(await s.req(`/api/candidates?job_id=${j2.id}&status=${encodeURIComponent('待筛选')}`)).length,1);
  assert.equal(ok(await s.req(`/api/candidates?job_id=${j1.id}&status=${encodeURIComponent('待筛选')}`)).length,0);
  assert.equal(ok(await s.req(`/api/applications?job_id=${j2.id}`)).length,1);
  ok(await s.req(`/api/jobs/${j1.id}`,'PATCH',{status:'closed'}));assert.equal(ok(await s.req(`/api/jobs/${j1.id}`)).applications.length,1);
  assert.equal((await s.req('/api/applications','POST',{candidate_id:c.id,job_id:j1.id})).status,409);
  assert.equal((await s.req(`/api/jobs/${j1.id}`,'DELETE')).status,409);assert.equal((await s.req(`/api/candidates/${c.id}`,'DELETE')).status,409);
  ok(await s.req(`/api/jobs/${j1.id}`,'PATCH',{status:'open'}));
  ok(await s.req(`/api/applications/${a1.id}`,'DELETE'));assert.equal(ok(await s.req(`/api/jobs/${j1.id}`)).candidate_count,0);
  assert.equal(ok(await s.req('/api/overview')).statuses['待沟通'],0);
  const restored=ok(await s.req('/api/applications','POST',{candidate_id:c.id,job_id:j1.id}));assert.equal(restored.id,a1.id);assert.equal(restored.status,'待沟通');
  assert.equal(ok(await s.req(`/api/applications/${a1.id}/history`)).length,4);
  const spare=ok(await s.req('/api/jobs','POST',{title:'孤立测试岗位'}),201);ok(await s.req(`/api/jobs/${spare.id}`,'DELETE'));assert.equal((await s.req(`/api/jobs/${spare.id}`)).status,404);
  const spareC=ok(await s.req('/api/candidates','POST',{name:'孤立测试人选'}),201);ok(await s.req(`/api/candidates/${spareC.id}`,'DELETE'));
  assert.equal(ok(await s.req('/api/overview')).candidates,1);
  assert.equal(ok(await s.req('/api/overview')).recentActivity[0].note,'恢复应聘记录');
  assert.equal((await s.req('/api/jobs','POST',{title:'跨站测试'},{Origin:'https://example.invalid'})).status,403);
  await s.close();s=await serve(path);
  assert.equal(ok(await s.req(`/api/candidates/${c.id}`)).applications.length,2);
  assert.equal(ok(await s.req(`/api/applications/${a1.id}`)).history.length,4);
  assert.equal(ok(await s.req('/api/overview')).openJobs,2);
 }finally{await s.close();await rm(dir,{recursive:true,force:true});}
});
test('phase 1 data remains intact when existing schema migrates',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'recruitment-migration-'));const path=join(dir,'migration.sqlite');let s;
 try{const db=new DatabaseSync(path);db.exec("CREATE TABLE candidates(id INTEGER PRIMARY KEY, name TEXT NOT NULL); CREATE TABLE applications(id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL, candidate_id INTEGER NOT NULL, resume_id INTEGER, status TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP); CREATE TABLE resumes(id INTEGER PRIMARY KEY,candidate_id INTEGER); CREATE TABLE evaluations(id INTEGER PRIMARY KEY); CREATE TABLE jobs(id INTEGER PRIMARY KEY); CREATE TABLE interview_outlines(id INTEGER PRIMARY KEY,application_id INTEGER); CREATE TABLE interviews(id INTEGER PRIMARY KEY,application_id INTEGER,round INTEGER); CREATE TABLE feedback(id INTEGER PRIMARY KEY,interview_id INTEGER); INSERT INTO candidates VALUES (1,'虚构原有候选人'); INSERT INTO jobs VALUES(1); INSERT INTO applications(id,job_id,candidate_id,status) VALUES (1,1,1,'待筛选'); PRAGMA user_version=1");db.close();s=await serve(path);assert.equal(s.app.db.prepare('SELECT resume_text FROM candidates').get().resume_text,'');assert.equal(s.app.db.prepare('SELECT archived_at FROM applications').get().archived_at,null);assert.equal(s.app.db.prepare('SELECT name FROM candidates').get().name,'虚构原有候选人');}
 finally{if(s)await s.close();await rm(dir,{recursive:true,force:true});}
});

