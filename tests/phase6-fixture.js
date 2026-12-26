import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../src/server.js';

// Purely fictional fixtures; all model traffic is intercepted, never reaches a provider.
export async function fixture(port=0){
 const dir=await mkdtemp(join(tmpdir(),'recruitment-phase6-'));
 const databasePath=join(dir,'data','recruitment.sqlite');
 const sources=join(dir,'sources');
 await mkdir(sources,{recursive:true});
 const modelOptions={env:{},fetcher:async(url,opts)=>{
  assert.equal(url,'https://example.invalid/v1/chat/completions');
  const d=JSON.parse(JSON.parse(opts.body).messages[1].content);
  let output;
  if(d.candidates)output={candidates:d.candidates.map(c=>({application_id:c.application_id,strengths:[],risks:[],verification:['人工核实'],evidence:[]})),recommendation:'虚构测试：HR 人工决策'};
  else if(d.filename)output={name:d.resume_text.match(/姓名：([^\n]+)/)?.[1],contact:{},education:'',experience:'Figma',skills:['Figma']};
  else if(d.resume_text&&Object.hasOwn(d,'assessment'))output={questions:[{question:'请说明 Figma 项目',purpose:'核实经验',rubric:'具体证据'}]};
  else if(d.criteria&&d.resume_text)output={dimensions:d.criteria.map(c=>({name:c.name,score_percent:d.resume_text.includes('高级')?95:60,evidence:['Figma'],reason:'虚构测试'})),reasoning:'虚构测试',risks:[],verification:[]};
  else output={summary:'虚构反馈摘要',strengths:[],risks:[],verification:[]};
  return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(output)}}]}),{status:200});
 }};
 let app,origin;
 async function start(){app=createApp({mode:'personal',databasePath,modelOptions});app.server.listen(port,'127.0.0.1');await once(app.server,'listening');origin='http://127.0.0.1:'+app.server.address().port;}
 async function stop(){if(app?.server.listening){app.server.close();await once(app.server,'close');}}
 async function req(path,body,method=body===undefined?'GET':'POST',expected=200){
  const response=await fetch(origin+path,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  const data=await response.json();assert.equal(response.status,expected,JSON.stringify(data));return data;
 }
 async function cleanup(){await stop();await rm(dir,{recursive:true,force:true});}
 try{
  await mkdir(join(dir,'data'));
  await start();
  const job=await req('/api/jobs',{title:'虚构测试设计岗位 — 超长岗位名称用于检查表格及日历布局',jd:'Figma\n'+('虚构项目职责描述。'.repeat(120)),criteria:[{name:'技能',weight:100}]},'POST',201);
  await req('/api/model/settings',{baseURL:'https://example.invalid/v1',model:'fixture-only',apiKey:'phase6-test-key'});
  const files=[['虚构低分乙','基础'],['虚构高分甲—长姓名ABCDEFGHIJKLMN','高级']];
  for(const [name,level] of files)await writeFile(join(sources,'【'+job.title+'】'+name+'.txt'),'姓名：'+name+'\n技能：Figma\n经历：'+level);
  // Folder import is the actual folder scanner and per-file import used by the UI.
  const scan=await req('/api/resumes/folder/scan',{path:sources});
  assert.equal(scan.files.length,2);
  const imported=[];
  for(const file of scan.files)imported.push(await req('/api/resumes/folder/import',{scan_id:scan.scan_id,relative_path:file.relative_path,confirm_external:true}));
  const scores=imported.map(x=>x.score).sort((a,b)=>b-a);assert.deepEqual(scores,[95,60]);
  const high=imported.find(x=>x.score===95),low=imported.find(x=>x.score===60);
  const path='/api/applications/'+high.application_id;
  const draft=await req(path+'/outlines/generate',{confirm_external:true});
  assert.equal((await req(path+'/outlines')).length,0);
  const outline=await req(path+'/outlines',draft,'POST',201);
  await req(path,{status:'待沟通'},'PATCH');
  const date=new Date(Date.now()+86400000).toISOString();
  const schedule={application_id:high.application_id,outline_id:outline.id,round:1,scheduled_at:date,duration_minutes:45,interviewer:'虚构面试官 — 长名称用于测试',method:'视频面试',advance:true};
  const first=await req('/api/interviews',schedule,'POST',201);
  await req('/api/interviews',schedule,'POST',409);
  await req('/api/interviews/'+first.id,{status:'completed'},'PATCH');
  await req('/api/interviews/'+first.id+'/feedback',{rating:92,comment:'虚构 Figma 项目证据',conclusion:'通过'},'POST',201);
  const second=await req('/api/interviews',{...schedule,round:2,scheduled_at:new Date(Date.now()+2*86400000).toISOString(),advance:false},'POST',201);
  const summary=await req('/api/interviews/'+first.id+'/summary',{confirm_external:true},'POST',201);
  assert.ok(summary.id);
  const comparison=await req('/api/jobs/'+job.id+'/comparisons',{application_ids:[high.application_id,low.application_id]});
  assert.equal(comparison.rows[0].average_rating,92);assert.equal(comparison.rows[1].average_rating,null);
  await req('/api/jobs/'+job.id+'/comparisons/generate',{application_ids:[high.application_id,low.application_id],confirm_external:true},'POST',201);
  return {dir,databasePath,sources,job,high,low,first,second,outline,req,start,stop,cleanup,get origin(){return origin},get db(){return app.db}};
 }catch(e){await cleanup();throw e;}
}

if(process.argv.includes('--preview')){
 const f=await fixture(18766);
 console.log('FICTIONAL UI fixture: '+f.origin);
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>f.cleanup());
}
