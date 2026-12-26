import test from 'node:test';
import assert from 'node:assert/strict';
import {createScoreQueue} from '../public/score-task.js';
import {createScoreTasks} from '../src/score-tasks.js';
import {openDatabase} from '../src/db.js';
import {createModelService} from '../src/model-service.js';
import {createPhase3} from '../src/phase3.js';

const modelStatus={configured:true,baseURL:'https://fixture.invalid/v1',model:'qwen3.5-flash'};
const consent={confirm_external:true,expected_base_url:modelStatus.baseURL,expected_model:modelStatus.model};
const metrics={attempts:1,retries:0,model_ms:20,usage_calls:1,total_tokens:100};
const turn=()=>new Promise(r=>setImmediate(r));
const wait=async fn=>{for(let i=0;i<100;i++){if(fn())return;await turn();}assert.fail('queue did not settle');};
function data(db){
 db.exec(`INSERT INTO users VALUES(1,'Fixture',1); INSERT INTO memberships VALUES(1,'internal','hr',1);
 INSERT INTO jobs(id,title,jd,criteria_json) VALUES(1,'Tester','English LQA','[{"name":"英文测试","weight":100}]');`);
 for(let i=1;i<=5;i++){
  db.prepare('INSERT INTO candidates(id,name,resume_text) VALUES(?,?,?)').run(i,'Test '+i,'技能：英语测试，工作经历：本地化测试项目');
  db.prepare('INSERT INTO applications(id,job_id,candidate_id,status) VALUES(?,1,?,?)').run(i,i,'待筛选');
 }
}

test('personal queue defaults to three concurrent calls, reserves IDs, and skips only unsent rows on quota failure',async()=>{
 const releases=new Map();let finish,active=0,peak=0;const calls=[];
 const q=createScoreQueue({api:async path=>{
  const id=Number(path.split('/')[3]);calls.push(id);active++;peak=Math.max(peak,active);
  await new Promise(r=>releases.set(id,r));active--;
  if(id===1)throw Object.assign(Error('HTTP 429'),{score_metrics:{...metrics,usage_calls:0,total_tokens:null}});
  return {total_score:90,score_metrics:metrics};
 },onFinish:()=>finish()});
 const done=new Promise(r=>finish=r);
 q.enqueue({ids:[1,2,3,4,5],model:modelStatus});
 assert.equal(q.enqueue({ids:[2],model:modelStatus}),false);assert.equal(q.state.activeCount,3);
 releases.get(1)();await turn();releases.get(2)();releases.get(3)();await done;
 assert.equal(peak,3);assert.deepEqual(calls,[1,2,3]);assert.equal(q.state.success,2);assert.equal(q.state.skipped,2);
 assert.equal(q.state.metrics.attempts,3);assert.equal(q.state.metrics.usage_calls,2);assert.equal(q.state.metrics.total_tokens,200);
});

test('enterprise persistent queue bounds simultaneous calls and stores statistics',async()=>{
 const db=openDatabase(':memory:');data(db);const releases=new Map();let active=0,peak=0;
 const q=createScoreTasks(db,{status:()=>modelStatus},async(_method,url,_input,execution)=>{
  const id=Number(url.pathname.split('/')[3]);active++;peak=Math.max(peak,active);execution.verify();
  await new Promise(r=>releases.set(id,r));active--;
  return execution.save(()=>[201,{total_score:80,score_metrics:metrics}]);
 });
 try{
  q.enqueue(1,{...consent,application_ids:[1,2,3,4,5]});assert.equal(peak,3);
  assert.equal(q.list(1).filter(x=>x.state==='running').length,3);
  assert.throws(()=>q.enqueue(1,{...consent,application_ids:[2]}),/队列/);
  releases.get(1)();await wait(()=>releases.has(4));assert.equal(active,3);
  releases.get(2)();await wait(()=>releases.has(5));assert.equal(active,3);
  for(const release of releases.values())release();await wait(()=>q.list(1).every(x=>x.state==='success'));
  assert.equal(peak,3);assert.ok(q.list(1).every(x=>x.score_metrics.total_tokens===100));
 }finally{for(const release of releases.values())release();await q.stop();db.close();}
});

test('scoring keeps original evidence, compacts transport noise, and counts actual usage including a malformed reply',async()=>{
 const db=openDatabase(':memory:');data(db);
 const raw='技能：英语测试，工作经历：本地化测试项目\nabcdefghijklmnopqrstuvwxyz123456789~~\n第 2 页\n\n\n项目：编写缺陷报告';
 db.prepare('UPDATE candidates SET resume_text=? WHERE id=1').run(raw);
 const requests=[];const env={AI_BASE_URL:modelStatus.baseURL,AI_MODEL:modelStatus.model,AI_API_KEY:'fixture'};
 const model=createModelService({env,fetcher:async(_url,{body})=>{
  const payload=JSON.parse(body);requests.push(payload);
  return Response.json({usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120,completion_tokens_details:{reasoning_tokens:10}},choices:[{message:{content:requests.length===1?'invalid':JSON.stringify({dimensions:[{name:'英文测试',score_percent:80,assessment:'match',evidence:['英语测试'],reason:'相关经历'}],reasoning:'匹配',risks:[],verification:[]})}}]});
 }});
 const phase=createPhase3(db,{uploadDir:'unused',model});
 try{
  const [,result]=await phase('POST',new URL('http://local/api/applications/1/evaluations'),consent);
  assert.equal(result.total_score,80);assert.equal(requests.length,2);
  const sent=JSON.parse(requests[0].messages[1].content).resume_text;
  assert.doesNotMatch(sent,/abcdefghijklmnopqrstuvwxyz|第 2 页|\n\n\n/);assert.match(sent,/英语测试.*本地化测试项目/);assert.match(sent,/编写缺陷报告/);
  assert.equal(db.prepare('SELECT resume_text FROM candidates WHERE id=1').get().resume_text,raw);
  assert.equal(requests[0].max_tokens,8192);assert.equal(requests[0].thinking,undefined);
  assert.equal(result.score_metrics.attempts,2);assert.equal(result.score_metrics.retries,1);assert.equal(result.score_metrics.total_tokens,240);assert.equal(result.score_metrics.reasoning_tokens,20);assert.ok(result.score_metrics.source_chars>result.score_metrics.sent_chars);
  const [,history]=await phase('GET',new URL('http://local/api/applications/1/evaluations'));assert.equal(history.current.score_metrics.total_tokens,240);
 }finally{db.close();}
});
