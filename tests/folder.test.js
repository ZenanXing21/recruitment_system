import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../src/server.js';
import {roleFromFilename} from '../src/folder-import.js';

test('folder role parsing, automatic classification, creation, dedup and deferred scoring',async()=>{
 assert.deepEqual(roleFromFilename('【台繁LQA-游戏_上海 12-24K】徐波涛 3年.pdf'),{title:'台繁LQA-游戏',location:'上海',salary_range:'12-24K'});
 const root=await mkdtemp(join(tmpdir(),'folder-resume-test-'));
 let structureCalls=0,scoreCalls=0;
 const fetcher=async(_,opts)=>{
  const input=JSON.parse(JSON.parse(opts.body).messages[1].content);let output;
  if(input.criteria){scoreCalls++;output={total_score:100,dimensions:input.criteria.map(r=>({name:r.name,score_percent:100,evidence:['Figma'],reason:'测试'})),reasoning:'测试',risks:[],verification:[]};}
  else{structureCalls++;output={name:input.resume_text.match(/姓名：([^\n]+)/)?.[1]||'',contact:{},education:'',experience:'',skills:['Figma']};}
  return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(output)}}]}),{status:200,headers:{'Content-Type':'application/json'}});
 };
 const {server,db}=createApp({mode:'personal',databasePath:':memory:',modelOptions:{env:{},fetcher}});server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port;
 async function req(p,body,method=body===undefined?'GET':'POST',expected=200){const res=await fetch(origin+p,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});const data=await res.json();assert.equal(res.status,expected,JSON.stringify(data));return data;}
 try{
  await mkdir(join(root,'sub'));
  const files=[['【UI设计师-国风游戏_北京 20-28K】测试甲 3年.txt','姓名：测试甲\n技能：Figma'],['sub/【台繁LQA-游戏_上海 12-24K】测试乙 2年.txt','姓名：测试乙\n技能：Figma'],['sub/【台繁LQA-游戏_上海 12-24K】测试丙 1年.txt','姓名：测试丙\n技能：Figma'],['未知岗位.txt','姓名：测试丁\n技能：Figma'],['【损坏岗位】坏人选.pdf','broken PDF'],['ignore.png','not a resume']];
  for(const [name,contents] of files)await writeFile(join(root,name),contents);
  const job=await req('/api/jobs',{title:'UI设计师',jd:'Figma',criteria:[{name:'核心技能',weight:100}]},'POST',201);
  await req('/api/model/settings',{baseURL:'https://example.invalid/v1',model:'fake-model',apiKey:'fake-key'});
  await req('/api/resumes/folder/scan',{path:'relative'},'POST',400);
  const scan=await req('/api/resumes/folder/scan',{path:root});assert.equal(scan.files.length,5);
  assert.equal((await req('/api/resumes/folder/settings')).path,scan.path);
  await req('/api/resumes/folder/import',{scan_id:scan.scan_id,relative_path:'../outside.txt'},'POST',400);
  const result=[];
  for(const f of scan.files)result.push(await req('/api/resumes/folder/import',{scan_id:scan.scan_id,relative_path:f.relative_path,confirm_external:true}));
  assert.equal(result.filter(r=>r.failed).length,1);
  assert.equal(result.filter(r=>r.new_job).length,1);
  assert.equal(result.filter(r=>r.needs_jd).length,2);
  assert.equal(result.find(r=>r.job_id===job.id).score,100);
  assert.equal(result.filter(r=>!r.job_id&&!r.failed).length,1);
  let jobs=await req('/api/jobs');assert.equal(jobs.length,2);
  const created=jobs.find(j=>j.id!==job.id);assert.equal(created.title,'台繁LQA-游戏');assert.equal(created.location,'上海');assert.equal(created.salary_range,'12-24K');assert.equal(created.jd,'');
  assert.equal(structureCalls,4);assert.equal(scoreCalls,1);
  assert.equal((await req('/api/overview')).pendingJd,1);
  assert.equal((await req('/api/overview')).candidates,4);
  assert.equal((await req('/api/applications')).length,3);
  const second=await req('/api/resumes/folder/scan',{path:root});
  for(const f of second.files)await req('/api/resumes/folder/import',{scan_id:second.scan_id,relative_path:f.relative_path,confirm_external:true});
  assert.equal(structureCalls,4);assert.equal(scoreCalls,1);
  assert.equal((await req('/api/overview')).candidates,4);
  assert.equal((await req('/api/jobs')).length,2);
  assert.equal((await req('/api/resumes')).length,5);
  await req('/api/jobs/'+created.id,{jd:'Figma'},'PATCH');
  for(const a of (await req('/api/jobs/'+created.id)).applications)await req('/api/applications/'+a.id+'/evaluations',{confirm_external:true},'POST',201);
  assert.equal(scoreCalls,3);assert.equal((await req('/api/overview')).pendingJd,0);
  for(const [name,contents] of files)assert.equal(await readFile(join(root,name),'utf8'),contents);
 }finally{server.close();await once(server,'close');await rm(root,{recursive:true,force:true});}
});
