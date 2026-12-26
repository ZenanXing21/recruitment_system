import test from 'node:test';
import assert from 'node:assert/strict';
import {cp,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {openDatabase} from '../src/db.js';
import {fixture} from './phase6-fixture.js';

test('stage 6 full fictional workflow: folder batch, scored records, outline, rounds, comparison, HR decision, restart and backup',async()=>{
 const f=await fixture();
 try{
  const {req,high,low,job,first,second}=f;
  const path='/api/applications/'+high.application_id;
  await req('/api/interviews/'+second.id,{status:'completed'},'PATCH');
  await req('/api/interviews/'+second.id+'/feedback',{rating:88,comment:'虚构复试证据',conclusion:'通过'},'POST',201);
  await req(path,{status:'offer'},'PATCH');
  assert.equal((await req('/api/overview')).pendingDecision,1);
  await req(path,{status:'待入职',note:'虚构 HR 确认录用'},'PATCH');
  const verify=async()=>{
   const apps=await req('/api/applications');
   const detail=await req('/api/jobs/'+job.id);
   const candidate=await req('/api/candidates/'+high.candidate_id);
   assert.deepEqual(apps.map(a=>a.score).sort((a,b)=>b-a),[95,60]);
   assert.equal(detail.hired_count,1);
   assert.equal(candidate.applications.find(a=>a.id===high.application_id).status,'待入职');
   assert.equal(apps.find(a=>a.id===low.application_id).status,'待筛选');
   assert.equal((await req(path)).history[0].note,'虚构 HR 确认录用');
   assert.equal((await req('/api/interviews?application_id='+high.application_id)).length,2);
   assert.equal((await req('/api/interviews/'+first.id)).feedback[0].rating,92);
   assert.equal((await req(path+'/outlines'))[0].id,f.outline.id);
   assert.equal((await req('/api/jobs/'+job.id+'/comparisons')).length,1);
   const original=await fetch(f.origin+'/api/resumes/'+high.resume.id+'/download');
   assert.equal(original.status,200);assert.match(await original.text(),/Figma/);
   assert.doesNotMatch(JSON.stringify(await req('/api/model/status')),/phase6-test-key/);
   assert.equal((await fetch(f.origin+'/data/model.env')).status,404);
   assert.equal(f.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
   assert.equal(f.db.prepare('PRAGMA foreign_key_check').all().length,0);
  };
  await verify();
  await f.stop();
  // Cold backup: copy only an isolated fictional data directory while stopped.
  const backup=join(f.dir,'backup');await cp(join(f.dir,'data'),backup,{recursive:true});
  const restored=openDatabase(join(backup,'recruitment.sqlite'));
  try{assert.equal(restored.prepare('SELECT status FROM applications WHERE id=?').get(high.application_id).status,'待入职');assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check,'ok');}finally{restored.close();}
  assert.match(await readFile(join(backup,'model.env'),'utf8'),/phase6-test-key/);
  await f.start();await verify();
 }finally{await f.cleanup();}
});
import {createBusiness} from '../public/business.js';

test('stage 6 render regression: score order, high-score entry, interview links, list/calendar and empty states',async()=>{
 const f=await fixture();
 const oldDocument=globalThis.document,oldLocation=globalThis.location;
 try{
  // Exercise the actual frontend template functions without a browser or live user data.
  globalThis.document={addEventListener(){}};
  globalThis.location={search:''};
  const business=createBusiness({panel:(title,html,actions='')=>'<section>'+title+actions+html+'</section>',empty:title=>'<div>'+title+'</div>',icon:()=>'',navigate:()=>{},refresh:()=>{}});
  const data={jobs:await f.req('/api/jobs'),candidates:await f.req('/api/candidates'),apps:await f.req('/api/applications'),interviews:await f.req('/api/interviews'),threshold:80,modelStatus:await f.req('/api/model/status')};
  business.set(data);
  location.search='?job_id='+f.job.id;
  const candidates=business.render('/candidates');
  assert.ok(candidates.indexOf('95 分')<candidates.indexOf('60 分'));
  assert.equal((candidates.match(/生成面试提纲/g)||[]).length,1);
  const board=business.render('/pipeline');
  assert.match(board,/data-drop-status="已约面"/);
  assert.match(board,/draggable="true"/);
  assert.equal((board.match(/生成面试提纲/g)||[]).length,1);
  location.search='?id='+f.second.id;
  const list=business.render('/interviews');
  assert.match(list,/interview-table/);
  assert.match(list,new RegExp('/jobs\\?id='+f.job.id));
  assert.match(list,new RegExp('/candidates\\?id='+f.high.candidate_id));
  assert.match(list,new RegExp('name="id" value="'+f.second.id+'"'));
  assert.match(list,/第 2 轮/);
  assert.doesNotMatch(list,/第 1 轮/);
  location.search='?view=calendar&month='+new Date(new Date(f.second.scheduled_at).getTime()+28800000).toISOString().slice(0,7);
  const calendar=business.render('/interviews');
  assert.match(calendar,/interview-calendar-scroll/);
  assert.match(calendar,/calendar-event/);
  assert.doesNotMatch(calendar,/calendar-cell muted/);
  location.search='?id=999999';
  assert.match(business.render('/interviews'),/暂无面试记录/);
  location.search='?view=calendar&month=2026-99';
  assert.doesNotMatch(business.render('/interviews'),/2026-99<\/b>/);
 }finally{globalThis.document=oldDocument;globalThis.location=oldLocation;await f.cleanup();}
});
