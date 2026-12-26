import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { openDatabase } from '../src/db.js';
import { createApp } from '../src/server.js';
import { publicModelStatus } from '../src/model-config.js';

test('schema migration, constraints and shutdown/restart persistence',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'recruitment-test-'));
  const path=join(directory,'test.sqlite');
  try {
    const db=openDatabase(path);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,11);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").get().n,23);
    db.prepare('INSERT INTO settings VALUES (?,?)').run('test-only','fictional-demo');
    db.prepare('INSERT INTO jobs (title) VALUES (?)').run('虚构测试岗位');
    db.prepare('INSERT INTO candidates (name) VALUES (?)').run('虚构测试人员');
    db.exec('INSERT INTO applications (job_id,candidate_id) VALUES (1,1)');
    assert.throws(()=>db.exec('INSERT INTO applications (job_id,candidate_id) VALUES (1,1)'));
    assert.throws(()=>db.exec('INSERT INTO applications (job_id,candidate_id) VALUES (99,1)'));
    db.close();
    const reopened=openDatabase(path);
    assert.equal(reopened.prepare("SELECT value FROM settings WHERE key='test-only'").get().value,'fictional-demo');
    assert.equal(reopened.prepare('SELECT title FROM jobs').get().title,'虚构测试岗位');
    assert.equal(reopened.prepare('SELECT status FROM applications').get().status,'待筛选');
    reopened.close();
  } finally { await rm(directory,{recursive:true,force:true}); }
});
test('HTTP routes, API, security and empty database',async()=>{
  const {server}=createApp({mode:'personal',databasePath:':memory:'});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base=`http://127.0.0.1:${server.address().port}`;
  try {
    for(const path of ['/','/jobs','/candidates','/pipeline','/interviews','/assistant']){
      const response=await fetch(base+path);assert.equal(response.status,200);assert.match(await response.text(),/招聘工作台/);
    }
    for(const path of ['/app.js','/assistant-dock.js','/styles.css','/favicon.svg'])assert.equal((await fetch(base+path)).status,200);
    assert.deepEqual(await (await fetch(base+'/api/health')).json(),{status:'ok',database:'ready',schemaVersion:11,build:'0.10-enterprise-2'});
    const summary=await (await fetch(base+'/api/overview')).json();assert.equal(summary.openJobs,0);assert.equal(summary.candidates,0);assert.equal(summary.screening,0);
    assert.equal((await (await fetch(base+'/api/model/status')).json()).available,false);
    assert.equal((await fetch(base+'/missing')).status,404);
    assert.equal((await fetch(base+'/api/overview',{method:'POST'})).status,405);
    assert.equal((await fetch(base+'/package.json')).status,404);
  }finally{server.close();await once(server,'close');}
});
test('public model config does not expose secrets',()=>{
  const status=publicModelStatus({AI_BASE_URL:'https://example.com/v1',AI_MODEL:'test',AI_API_KEY:'secret-only-test'});
  assert.equal(status.configured,true);assert.equal(status.available,false);assert.doesNotMatch(JSON.stringify(status),/secret-only-test|example.com/);
});
test('HTTP service restart retains a fictional test record',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'recruitment-service-test-'));
  const databasePath=join(directory,'service.sqlite');
  const start=async()=>{const app=createApp({mode:'personal',databasePath});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');return app;};
  const stop=async app=>{app.server.close();await once(app.server,'close');};
  try {
    const first=await start();
    try{first.db.prepare('INSERT INTO jobs (title) VALUES (?)').run('虚构重启测试岗位');}finally{await stop(first);}
    const second=await start();
    try{const response=await fetch(`http://127.0.0.1:${second.server.address().port}/api/overview`);assert.equal((await response.json()).openJobs,1);}finally{await stop(second);}
  }finally{await rm(directory,{recursive:true,force:true});}
});



