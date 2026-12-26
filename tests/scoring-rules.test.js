import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/db.js';
import {createPhase3} from '../src/phase3.js';
import {handleRecruitment} from '../src/recruitment.js';
import {createModelService,validateEvaluation} from '../src/model-service.js';
import {explicitWeights,scoringMaterialIssue} from '../src/scoring-rules.js';

const env={AI_BASE_URL:'https://fictional.invalid/v1',AI_MODEL:'mock',AI_API_KEY:'fake'};
const standard='0：明确不符合；25：基础；50：部分实操；75：相关项目；100：完整项目证据';
const rules=[{name:'语言',weight:35,standard},{name:'测试',weight:65,standard}];
const response=output=>Response.json({choices:[{message:{content:typeof output==='string'?output:JSON.stringify(output)}}]});
function fixture(fetcher){
 const db=openDatabase(':memory:'),model=createModelService({env,fetcher}),phase=createPhase3(db,{uploadDir:'unused',model});
 const req=async(method,path,body={})=>await phase(method,new URL('http://local'+path),body)||handleRecruitment(db,method,new URL('http://local'+path),body);
 return {db,model,req};
}
const consent={confirm_external:true,expected_base_url:env.AI_BASE_URL,expected_model:env.AI_MODEL};
const input={title:'虚构语言测试',jd:'英语测试、缺陷报告',...consent};
test('AI rule draft requires consent, keeps JD and DB unchanged, and persists its standards only on review save',async()=>{
 const calls=[];const f=fixture(async(_url,opts)=>{const data=JSON.parse(JSON.parse(opts.body).messages[1].content);calls.push(data);return response({criteria:rules});});
 try{
  const [,job]=await f.req('POST','/api/jobs',{title:input.title,jd:input.jd});
  await assert.rejects(f.req('POST','/api/jobs/ai-criteria',{...input,confirm_external:false}),/确认/);
  await assert.rejects(f.req('POST','/api/jobs/ai-criteria',{...input,expected_model:'other'}),/配置已变更/);
  assert.equal(calls.length,0);
  const [,draft]=await f.req('POST','/api/jobs/ai-criteria',input);assert.deepEqual(draft.criteria,rules);
  assert.deepEqual(calls[0],{title:input.title,jd:input.jd,mode:'generate'});
  assert.deepEqual((await f.req('GET','/api/jobs/'+job.id))[1].criteria,job.criteria);
  const [,saved]=await f.req('PATCH','/api/jobs/'+job.id,{criteria:draft.criteria});assert.equal(saved.criteria_version,job.criteria_version+1);assert.deepEqual(saved.criteria,rules);
  assert.deepEqual((await f.req('GET','/api/jobs/'+job.id))[1].criteria,rules);
 }finally{f.db.close();}
});
test('pasted table preserves exact names, order and weights; invalid sums cannot silently normalize',async()=>{
 const lines='| 评分维度 | 权重 |\n| --- | --- |\n| 语言 | 35% |\n| 测试 | 65% |\n| 合计 | 100% |';
 assert.deepEqual(explicitWeights(lines),[{name:'语言',weight:35},{name:'测试',weight:65}]);
 const calls=[];const f=fixture(async(_url,opts)=>{const data=JSON.parse(JSON.parse(opts.body).messages[1].content);calls.push(data);return response({criteria:calls.length===1?[{...rules[0],weight:40},{...rules[1],weight:60}]:[rules[1],rules[0]]});});
 try{
  await assert.rejects(f.req('POST','/api/jobs/ai-criteria',{...input,mode:'paste',text:'语言：30%\n测试：60%'}),/合计 100/);
  assert.equal(calls.length,0);
  const [,draft]=await f.req('POST','/api/jobs/ai-criteria',{...input,mode:'paste',text:lines});assert.deepEqual(draft.criteria,rules);
  assert.equal(calls.length,2);assert.match(calls[1].format_error,/改变/);assert.equal(f.db.prepare('select count(*) n from jobs').get().n,0);
 }finally{f.db.close();}
});

