import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../src/server.js';
import {classifyDocument,personKey,defaultCriteria} from '../src/portfolio.js';
import {validateEvaluation} from '../src/model-service.js';

test('portfolio classification, native picker, pairing, source-specific scoring and rescan',async()=>{
 assert.equal(defaultCriteria('游戏UI设计师').at(-1).weight,50);
 assert.equal(defaultCriteria('翻译').at(-1).weight,0);
 assert.equal(personKey('【UI设计师_北京 20-28K】测试甲 3年.pdf'),personKey('测试甲-作品集.pdf'));
 assert.equal(classifyDocument('测试甲-简历及作品集.txt','姓名：测试甲\n教育：本科\n工作经历：虚构项目与技能\n作品集\n国风山海经案例').kind,'combined');
 const root=await mkdtemp(join(tmpdir(),'portfolio-recruit-test-'));
 const calls=[];
 const fetcher=async(_,options)=>{
  const input=JSON.parse(JSON.parse(options.body).messages[1].content);calls.push(input);
  const output=input.criteria?{dimensions:input.criteria.map(r=>({name:r.name,score_percent:100,evidence:[r.name==='作品集'?'国风山海经':'Figma'],reason:'测试证据'})),reasoning:'匹配',risks:[],verification:[]}:{name:'测试甲',contact:{},education:'',experience:'',skills:['Figma']};
  return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(output)}}]}),{status:200});
 };
 const {server,db}=createApp({mode:'personal',databasePath:':memory:',folderPicker:async()=>root,modelOptions:{env:{},fetcher}});
 server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
 async function req(p,body,method=body===undefined?'GET':'POST',status=200){const res=await fetch(origin+p,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});const data=await res.json();assert.equal(res.status,status,JSON.stringify(data));return data;}
 try{
  await req('/api/model/settings',{baseURL:'https://example.invalid/v1',model:'test',apiKey:'test'});
  const job=await req('/api/jobs',{title:'UI设计师',jd:'Figma、国风山海经游戏项目'},'POST',201);
  assert.equal(job.criteria.at(-1).weight,50);
  await writeFile(join(root,'【UI设计师】测试甲 3年.txt'),'姓名：测试甲\n技能：Figma');
  await writeFile(join(root,'测试甲-作品集.txt'),'国风山海经项目：虚构游戏界面案例');
  await writeFile(join(root,'无主候选-作品集.txt'),'另一个作品');
  const pick=await req('/api/resumes/folder/pick',{});assert.equal(pick.cancelled,false);
  const scan=await req('/api/resumes/folder/scan',{path:pick.path});assert.equal(scan.files[0].document_kind,'resume');
  for(const f of scan.files)await req('/api/resumes/folder/import',{scan_id:scan.scan_id,relative_path:f.relative_path,confirm_external:true});
  assert.equal((await req('/api/candidates')).length,1);
  const app=(await req('/api/applications'))[0];assert.equal(app.score,100);
  const detail=await req('/api/candidates/'+app.candidate_id);assert.equal(detail.portfolios.length,1);
  assert.equal(calls.filter(c=>c.criteria).length,1);
  assert.match(calls.find(c=>c.criteria).portfolio_text,/国风山海经/);
  assert.doesNotMatch(calls.find(c=>c.criteria).resume_text,/国风山海经/);
  const result=await req('/api/applications/'+app.id+'/evaluations');assert.equal(result.current.dimensions.find(x=>x.name==='作品集').score,50);
  const pending=(await req('/api/resumes')).find(r=>r.original_name.startsWith('无主'));assert.equal(pending.candidate_id,null);assert.equal(pending.document_kind,'portfolio');
  const second=await req('/api/resumes/folder/scan',{path:root});for(const f of second.files)await req('/api/resumes/folder/import',{scan_id:second.scan_id,relative_path:f.relative_path,confirm_external:true});
  assert.equal(calls.filter(c=>c.criteria).length,1);
  assert.equal((await req('/api/resumes')).length,3);
  const empty=await req('/api/candidates',{name:'无作品人选',resume_text:'Figma'},'POST',201);
  const a2=await req('/api/applications',{job_id:job.id,candidate_id:empty.id},'POST',201);
  const partial=await req('/api/applications/'+a2.id+'/evaluations',{confirm_external:true},'POST',201);
  assert.equal(partial.total_score,null);assert.equal(partial.dimensions.find(r=>r.name==='作品集').score,null);
  assert.equal((await req('/api/applications')).find(a=>a.id===a2.id).score_pending_portfolio,1);
  const manual=await req('/api/resumes',{filename:'项目说明.txt',base64:Buffer.from('国风山海经').toString('base64'),document_kind:'portfolio'},'POST',201);
  await req('/api/resumes/'+manual.resume.id+'/portfolio',{candidate_id:empty.id});assert.equal((await req('/api/applications/'+a2.id+'/evaluations')).current,null);
  const full=await req('/api/applications/'+a2.id+'/evaluations',{confirm_external:true},'POST',201);assert.equal(full.total_score,100);
  const verify=validateEvaluation({total_score:50,dimensions:[{name:'作品集',score_percent:100,evidence:['Figma'],reason:'测试'}],reasoning:'匹配',risks:[],verification:[]},[{name:'作品集',weight:50}],'Figma',{'作品集':'国风山海经'});assert.equal(verify.total_score,null);
 }finally{server.close();await once(server,'close');await rm(root,{recursive:true,force:true});}
});

import {resolvePdfText} from '../src/resume-parser.js';
test('PDF watermark-only layer falls back to OCR after cleanup',async()=>{
 const watermark='a'.repeat(48)+'~~';let invoked=0;
 const result=await resolvePdfText(Array(10).fill(watermark).join('\n'),async()=>{invoked++;return 'abc123'.repeat(8)+'TQMBNj3Q—\n游戏 UI 设计作品集\n国风案例';});
 assert.equal(invoked,1);assert.equal(result,'游戏 UI 设计作品集\n国风案例');assert.equal(classifyDocument('测试甲 (1).pdf',result).kind,'portfolio');
 assert.equal(personKey('测试甲 2年 (1).pdf'),personKey('测试甲 2年-作品集.pdf'));
 assert.equal(await resolvePdfText('姓名：测试甲',async()=>{throw Error('不应调用');}),'姓名：测试甲');
 await assert.rejects(resolvePdfText(watermark,async()=>{throw Error('OCR unavailable');}),/OCR unavailable/);
});
