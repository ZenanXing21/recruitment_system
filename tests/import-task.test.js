import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createImportTask} from '../public/import-task.js';
import {createApp} from '../src/server.js';
test('background import starts immediately, survives view changes, blocks duplicate starts and reports completion',async()=>{
 const snapshots=[];let resolve,finish;
 const gate=new Promise(r=>resolve=r),finished=new Promise(r=>finish=r);
 const task=createImportTask({onChange:s=>snapshots.push(s),onFinish:finish});
 assert.equal(task.start('导入',async update=>{
  update({total:2,done:0,message:'处理 0/2'});await gate;update({done:1,message:'处理 1/2'});return {done:2,total:2,message:'已处理 2/2',details:['正常','失败待处理']};
 }),true);
 assert.equal(task.state.running,true);assert.equal(task.state.expanded,false);
 assert.equal(task.start('重复任务',async()=>{}),false);
 task.toggle();assert.equal(task.state.expanded,true);task.dismiss();assert.equal(task.state.running,true);
 task.toggle();assert.equal(task.state.expanded,false);
 resolve();await finished;assert.equal(task.state.running,false);assert.equal(task.state.done,2);assert.equal(task.state.details.length,2);assert.ok(snapshots.some(s=>s?.done===1));
 task.dismiss();assert.equal(task.state,null);
});
test('background import failures remain visible and allow retry',async()=>{
 let finish;const completed=new Promise(r=>finish=r),task=createImportTask({onFinish:finish});
 task.start('导入',async()=>{throw Error('scan denied');});
 await completed;assert.equal(task.state.running,false);assert.match(task.state.error,/scan denied/);
 assert.equal(task.start('重试',async()=>({done:0,total:0,message:'无文件'})),true);
});
test('background import cannot send resume to a different model after configuration changes',async()=>{
 let calls=0;
 const {server}=createApp({mode:'personal',databasePath:':memory:',modelOptions:{env:{},fetcher:async()=>{calls++;throw Error('unexpected external data');}}});
 server.listen(0,'127.0.0.1');await once(server,'listening');const base='http://127.0.0.1:'+server.address().port;
 const req=async(path,body,code=200)=>{const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json();assert.equal(r.status,code,JSON.stringify(d));return d;};
 try{
  const j=await req('/api/jobs',{title:'虚构岗位',jd:'Figma'},201);
  await req('/api/model/settings',{baseURL:'https://new.example.invalid/v1',model:'new',apiKey:'test-only'});
  const file=await req('/api/resumes',{filename:'虚构候选人.txt',job_id:j.id,base64:Buffer.from('姓名：虚构候选人\n技能：Figma').toString('base64')},201);
  const out=await req('/api/resumes/'+file.resume.id+'/auto',{job_id:j.id,confirm_external:true,expected_base_url:'https://old.example.invalid/v1',expected_model:'old'});
  assert.ok(out.candidate_id);assert.equal(out.score,null);assert.match(out.structure_error,/模型配置已变更/);assert.equal(calls,0);
  assert.equal((await fetch(base+'/import-task.js')).status,200);
 }finally{server.close();await once(server,'close');}
});
import {createPhase3UI} from '../public/phase3-ui.js';
test('folder submit returns immediately while the independent progress card keeps importing',async()=>{
 let submit,click,opened=0,card,releaseScan,finished;
 const scanGate=new Promise(r=>releaseScan=r),done=new Promise(r=>finished=r);
 const values=new Map(),old={document:globalThis.document,localStorage:globalThis.localStorage};
 const path={value:'C:\\fictional'},picker={},status={};
 const dialog={open:true,querySelector(sel){return sel==='.choose-folder'?picker:sel==='.picker-status'?status:path;}};
 const stubButton=()=>({});
 globalThis.document={addEventListener(type,fn){if(type==='click')click=fn;},querySelector(sel){return sel==='.import-task'?card:null;},createElement(){return {setAttribute(){},querySelector(sel){return this.innerHTML.includes(sel.slice(1,-1))?stubButton():null;},remove(){card=null;}};},body:{append(el){card=el;}}};
 globalThis.localStorage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)};
 try{
  createPhase3UI({api:async(path)=>{
   if(path==='/api/resumes/folder/settings')return {path:'C:\\fictional'};
   if(path==='/api/model/status')return {configured:false,baseURL:'',model:''};
   if(path==='/api/resumes/folder/pick')return {cancelled:true};
   if(path==='/api/resumes/folder/scan')return scanGate;
   if(path==='/api/resumes/folder/import')return {resume:{parse_status:'confirmed'},candidate_id:1,job_id:1};
   throw Error(path);
  },openDialog(t,c,s){opened++;submit=s;return dialog;},refresh:async()=>finished(),navigate:async()=>{},getData:()=>({}),jobForm(){}});
  const target={dataset:{p3:'folder',id:''},closest(sel){return sel==='[data-p3]'?this:null;}};
  click({target});await new Promise(r=>setImmediate(r));
  assert.equal(opened,1);assert.equal(typeof submit,'function');
  assert.equal(await submit({get:k=>k==='path'?'C:\\fictional':null}),true);
  assert.match(card.innerHTML,/正在读取文件夹/);
  assert.match(card.innerHTML,/请勿关闭或刷新本标签页/);
  click({target});await new Promise(r=>setImmediate(r));assert.equal(opened,1);
  releaseScan({scan_id:'fictional',files:[{relative_path:'fictional.txt'}],warnings:[],truncated:false});await done;
  assert.match(card.innerHTML,/导入处理完成/);assert.match(card.innerHTML,/新导入 1/);
 }finally{globalThis.document=old.document;globalThis.localStorage=old.localStorage;}
});
