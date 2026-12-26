import test from 'node:test';
import assert from 'node:assert/strict';
import {createModelService} from '../src/model-service.js';
import {createPhase3} from '../src/phase3.js';
import {openDatabase} from '../src/db.js';
import {createScoreQueue,scoreProviderBlocked} from '../public/score-task.js';

const env={AI_BASE_URL:'https://fictional.invalid/v1',AI_MODEL:'mock',AI_API_KEY:'fake'};
const model={configured:true,baseURL:env.AI_BASE_URL,model:env.AI_MODEL};
const json=output=>Response.json({choices:[{message:{content:JSON.stringify(output)}}]});

test('basic connectivity test stays at 60 seconds; actual scoring uses 150 seconds',async()=>{
 const deadlines=[],original=AbortSignal.timeout;
 AbortSignal.timeout=ms=>{deadlines.push(ms);return new AbortController().signal;};
 const db=openDatabase(':memory:');
 try{
  const evidence='完成可用性测试并整理改进建议';
  const svc=createModelService({env,fetcher:async(_url,options)=>{
   const messages=JSON.parse(options.body).messages;
   if(JSON.parse(messages[1].content).test)return json({ok:true});
   return json({dimensions:[{name:'核心技能',score_percent:80,assessment:'match',evidence:[evidence],reason:'虚构证据'}],
    reasoning:'虚构评分',risks:[],verification:[]});
  }});
  assert.equal((await svc.test()).available,true);
  db.prepare("INSERT INTO jobs(title,jd,criteria_json) VALUES ('虚构岗位','评估可用性测试',?)")
   .run(JSON.stringify([{name:'核心技能',weight:100}]));
  db.prepare("INSERT INTO candidates(name,resume_text) VALUES ('虚构人选',?)")
   .run('技能：'+evidence+'，编写测试报告与交互设计方案。');
  db.exec('INSERT INTO applications(job_id,candidate_id) VALUES (1,1)');
  const phase=createPhase3(db,{model:svc});
  const [status,evaluation]=await phase('POST',new URL('http://local/api/applications/1/evaluations'),{confirm_external:true});
  assert.equal(status,201);
  assert.equal(evaluation.total_score,80);
  assert.deepEqual(deadlines,[60000,150000]);
 }finally{db.close();AbortSignal.timeout=original;}
});

test('connection, response wait and response body timeout are not confused with malformed JSON',async()=>{
 const timeout=new DOMException('timeout','TimeoutError');
 const cases=[
  {fetcher:async()=>{throw Object.assign(new Error('connect'),{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}});},expected:/连接建立超时/},
  {fetcher:async()=>{throw timeout;},expected:/等待响应超时（150 秒）/},
  {fetcher:async()=>({ok:true,json:async()=>{throw timeout;}}),expected:/读取响应超时（150 秒）/},
  {fetcher:async()=>json('bad-json-object'),expected:/结构化 JSON/}
 ];
 for(const {fetcher,expected} of cases){
  const svc=createModelService({env,fetcher});
  await assert.rejects(svc.call('test',{fictional:true},true,{purpose:'scoring'}),expected);
 }
});

test('a failed first scoring request does not skip other candidates, even after model test success',async()=>{
 for(const timeout of ['模型连接超时，请检查网络','模型等待响应超时（150 秒），可能是模型处理较慢或网络不稳定，请重试','模型连接建立超时（UND_ERR_CONNECT_TIMEOUT），请检查网络后重试','模型服务器连接失败（ECONNRESET），请检查网络或访问限制']){
  let finish;const done=new Promise(r=>finish=r),calls=[];
  const q=createScoreQueue({api:async path=>{calls.push(path);if(path.includes('/54/'))throw Error(timeout);return {total_score:88};},onFinish:finish});
  q.enqueue({ids:[54,36,35],model});await done;
  assert.equal(calls.length,3);assert.equal(q.state.success,2);assert.equal(q.state.failed,1);assert.equal(q.state.skipped,0);assert.deepEqual(q.state.retryIds,[54]);assert.doesNotMatch(q.state.details.join(' '),/未执行/);
 }
});

test('explicit global auth, quota and configuration failures still skip remaining rows',async()=>{
 for(const message of ['API Key 无效或已过期（HTTP 401）','模型余额不足或额度用尽（HTTP 402）','模型请求过多或额度受限（HTTP 429）','模型配置已变更，请重新确认评分授权']){
  assert.equal(scoreProviderBlocked(message),true);
  let finish;const done=new Promise(r=>finish=r);let calls=0;
  const q=createScoreQueue({api:async()=>{calls++;throw Error(message);},onFinish:finish,concurrency:1});
  q.enqueue({ids:[1,2,3],model});await done;
  assert.equal(calls,1);assert.equal(q.state.failed,3);assert.equal(q.state.skipped,2);assert.equal(q.state.done,3);
 }
});
