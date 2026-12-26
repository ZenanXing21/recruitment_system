import test from 'node:test';import assert from 'node:assert/strict';import {once} from 'node:events';import {createApp} from '../src/server.js';import {STATUS} from '../src/db.js';
test('auto-import resumes, duplicate continuation, filename job matching, automatic scoring and status selection',async()=>{
 let calls=0;const fetcher=async(url,opts)=>{calls++;const {messages}=JSON.parse(opts.body),d=JSON.parse(messages[1].content);let out;if(d.filename)out={name:'测试候选人',contact:{phone:'',email:'',other:''},education:'学历原文',experience:'Figma',skills:['Figma']};else out={total_score:100,dimensions:d.criteria.map(r=>({name:r.name,score_percent:100,evidence:['Figma'],reason:'证据'})),reasoning:'匹配',risks:[],verification:[]};return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(out)}}]}),{status:200,headers:{'Content-Type':'application/json'}});};
 const {server,db}=createApp({mode:'personal',databasePath:':memory:',modelOptions:{env:{},fetcher}});server.listen(0,'127.0.0.1');await once(server,'listening');const root='http://127.0.0.1:'+server.address().port;
 const req=async(path,method='GET',body,status=200)=>{const r=await fetch(root+path,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});const d=await r.json();assert.equal(r.status,status,JSON.stringify(d));return d;};
 try{
 await req('/api/model/settings','POST',{baseURL:'https://example.invalid/v1',model:'mock',apiKey:'test'});
 const j=await req('/api/jobs','POST',{title:'UI设计师',jd:'Figma',criteria:[{name:'核心技能',weight:100}]},201);
 const file={filename:'【UI设计师-国风游戏_北京 20-28K】测试候选人 8年.txt',base64:Buffer.from('姓名：测试候选人\n学历原文\nFigma').toString('base64')};
 const first=await req('/api/resumes','POST',file,201);assert.equal(first.resume.target_job_id,j.id);
 const dup=await req('/api/resumes','POST',file);assert.equal(dup.duplicate,true);
 const endpoint='/api/resumes/'+dup.resume.id+'/auto';
 assert.equal(calls,0);
 const result=await req(endpoint,'POST',{confirm_external:true});assert.equal(result.score,100);assert.equal(result.job_title,j.title);assert.equal(calls,2);
 const repeated=await req(endpoint,'POST',{confirm_external:true});assert.equal(repeated.candidate_id,result.candidate_id);assert.equal(repeated.application_id,result.application_id);assert.equal(calls,2);
 assert.equal((await req('/api/candidates')).length,1);
 for(const status of STATUS.slice(1)){const app=await req('/api/applications/'+result.application_id,'PATCH',{status});assert.equal(app.status,status);}
 await req('/api/applications/'+result.application_id,'PATCH',{status:'一面'});
 const unmatched=await req('/api/resumes','POST',{filename:'【其他岗位】测试候选人.txt',base64:Buffer.from('姓名：测试候选人\nFigma\n不同文件').toString('base64')},201);assert.equal(unmatched.resume.target_job_id,null);
 const unknown=await req('/api/resumes/'+unmatched.resume.id+'/auto','POST',{confirm_external:true});assert.equal(unknown.application_id,null);
 const offline=await req('/api/resumes','POST',{filename:'【UI设计师】本地测试人选 2年.txt',base64:Buffer.from('技能：Figma\n本地导入').toString('base64')},201);const before=calls;const local=await req('/api/resumes/'+offline.resume.id+'/auto','POST',{confirm_external:false});assert.ok(local.candidate_id);assert.ok(local.application_id);assert.equal(local.score,null);assert.equal(calls,before);assert.equal((await req('/api/candidates/'+local.candidate_id)).name,'本地测试人选');
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
 }finally{server.close();await once(server,'close');}
});
test('model failure does not block local candidate import, saved key remains hidden, test endpoint diagnoses failure',async()=>{
 let fail=true,calls=0;
 const fetcher=async(url,opts)=>{calls++;assert.equal(opts.headers.Authorization,'Bearer test-key');assert.equal(JSON.parse(opts.body).model,'deepseek-flash');if(fail)throw Object.assign(new Error('network'),{cause:{code:'ENOTFOUND'}});return new Response(JSON.stringify({choices:[{message:{content:'{"ok":true}'}}]}),{status:200});};
 const {server}=createApp({mode:'personal',databasePath:':memory:',modelOptions:{env:{},fetcher}});server.listen(0,'127.0.0.1');await once(server,'listening');const root='http://127.0.0.1:'+server.address().port;
 const req=async(path,method='GET',body,status=200)=>{const r=await fetch(root+path,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});const d=await r.json();assert.equal(r.status,status,JSON.stringify(d));return d;};
 try{
 const config=await req('/api/model/settings','POST',{baseURL:'https://api.deepseek.com',model:'deepseek',apiKey:'test-key'});assert.equal(config.model,'deepseek-flash');assert.equal(config.hasKey,true);assert.doesNotMatch(JSON.stringify(config),/test-key/);
 const saved=await req('/api/model/settings','POST',{baseURL:'https://api.deepseek.com',model:'deepseek-flash',apiKey:''});assert.equal(saved.hasKey,true);
 const failed=await req('/api/model/test','POST',{},502);assert.match(failed.error,/DNS/);
 const j=await req('/api/jobs','POST',{title:'UI设计师',jd:'Figma',criteria:[{name:'核心技能',weight:100}]},201);
 const uploaded=await req('/api/resumes','POST',{filename:'【UI设计师】测试甲 3年.txt',base64:Buffer.from('技能：Figma\n经历：设计').toString('base64')},201);
 const result=await req('/api/resumes/'+uploaded.resume.id+'/auto','POST',{confirm_external:true});assert.ok(result.candidate_id);assert.ok(result.application_id);assert.equal(result.score,null);assert.match(result.structure_error,/DNS/);assert.equal(result.resume.parse_status,'confirmed');assert.equal((await req('/api/candidates/'+result.candidate_id)).name,'测试甲');
 const noName=await req('/api/resumes','POST',{filename:'resume.txt',base64:Buffer.from('Skills: Figma').toString('base64')},201);const draft=await req('/api/resumes/'+noName.resume.id+'/auto','POST',{confirm_external:false});assert.match((await req('/api/candidates/'+draft.candidate_id)).name,/待补充姓名/);
 await req('/api/resumes/'+noName.resume.id+'/confirm','POST',{text:'Skills: Figma',candidate_id:draft.candidate_id,update_candidate:true,candidate:{name:'测试乙',contact:{},skills:['Figma'],education:'',experience:''}});assert.equal((await req('/api/candidates/'+draft.candidate_id)).name,'测试乙');
 fail=false;const verified=await req('/api/model/test','POST',{});assert.equal(verified.available,true);assert.equal(calls,3);
 }finally{server.close();await once(server,'close');}
});
