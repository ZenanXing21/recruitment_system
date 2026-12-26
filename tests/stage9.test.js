import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {request as httpRequest} from 'node:http';
import {createServer as httpsServer, request as httpsRequest} from 'node:https';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import selfsigned from 'selfsigned';
import {createBackup, restoreBackup} from '../src/storage-backup.js';
import {storagePaths} from '../src/storage-paths.js';
import {createApp} from '../src/server.js';
import {pxbFixture} from './pxb-fixture.js';

const listen=async server=>{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return server.address().port;
};
const stop=server=>new Promise((resolve,reject)=>server.close(err=>err?reject(err):resolve()));

function requestTLS(url, options) {
  return new Promise((resolve,reject)=>{
    const request=httpsRequest(url,options,response=>{
      const chunks=[];
      response.on('data',chunk=>chunks.push(chunk));
      response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,
        json:()=>JSON.parse(Buffer.concat(chunks).toString())}));
      response.on('error',reject);
    });
    request.on('error',reject);
    request.end(options.body);
  });
}

test('local HTTPS reverse proxy preserves the registered PXB callback, host-only cookies and same-origin writes',async t=>{
  const cert=await selfsigned.generate([{name:'commonName',value:'127.0.0.1'}],{
    algorithm:'sha256',extensions:[
      {name:'basicConstraints',cA:true},
      {name:'subjectAltName',altNames:[{type:7,ip:'127.0.0.1'},{type:2,value:'localhost'}]}
    ]
  });
  let upstream;
  const proxy=httpsServer({key:cert.private,cert:cert.cert,minVersion:'TLSv1.2'},(req,res)=>{
    const headers={...req.headers};
    delete headers.forwarded;
    delete headers['x-forwarded-host'];
    delete headers['x-forwarded-proto'];
    const forward=httpRequest(upstream+req.url,{method:req.method,headers},response=>{
      res.writeHead(response.statusCode,response.headers);
      response.pipe(res);
    });
    forward.on('error',()=>{res.writeHead(502);res.end();});
    req.pipe(forward);
  });
  const origin='https://127.0.0.1:'+await listen(proxy);
  t.after(()=>stop(proxy));
  const app=await pxbFixture({httpsOrigin:origin});
  upstream=app.base;
  t.after(()=>app.stop());
  const secure=(path,options={})=>requestTLS(origin+path,{ca:cert.cert,...options});
  await assert.rejects(requestTLS(origin+'/api/session',{}),error=>
    ['DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN'].includes(error.code));
  assert.equal((await fetch(upstream+'/api/session',{headers:{'x-forwarded-host':new URL(origin).host}})).status,421);
  assert.equal((await secure('/api/session',{servername:'localhost',headers:{host:'wrong.example'}})).status,421);

  async function signIn(account) {
    const start=await secure('/auth/login');
    assert.equal(start.status,303);
    const transient=start.headers['set-cookie'][0];
    assert.match(transient,/^__Host-recruitment_demo_login=.*; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
    const authorize=new URL(start.headers.location);
    assert.equal(authorize.searchParams.get('redirect_uri'),origin+'/auth/callback');
    authorize.searchParams.set('account',account);
    const result=await fetch(authorize,{redirect:'manual'});
    assert.equal(result.status,303);
    const callback=new URL(result.headers.get('location'));
    assert.equal(callback.origin,origin);
    const finish=await secure(callback.pathname+callback.search,{headers:{cookie:transient.split(';')[0]}});
    assert.equal(finish.status,303);
    assert.equal(finish.headers.location,'/');
    const cookie=finish.headers['set-cookie'].find(value=>value.startsWith('__Host-recruitment_demo_session='));
    assert.match(cookie,/; Secure$/);
    assert.doesNotMatch(cookie,/Domain=/i);
    return cookie.split(';')[0];
  }
  const interviewer=await signIn('interviewer');
  const hr=await signIn('hr');
  const request=(path,cookie,method='GET',body,source=origin)=>secure(path,{
    method,headers:{cookie,origin:source,...(body?{'Content-Type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined
  });
  assert.equal((await request('/api/session',hr)).json().user.role,'hr');
  assert.equal((await request('/api/session',interviewer)).json().user.role,'interviewer');
  assert.equal((await request('/api/overview',interviewer)).status,403);
  assert.equal((await request('/api/interviews/2',interviewer)).status,404);
  const review={rating:81,comment:'HTTPS 模拟反馈',conclusion:'待定'};
  assert.equal((await request('/api/interviews/1/feedback',interviewer,'POST',review,'https://elsewhere.example')).status,403);
  assert.equal((await request('/api/interviews/1/feedback',interviewer,'POST',review)).status,201);
  assert.equal((await request('/api/interviews/1',hr)).json().feedback[0].comment,review.comment);
  assert.equal((await request('/auth/logout',interviewer,'POST')).status,204);
  assert.equal((await request('/api/interviews',interviewer)).status,401);
});

test('server data directory, validated uploads, WAL snapshot and isolated restore preserve business data and invalidate old sessions',async t=>{
  const temp=await mkdtemp(join(tmpdir(),'recruitment-stage9-'));
  const servers=[];
  t.after(async()=>{
    await Promise.all(servers.map(stop));
    await rm(temp,{recursive:true,force:true});
  });
  const dataRoot=join(temp,'run');
  const source=storagePaths(dataRoot);
  let ownerUser=1;
  const start=async root=>{
    const app=createApp({dataRoot:root,authenticate:()=>({organizationId:'internal',userId:ownerUser})});
    const base='http://127.0.0.1:'+await listen(app.server);
    servers.push(app.server);
    return {...app,request:(path,method='GET',data)=>fetch(base+path,{
      method,headers:{'Content-Type':'application/json'},body:data&&JSON.stringify(data)
    })};
  };
  const app=await start(dataRoot);
  app.db.exec(`
    INSERT INTO users VALUES (1,'虚构 HR',1),(2,'虚构面试官',1);
    INSERT INTO memberships VALUES (1,'internal','hr',1),(2,'internal','interviewer',1);
    INSERT INTO pxb_accounts VALUES (1,'101','101');
    INSERT INTO login_sessions VALUES ('fake-session-hash',1,9999999999);
    INSERT INTO jobs(id,title) VALUES (1,'虚构备份岗位');
  `);
  const bytes=Buffer.from('姓名：虚构备份候选人\n技能：可用性测试\n工作经历：模拟项目', 'utf8');
  const upload=(filename,content)=>app.request('/api/resumes','POST',{
    filename,base64:content.toString('base64'),job_id:1
  });
  assert.equal((await upload('wrong.pdf',bytes)).status,415);
  assert.equal((await upload('wrong.docx',bytes)).status,415);
  assert.equal((await upload('../invalid.txt',bytes)).status,400);
  const response=await upload('简历.txt',bytes);
  assert.equal(response.status,201);
  const {resume}=await response.json();
  assert.equal(resume.parse_status,'parsed');
  assert.equal((await app.request(`/api/resumes/${resume.id}/auto`,'POST',{confirm_external:false})).status,200);
  app.db.exec(`INSERT INTO score_tasks(batch_id,author_id,application_id,source_version,base_url,model,state,lease_until)
    VALUES ('backup-fixture',1,1,'{}','https://fixture.invalid','mock','running',9999999999)`);
  const second=await upload('作品集.txt',Buffer.from('虚构案例：整理信息架构','utf8'));
  assert.equal(second.status,201);
  await writeFile(source.model,'AI_API_KEY="fictional-restore-fixture"\n',{flag:'wx'});
  assert.ok((await readFile(source.database+'-wal')).length>32);
  ownerUser=2;
  assert.equal((await app.request(`/api/resumes/${resume.id}/download`)).status,403);
  ownerUser=1;
  const backupPath=join(temp,'backup');
  assert.deepEqual(await createBackup(source,backupPath),{organization:'internal',schema:11,attachments:2});
  await assert.rejects(createBackup(source,backupPath),{code:'EEXIST'});
  await assert.rejects(createBackup(source,join(dataRoot,'nested')),/源目录之外/);
  const restoredRoot=join(temp,'restored');
  assert.deepEqual(await restoreBackup(backupPath,restoredRoot),{organization:'internal',schema:11,attachments:2});
  await assert.rejects(restoreBackup(backupPath,restoredRoot),{code:'EEXIST'});
  await assert.rejects(restoreBackup(backupPath,dataRoot),{code:'EEXIST'});
  const restored=await start(restoredRoot);
  assert.equal(restored.db.prepare('SELECT COUNT(*) n FROM login_sessions').get().n,0);
  assert.equal(restored.db.prepare('SELECT state FROM score_tasks').get().state,'skipped');
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM login_sessions').get().n,1);
  assert.equal(restored.db.prepare('SELECT COUNT(*) n FROM candidates').get().n,1);
  assert.equal(restored.db.prepare('SELECT COUNT(*) n FROM applications').get().n,1);
  const download=await restored.request(`/api/resumes/${resume.id}/download`);
  assert.equal(download.status,200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),bytes);
  assert.equal(await readFile(storagePaths(restoredRoot).model,'utf8'),'AI_API_KEY="fictional-restore-fixture"\n');
  assert.equal(restored.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.equal(restored.db.prepare('PRAGMA foreign_key_check').all().length,0);

  const manifest=JSON.parse(await readFile(join(backupPath,'manifest.json'),'utf8'));
  await writeFile(join(backupPath,'resumes',Object.keys(manifest.files)[0]),'corrupted fixture');
  const rejected=join(temp,'rejected');
  await assert.rejects(restoreBackup(backupPath,rejected),/简历文件校验失败/);
  await assert.rejects(readFile(join(rejected,'recruitment.sqlite')),{code:'ENOENT'});
});

test('server scoring survives a client disconnect and worker restart, bounds model calls to three, and retries only when submitted again',async t=>{
  const dataRoot=await mkdtemp(join(tmpdir(),'recruitment-score-'));
  const servers=[];
  let releaseFirst;
  const gate=new Promise(resolve=>{releaseFirst=resolve;});
  t.after(async()=>{
    releaseFirst();
    await Promise.all(servers.filter(server=>server.listening).map(stop));
    await rm(dataRoot,{recursive:true,force:true});
  });
  const evidence='完成可用性测试并整理改进建议';
  const calls=[];
  let timeout=true,active=0,highest=0,userId=1;
  async function fetcher(url,options){
    assert.equal(url,'https://fixture.invalid/v1/chat/completions');
    const data=JSON.parse(JSON.parse(options.body).messages[1].content);
    const name=data.resume_text.split('\n')[0];
    calls.push(name);
    active++;
    highest=Math.max(highest,active);
    try {
      if(['虚构甲','虚构乙','虚构丙'].includes(name))await gate;
      if(name==='虚构乙'&&timeout)throw Object.assign(Error('fixture timeout'),{name:'TimeoutError'});
      const content=JSON.stringify({dimensions:[{name:'核心技能',score_percent:85,assessment:'match',
        evidence:[evidence],reason:'已有模拟证据'}],reasoning:'虚构数据演练',risks:[],verification:[]});
      return Response.json({choices:[{message:{content}}]});
    } finally {active--;}
  }
  const start=async()=>{
    const app=createApp({dataRoot,modelOptions:{fetcher},
      authenticate:()=>({organizationId:'internal',userId})});
    const base='http://127.0.0.1:'+await listen(app.server);
    servers.push(app.server);
    return {...app,api:async(path,status,body)=>{
      const res=await fetch(base+path,{method:body?'POST':'GET',headers:{'content-type':'application/json'},
        body:body&&JSON.stringify(body)});
      const data=await res.json();
      assert.equal(res.status,status,JSON.stringify(data));
      return data;
    }};
  };
  const waitFor=async predicate=>{
    for(let attempt=0;attempt<120;attempt++){
      const value=await predicate();
      if(value)return value;
      await delay(50);
    }
    assert.fail('评分队列没有在测试时限内完成');
  };
  const initial=await start();
  initial.db.exec(`
    INSERT INTO users VALUES (1,'虚构 HR',1),(2,'虚构面试官',1),(3,'另一个虚构 HR',1);
    INSERT INTO memberships VALUES (1,'internal','hr',1),(2,'internal','interviewer',1),(3,'internal','hr',1);
    INSERT INTO jobs(id,title,jd,criteria_json) VALUES (1,'产品设计师','负责产品可用性测试','[{"name":"核心技能","weight":100}]');
    INSERT INTO candidates(id,name,resume_text) VALUES
      (1,'虚构甲','虚构甲'||char(10)||'技能：完成可用性测试并整理改进建议，编写测试报告与交互设计方案。'),
      (2,'虚构乙','虚构乙'||char(10)||'技能：完成可用性测试并整理改进建议，编写测试报告与交互设计方案。'),
      (3,'虚构丙','虚构丙'||char(10)||'技能：完成可用性测试并整理改进建议，编写测试报告与交互设计方案。'),
      (4,'虚构丁','虚构丁'||char(10)||'技能：完成可用性测试并整理改进建议，编写测试报告与交互设计方案。'),
      (5,'虚构戊','虚构戊'||char(10)||'技能：完成可用性测试并整理改进建议，编写测试报告与交互设计方案。');
    INSERT INTO applications(id,job_id,candidate_id,status) VALUES (1,1,1,'待沟通'),(2,1,2,'待沟通'),(3,1,3,'待沟通'),(4,1,4,'待沟通'),(5,1,5,'待沟通');
  `);
  await initial.api('/api/model/settings',200,{baseURL:'https://fixture.invalid/v1',model:'mock',apiKey:'mock-key'});
  const submission={confirm_external:true,expected_base_url:'https://fixture.invalid/v1',expected_model:'mock'};
  assert.equal((await initial.api('/api/score-tasks',202,{...submission,application_ids:[1,2,3,4,5]})).added,5);
  await waitFor(()=>calls.length===3);
  await initial.api('/api/score-tasks',409,{...submission,application_ids:[1]});
  const progress=await initial.api('/api/score-tasks',200);
  assert.equal(progress.filter(row=>row.state==='queued').length,2);
  assert.equal(progress.filter(row=>row.state==='running').length,3);
  userId=2;
  await initial.api('/api/score-tasks',403);
  userId=3;
  assert.deepEqual(await initial.api('/api/score-tasks',200),[]);
  userId=1;

  const stopped=once(initial.server,'close');
  initial.shutdown();
  await stopped;
  const restarted=await start();
  assert.equal((await restarted.api('/api/score-tasks',200)).filter(row=>row.state==='queued').length,2);
  releaseFirst();
  const complete=await waitFor(async()=>{
    const rows=await restarted.api('/api/score-tasks',200);
    return rows.every(row=>!['queued','running'].includes(row.state))&&rows;
  });
  assert.deepEqual([...calls].sort(),['虚构甲','虚构乙','虚构丙','虚构丁','虚构戊'].sort());
  assert.equal(highest,3);
  assert.equal(complete.filter(row=>row.state==='success').length,4);
  assert.match(complete.find(row=>row.application_id===2).error,/超时/);
  assert.equal(restarted.db.prepare('SELECT COUNT(*) n FROM evaluations').get().n,4);
  timeout=false;
  await restarted.api('/api/score-tasks',202,{...submission,application_ids:[2]});
  await waitFor(()=>restarted.db.prepare('SELECT COUNT(*) n FROM evaluations').get().n===5);
  assert.equal(calls.filter(name=>name==='虚构乙').length,2);
});