async function createApplication(f,text,criteria=rules){
 const [,job]=await f.req('POST','/api/jobs',{title:input.title,jd:input.jd,criteria});
 const [,candidate]=await f.req('POST','/api/candidates',{name:'虚构测试候选人',resume_text:text});
 const [,app]=await f.req('POST','/api/applications',{job_id:job.id,candidate_id:candidate.id});
 return {job,app};
}
const valid=criteria=>({dimensions:criteria.map(r=>({name:r.name,score_percent:80,assessment:'match',evidence:['英语测试'],reason:'相关经历'})),reasoning:'匹配',risks:[],verification:[]});
test('each format failure is corrected once and only valid evaluation is persisted',async()=>{
 for(const kind of ['json','risk','dimension']){
  const calls=[];const f=fixture(async(_url,opts)=>{const data=JSON.parse(JSON.parse(opts.body).messages[1].content);calls.push(data);const v=valid(data.criteria);return response(calls.length===1?(kind==='json'?'not json':kind==='risk'?{...v,risks:'错误类型'}:{...v,dimensions:[]}):v);});
  try{
   const {app}=await createApplication(f,'技能：英语测试，工作经历：测试项目');
   const [,result]=await f.req('POST','/api/applications/'+app.id+'/evaluations',consent);
   assert.equal(result.total_score,80);assert.equal(calls.length,2);assert.equal(calls[0].criteria[0].standard,standard);assert.ok(calls[1].format_error);
   const [,history]=await f.req('GET','/api/applications/'+app.id+'/evaluations');assert.equal(history.history.length,1);
  }finally{f.db.close();}
 }
});
test('two malformed responses do not write evaluations, network failures never replay',async()=>{
 for(const [fetcher,n] of [[async()=>response('bad'),2],[async()=>{throw new DOMException('timeout','TimeoutError')},1]]){
  let calls=0;const f=fixture(async(...args)=>{calls++;return fetcher(...args);});
  try{const {app}=await createApplication(f,'经验：英语测试');await assert.rejects(f.req('POST','/api/applications/'+app.id+'/evaluations',consent));assert.equal(calls,n);assert.equal(f.db.prepare('select count(*) n from evaluations').get().n,0);}finally{f.db.close();}
 }
});
test('only directly verified non-match is zero; evidence insufficiency stays unscored; corrupt materials never sent',async()=>{
 const out=valid(rules),mixed={...out,dimensions:[{...out.dimensions[0],assessment:'no_match',score_percent:0,evidence:['仅做中文']},{...out.dimensions[1],assessment:'insufficient',score_percent:0,evidence:[]}]};
 const validated=validateEvaluation(mixed,rules,'仅做中文');assert.equal(validated.dimensions[0].score,0);assert.equal(validated.dimensions[1].score,null);assert.equal(validated.total_score,null);assert.match(validated.verification.join(' '),/证据不足/);
 let calls=0;const f=fixture(async()=>{calls++;return response(mixed);});
 try{
  const {app:a}=await createApplication(f,'仅做中文');
  const [,evaluation]=await f.req('POST','/api/applications/'+a.id+'/evaluations',consent);assert.equal(evaluation.total_score,null);
  assert.equal((await f.req('GET','/api/applications/'+a.id))[1].score_pending_evidence,1);
  const {app:b}=await createApplication(f,'空白演示\n单击输入您的封面副标题');
  const [,bad]=await f.req('POST','/api/applications/'+b.id+'/evaluations',consent);assert.equal(bad.total_score,null);assert.match(bad.verification.join(' '),/资料解析异常/);assert.equal(calls,1);
  assert.equal((await f.req('GET','/api/applications/'+b.id))[1].score_pending_material,1);
  assert.equal(scoringMaterialIssue('Figma'), '');
 }finally{f.db.close();}
});
import {createBusiness} from '../public/business.js';

