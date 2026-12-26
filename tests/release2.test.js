import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../src/server.js';
import {createBusiness} from '../public/business.js';
import {createAssistant} from '../public/phase5-ui.js';
import {missingInterviewRounds} from '../public/interview-state.js';

test('release2: interview-stage records appear without invented dates; appointment removes pending round',async()=>{
 const {server,db}=createApp({mode:'personal',databasePath:':memory:',modelOptions:{env:{},fetcher:async()=>{throw Error('No model calls allowed')}}});
 server.listen(0,'127.0.0.1');await once(server,'listening');const base='http://127.0.0.1:'+server.address().port;
 const req=async(path,body,method=body===undefined?'GET':'POST',code=200)=>{const res=await fetch(base+path,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});const out=await res.json();assert.equal(res.status,code,JSON.stringify(out));return out;};
 const prevDoc=globalThis.document,prevLoc=globalThis.location;
 try{
  const j=await req('/api/jobs',{title:'虚构岗位'},'POST',201);
  const apps=[];
  for(const [name,status] of [['虚构甲','已约面'],['虚构乙','一面'],['虚构丙','二面'],['虚构丁','待筛选']]){
   const c=await req('/api/candidates',{name},'POST',201),a=await req('/api/applications',{job_id:j.id,candidate_id:c.id},'POST',201);
   apps.push(status===a.status?a:await req('/api/applications/'+a.id,{status},'PATCH'));
  }
  const schedule={application_id:apps[0].id,round:1,scheduled_at:'2027-01-05T10:30:00+08:00',interviewer:'虚构面试官',method:'视频面试',duration_minutes:30};
  const first=await req('/api/interviews',schedule,'POST',201);
  await req('/api/interviews/'+first.id,{status:'completed'},'PATCH');
  const quick=tool=>req('/api/assistant/quick',{tool});
  const action=choice=>req('/api/assistant/action',{token:choice.token,confirm:true});
  const readPending=async()=>missingInterviewRounds(await req('/api/applications'),await req('/api/interviews'));
  assert.deepEqual((await readPending()).map(a=>[a.id,a.round]).sort((a,b)=>a[0]-b[0]),[[apps[1].id,1],[apps[2].id,2]]);
  assert.equal((await req('/api/interviews')).length,1);
  assert.match((await quick('interviews')).text,/2 人待补面试日程/);
  const host={innerHTML:'',querySelector:()=>null};
  globalThis.document={addEventListener(){},querySelector:()=>host};globalThis.location={search:''};
  const assistant=createAssistant({refresh:()=>{}});assistant.mount({configured:false});
  for(const tool of ['progress','todos','jobs','candidates','interviews','outline','summary','compare','status'])assert.match(host.innerHTML,new RegExp('data-assistant-quick="'+tool+'"'));
  const business=createBusiness({panel:(t,c,a='')=>t+a+c,empty:t=>t,icon:()=>'',navigate:()=>{},refresh:()=>{}});
  async function render(){business.set({jobs:[j],candidates:await req('/api/candidates'),apps:await req('/api/applications'),interviews:await req('/api/interviews'),threshold:80});return business.render('/interviews');}
  let html=await render();assert.match(html,/待补面试日程/);for(const name of ['虚构甲','虚构乙','虚构丙'])assert.match(html,new RegExp(name));assert.doesNotMatch(html,/虚构丁/);
  location.search='?application_id='+apps[2].id;html=await render();assert.match(html,/虚构丙/);assert.doesNotMatch(html,/虚构乙/);location.search='';
  const second=await req('/api/interviews',{...schedule,application_id:apps[2].id,round:2},'POST',201);
  assert.equal((await readPending()).length,1);assert.match((await quick('interviews')).text,/1 人待补面试日程/);
  await req('/api/interviews/'+second.id,{status:'cancelled'},'PATCH');
  assert.equal((await readPending()).length,2);
  for(const tool of ['progress','todos','jobs','candidates'])assert.ok((await quick(tool)).details.length);
  assert.ok((await quick('outline')).choices.length);
  assert.ok((await quick('summary')).choices.length);
  let selection=await quick('status');selection=await action(selection.choices.find(c=>c.label.includes('虚构丁')));selection=await action(selection.choices.find(c=>c.label==='待沟通'));
  assert.ok(selection.preview);assert.equal((await req('/api/applications/'+apps[3].id)).status,'待筛选');
  await req('/api/assistant/confirm',{token:selection.preview.token,confirm:true});assert.equal((await req('/api/applications/'+apps[3].id)).status,'待沟通');
  selection=await quick('compare');selection=await action(selection.choices[0]);selection=await action(selection.choices[0]);selection=await action(selection.choices[0]);assert.match(selection.text,/同岗位对比/);
  assert.match((await req('/api/assistant/chat',{message:'你能帮我干什么'})).text,/快捷按钮/);
  assert.match((await req('/api/assistant/chat',{message:'帮我批量安排虚构岗位的面试。时间错开就行'})).text,/不能直接批量自动安排/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interviews').get().n,2);
  assert.equal((await fetch(base+'/interview-state.js')).status,200);
 }finally{globalThis.document=prevDoc;globalThis.location=prevLoc;server.close();await once(server,'close');}
});
