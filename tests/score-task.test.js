import test from 'node:test';
import assert from 'node:assert/strict';
import {createScoreQueue} from '../public/score-task.js';
import {createPhase3UI} from '../public/phase3-ui.js';

const model={configured:true,baseURL:'https://fictional.invalid/v1',model:'fixture'};
test('automatic scoring starts without awaiting the model and drains later batches',async()=>{
 let release,finish;const gate=new Promise(r=>release=r),done=new Promise(r=>finish=r),requests=[],states=[];
 const q=createScoreQueue({api:async(path,method,body)=>{
  if(path==='/api/jobs/1')return {applications:[{id:8,score:null,candidate_name:'虚构甲'},{id:9,score:90},{id:10,score:null,archived_at:'x'}]};
  requests.push({path,body});if(path.includes('/8/'))await gate;return {total_score:88};
 },onChange:s=>states.push(s),onFinish:finish});
 assert.equal(q.enqueue({jobId:1,model,label:'补充 JD'}),true);
 await new Promise(r=>setImmediate(r));assert.equal(q.state.running,true);assert.equal(q.state.done,0);
 assert.equal(q.enqueue({ids:[11,11],model,label:'关联岗位'}),true);
 assert.equal(q.state.queued,1);q.toggle();assert.equal(q.state.expanded,true);q.dismiss();assert.equal(q.state.running,true);
 release();await done;
 assert.deepEqual(requests.map(r=>r.path),['/api/applications/8/evaluations','/api/applications/11/evaluations']);
 assert.ok(requests.every(r=>r.body.expected_base_url===model.baseURL&&r.body.expected_model===model.model&&r.body.confirm_external));
 assert.equal(q.state.success,2);assert.equal(q.state.done,2);assert.equal(q.state.running,false);
 q.dismiss();assert.equal(q.state,null);
});
test('failure, skipped and portfolio-pending scores remain distinguishable',async()=>{
 let finish;const done=new Promise(r=>finish=r);const calls=[];
 const q=createScoreQueue({api:async path=>{calls.push(path);if(path.includes('/1/'))return {total_score:null};throw Error('模型配置已变更');},unavailable:s=>s.includes('模型配置'),concurrency:1,onFinish:finish});
 q.enqueue({ids:[1,2,3],model});await done;
 assert.equal(q.state.pending,1);assert.equal(q.state.failed,2);assert.equal(q.state.done,3);assert.deepEqual(q.state.retryIds,[2,3]);assert.equal(calls.length,2);
 assert.match(q.state.details.join(' '),/未执行/);
});
test('review save queues automatic scoring and returns before model response',async()=>{
 let click,submit,card,release,finish;const gate=new Promise(r=>release=r),done=new Promise(r=>finish=r);
 const old={document:globalThis.document,location:globalThis.location};
 const navigated=[];
 globalThis.location={pathname:'/candidates',search:''};
 globalThis.document={addEventListener(type,fn){if(type==='click')click=fn;},querySelector(sel){return sel==='.score-task'?card:null;},createElement(){return {setAttribute(){},querySelector(sel){return this.innerHTML.includes(sel.slice(1,-1))?{}:null;},remove(){card=null;}};},body:{append(el){card=el;}}};
 try{
  createPhase3UI({api:async(path,method,body)=>{
   if(path==='/api/resumes/1')return {id:1,original_name:'虚构.txt',document_kind:'resume',parse_status:'parsed',structured:{name:'虚构甲',skills:[]},extracted_text:'虚构'};
   if(path==='/api/model/status')return model;
   if(path==='/api/resumes/1/confirm')return {candidate_id:4,application_id:8};
   if(path==='/api/applications/8/evaluations'){assert.equal(body.expected_model,'fixture');await gate;return {total_score:88};}
   throw Error(path);
  },openDialog(t,c,s){submit=s;return {};},navigate:async path=>{navigated.push(path);},refresh:async()=>finish(),getData:()=>({jobs:[],candidates:[],apps:[]}),jobForm(){}});
  const target={dataset:{p3:'review',id:'1'},closest(s){return s==='[data-p3]'?this:null;}};
  click({target});await new Promise(r=>setImmediate(r));assert.equal(typeof submit,'function');
  await submit({get:k=>({auto_score:'on',name:'虚构甲',text:'虚构',job_id:'1'}[k]??'')});
  assert.deepEqual(navigated,['/candidates?id=4']);assert.match(card.innerHTML,/后台评分中/);
  release();await done;assert.match(card.innerHTML,/评分处理完成/);
 }finally{globalThis.document=old.document;globalThis.location=old.location;}
});
import {createBusiness} from '../public/business.js';
test('JD save and candidate association close their actual dialog submit lifecycle while queued scoring continues',async()=>{
 let dialog,card,release;const gate=new Promise(r=>release=r);const clicks=[],calls=[],nav=[];
 const old={document:globalThis.document,location:globalThis.location,fetch:globalThis.fetch,FormData:globalThis.FormData};
 const makeButton=()=>({classList:{toggle(){}},scrollIntoView(){}});
 const job={id:1,title:'虚构岗位',jd:'',status:'open',headcount:1,criteria:[{name:'技能',weight:100}]};
 globalThis.location={pathname:'/jobs',search:'?id=1'};
 globalThis.FormData=class {constructor(form){return form.fd;}};
 globalThis.document={
  addEventListener(type,fn){if(type==='click')clicks.push(fn);},
  querySelector(sel){return sel==='.score-task'?card:null;},
  createElement(type){
   if(type!=='dialog')return {setAttribute(){},querySelector(sel){return this.innerHTML.includes(sel.slice(1,-1))?{}:null;},remove(){card=null;}};
   const handlers={},form={addEventListener(type,fn){this[type]=fn;},querySelector:makeButton};
   return {form,open:false,remove(){},querySelector(sel){return sel==='form'?form:makeButton();},querySelectorAll(){return [{value:'100'}]},addEventListener(type,fn){handlers[type]=fn;},showModal(){this.open=true;},close(){this.open=false;handlers.close?.();}};
  },
  body:{append(el){if(el.form)dialog=el;else card=el;}}
 };
 globalThis.fetch=async(path,init)=>{
  const method=init.method;calls.push([path,method]);
  if(path==='/api/jobs/1'&&method==='PATCH')return Response.json({...job,jd:'Figma'});
  if(path==='/api/jobs/1'&&method==='GET')return Response.json({...job,jd:'Figma',applications:[{id:8,score:null,candidate_name:'虚构甲'}]});
  if(path==='/api/model/status')return Response.json(model);
  if(path==='/api/applications'&&method==='POST')return Response.json({id:9});
  if(path.includes('/evaluations')){assert.equal(JSON.parse(init.body).expected_model,'fixture');if(path.includes('/8/'))await gate;return Response.json({total_score:88});}
  throw Error(path);
 };
 try{
  const business=createBusiness({panel:()=>'',empty:()=>'',icon:()=>'',navigate:async p=>nav.push(p),refresh:async()=>{}});
  business.set({jobs:[job],candidates:[{id:3,name:'虚构甲'}],apps:[],modelStatus:model,interviews:[],threshold:80});
  const press=(act,id)=>{const target={dataset:{action:act,id:String(id)},closest:s=>s==='[data-action]'?target:null};clicks.forEach(fn=>fn({target}));};
  press('edit-job',1);await new Promise(r=>setImmediate(r));const first=dialog;assert.equal(first.open,true);
  first.form.fd={get:k=>({title:'虚构岗位',headcount:'1',jd:'Figma',score_after_jd:'on'}[k]??''),getAll:k=>k==='criterion_name'?['技能']:['100']};
  await first.form.submit({preventDefault(){}});assert.equal(first.open,false);assert.match(card.innerHTML,/后台评分中/);assert.deepEqual(nav,['/jobs?id=1']);
  press('associate-from-job',1);await new Promise(r=>setImmediate(r));const second=dialog;assert.equal(second.open,true);
  second.form.fd={get:k=>({job_id:'1',candidate_id:'3',auto_score:'on'}[k]??'')};
  await second.form.submit({preventDefault(){}});assert.equal(second.open,false);assert.match(card.innerHTML,/排队 1 批/);
  release();for(let i=0;i<20&&!card.innerHTML.includes('评分处理完成');i++)await new Promise(r=>setImmediate(r));
  assert.match(card.innerHTML,/评分处理完成/);assert.match(card.innerHTML,/成功 2/);
  assert.ok(calls.some(([url])=>url==='/api/applications/9/evaluations'));
 }finally{Object.assign(globalThis,old);}
});