test('job edit UI invokes AI draft, previews without saving, then persists only on explicit save',async()=>{
 const old={document:globalThis.document,location:globalThis.location,fetch:globalThis.fetch,FormData:globalThis.FormData};
 let dialog;const handlers=[],calls=[],nav=[];
 const job={id:1,title:input.title,jd:input.jd,status:'open',headcount:1,criteria:[{name:'临时规则',weight:100}]};
 const draft={criteria:rules,exact_weights_verified:true};
 const fd={get:k=>({title:job.title,jd:job.jd,headcount:'1',criteria_paste:'语言：35%\n测试：65%'}[k]??''),getAll:k=>k==='criterion_name'?rules.map(r=>r.name):k==='criterion_weight'?rules.map(r=>String(r.weight)):k==='criterion_standard'?rules.map(r=>r.standard):[]};
 globalThis.location={pathname:'/jobs',search:'?id=1'};
 globalThis.FormData=class{constructor(form){return form.fd;}};
 globalThis.document={
  addEventListener(type,fn){if(type==='click')handlers.push(fn);},
  querySelector(){return null;},
  createElement(type){
   assert.equal(type,'dialog');const events={},slots=new Map(),make=()=>({classList:{toggle(){}},scrollIntoView(){},innerHTML:'',textContent:'',disabled:false});
   const get=s=>{if(!slots.has(s))slots.set(s,make());return slots.get(s);};
   const form={fd,addEventListener(t,fn){this[t]=fn;},querySelector:get};
   return {form,events,open:false,remove(){},querySelector(s){return s==='form'?form:get(s);},querySelectorAll(s){return s==='[name=criterion_weight]'?[{value:'35'},{value:'65'}]:[get(s)];},addEventListener(t,fn){events[t]=fn;},showModal(){this.open=true;},close(){this.open=false;events.close?.();}};
  },
  body:{append(el){dialog=el;}}
 };
 globalThis.fetch=async(path,init)=>{const body=init.body?JSON.parse(init.body):null;calls.push({path,method:init.method,body});if(path==='/api/jobs/ai-criteria')return Response.json(draft);if(path==='/api/jobs/1'&&init.method==='PATCH')return Response.json({...job,...body});throw Error(path);};
 try{
  const business=createBusiness({panel:()=>'',empty:()=>'',icon:()=>'',navigate:async p=>nav.push(p),refresh:async()=>{}});
  business.set({jobs:[job],candidates:[],apps:[],interviews:[],modelStatus:{configured:true,baseURL:env.AI_BASE_URL,model:env.AI_MODEL},threshold:80});
  const target={dataset:{action:'edit-job',id:'1'},closest:s=>s==='[data-action]'?target:null};handlers.forEach(fn=>fn({target}));await new Promise(r=>setImmediate(r));
  assert.ok(dialog.open);assert.match(dialog.innerHTML,/AI 按 JD 生成规则/);assert.match(dialog.innerHTML,/识别粘贴权重/);
  await dialog.events.click({target:{closest:s=>s==='[data-criteria-paste]'?{}:null}});
  assert.deepEqual(calls.map(c=>c.path),['/api/jobs/ai-criteria']);assert.equal(calls[0].body.mode,'paste');assert.equal(calls[0].body.text,'语言：35%\n测试：65%');assert.match(dialog.querySelector('.criteria-rows').innerHTML,/评分标准/);assert.match(dialog.querySelector('.criteria-ai-status').textContent,/草稿/);assert.ok(dialog.open);
  await dialog.form.submit({preventDefault(){}});assert.equal(dialog.open,false);assert.deepEqual(calls[1].body.criteria,rules);assert.deepEqual(nav,['/jobs?id=1']);
 }finally{globalThis.document=old.document;globalThis.location=old.location;globalThis.fetch=old.fetch;globalThis.FormData=old.FormData;}
});
