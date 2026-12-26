import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request as httpRequest} from 'node:http';
import test from 'node:test';
import {pxbConfig,readPxbConfig} from '../src/pxb-auth.js';
import {configurePxbMember,listPxbMembers} from '../src/pxb-members.js';
import {syncDirectory} from '../src/pxb-roster.js';
import {createApp} from '../src/server.js';
import {pxbFixture} from './pxb-fixture.js';

const cookieList = response => response.headers.getSetCookie();
const cookieValue = (response, type) => cookieList(response).find(value=>value.includes('_'+type+'='))?.split(';')[0];

async function setup(t,options) {
  const fixture=await pxbFixture(options);
  t.after(()=>fixture.stop());
  const {base}=fixture;
  const call=(path,options={})=>fetch(base+path,{redirect:'manual',...options});
  async function start(account,target='/'){
    const began=await call('/auth/login?return_to='+encodeURIComponent(target));
    assert.equal(began.status,303);
    assert.match(cookieList(began)[0],/HttpOnly; SameSite=Lax; Max-Age=600/);
    const url=new URL(began.headers.get('location'));
    assert.equal(url.origin,new URL(fixture.provider.as).origin);
    assert.equal(url.searchParams.get('code_challenge_method'),'S256');
    assert.equal(url.searchParams.has('client_secret'),false);
    url.searchParams.set('account',account);
    const response=await fetch(url,{redirect:'manual'});
    assert.equal(response.status,303);
    const callback=new URL(response.headers.get('location'));
    const cookie=cookieValue(began,'login');
    return {callback,cookie,finish:(params=callback,transaction=cookie)=>fetch(params,{redirect:'manual',headers:{cookie:transaction||''}})};
  }
  const login=async(account,target)=>{
    const attempt=await start(account,target),res=await attempt.finish();
    return {res,cookie:cookieValue(res,'session'),attempt};
  };
  async function request(path,cookie,status,method='GET',body,origin=base){
    const res=await call(path,{method,headers:{cookie:cookie||'',origin,'content-type':'application/json',
      'x-user-id':'1','x-role':'hr','x-forwarded-proto':'https'},body:body&&JSON.stringify(body)});
    const data=res.status===204?null:await res.json();
    assert.equal(res.status,status,path+' '+JSON.stringify(data).slice(0,250));
    return data;
  }
  return {...fixture,call,start,login,request,operator:(action,subject,role)=>
    configurePxbMember(fixture.db,{issuer:fixture.provider.as,action,subject,role})};
}

test('PXB code flow: HR assigns, interviewer sees necessary material and edits own feedback',async t=>{
  const {base,login,request,call,db}=await setup(t);
  assert.equal((await call('/login')).status,200);
  await request('/api/overview','',401);
  const hr=await login('hr','/interviews');
  assert.equal(hr.res.headers.get('location'),'/interviews');
  assert.match(cookieList(hr.res)[1],/HttpOnly; SameSite=Lax; Max-Age=28800/);
  assert.ok(hr.cookie);
  assert.equal((await request('/api/session',hr.cookie,200)).user.role,'hr');
  await request('/api/overview',hr.cookie,200);
  const interviewer=await login('interviewer');
  assert.equal((await request('/api/session',interviewer.cookie,200)).user.name,'模拟面试官');
  const list=await request('/api/interviews',interviewer.cookie,200);
  assert.deepEqual(list.map(i=>i.id),[1]);
  const data=await request('/api/interviews/1',interviewer.cookie,200);
  assert.equal(data.candidate_name,'许知遥（虚构）');
  assert.deepEqual(data.skills,['产品原型','可用性测试']);
  assert.ok(data.jd&&data.questions.length===1);
  assert.doesNotMatch(JSON.stringify(data),/INTERNAL-|contact_json|salary_range|notes|resume_text/);
  await request('/api/interviews/2',interviewer.cookie,404);
  const feedback={rating:82,comment:'演示反馈',conclusion:'通过',author_id:1};
  await request('/api/interviews/1/feedback',interviewer.cookie,403,'POST',feedback,'https://elsewhere.example');
  const row=await request('/api/interviews/1/feedback',interviewer.cookie,201,'POST',feedback);
  assert.equal(row.author_id,2);
  await request('/api/feedback/'+row.id,interviewer.cookie,200,'PATCH',{rating:90});
  assert.equal((await request('/api/interviews/1',hr.cookie,200)).feedback[0].rating,90);
  const hrFeedback=await request('/api/interviews/1/feedback',hr.cookie,201,'POST',feedback);
  await request('/api/feedback/'+hrFeedback.id,interviewer.cookie,404,'PATCH',{rating:99});
  for(const path of ['/api/overview','/api/jobs','/api/candidates','/api/resumes/1/download','/api/model/status']){
    await request(path,interviewer.cookie,403);
  }
  await request('/api/assistant/chat',interviewer.cookie,403,'POST',{message:'test'});
  await request('/api/applications/1',interviewer.cookie,403,'PATCH',{status:'offer'});
  await request('/api/resumes/folder/scan',hr.cookie,403,'POST',{path:'fixture'});
  await request('/api/interviews/2',hr.cookie,200,'PATCH',{assigned_user_id:2});
  assert.deepEqual((await request('/api/interviews',interviewer.cookie,200)).map(i=>i.id),[1,2]);
  await request('/api/interviews/1',hr.cookie,200,'PATCH',{assigned_user_id:null});
  await request('/api/interviews/1',interviewer.cookie,404);
  await request('/api/feedback/'+row.id,interviewer.cookie,404,'PATCH',{rating:99});
  assert.ok(!Object.values(db.prepare('SELECT * FROM login_sessions LIMIT 1').get()).includes(hr.cookie.split('=')[1]));
  const logout=await call('/auth/logout',{method:'POST',headers:{cookie:hr.cookie,origin:base}});
  assert.equal(logout.status,204);
  assert.match(cookieList(logout)[0],/Max-Age=0/);
  await request('/api/overview',hr.cookie,401);
});

test('first login registers only the stable A1 identity and local operations grant, revoke and disable',async t=>{
  const {db,provider,login,operator,request}=await setup(t,{seeded:false});
  const first=await login('pending','//example.com');
  assert.equal(first.res.headers.get('location'),'/');
  assert.equal((await request('/api/session',first.cookie,200)).user.role,'candidate');
  await request('/api/overview',first.cookie,403);
  await request('/api/members',first.cookie,403);
  const member=listPxbMembers(db,provider.as)[0];
  assert.equal(member.student_id,'103');
  assert.ok(member.id>0);
  assert.equal(member.role,null);
  assert.equal((await login('foreign')).res.headers.get('location'),'/login?error=access');
  assert.equal(listPxbMembers(db,provider.as).length,1);
  assert.throws(()=>operator('grant',member.subject,'admin'));
  operator('grant',member.subject,'interviewer');
  const authorized=await login('pending','//example.com');
  assert.equal(authorized.res.headers.get('location'),'/');
  assert.equal((await request('/api/session',authorized.cookie,200)).user.role,'interviewer');
  operator('revoke',member.subject);
  await request('/api/interviews',authorized.cookie,401);
  const renewed=await login('pending');
  assert.ok(renewed.cookie);
  operator('disable',member.subject);
  await request('/api/interviews',renewed.cookie,401);
  assert.equal((await login('pending')).res.headers.get('location'),'/login?error=access');
  assert.equal(listPxbMembers(db,provider.as)[0].user_enabled,0);
  assert.deepEqual(db.prepare('SELECT action FROM identity_audit ORDER BY id').all().map(row=>row.action),
    ['registered','candidate_login','grant_interviewer','login','revoke','login','disable']);
});

test('callbacks are browser-bound and one-time, and incorrect state or authorization code fails',async t=>{
  const {start,login}=await setup(t);
  const first=await start('hr');
  assert.equal((await first.finish(first.callback,'')).headers.get('location'),'/login?error=failed');
  const success=await first.finish();
  assert.ok(cookieValue(success,'session'));
  assert.equal((await first.finish()).headers.get('location'),'/login?error=failed');
  const second=await start('hr');
  const invalid=new URL(second.callback);
  invalid.searchParams.set('state','invalid');
  assert.equal((await second.finish(invalid)).headers.get('location'),'/login?error=failed');
  assert.equal((await second.finish()).headers.get('location'),'/login?error=failed');
  const third=await start('hr');
  third.callback.searchParams.set('code','invalid');
  assert.equal((await third.finish()).headers.get('location'),'/login?error=failed');
  const duplicate=await start('hr');
  duplicate.callback.searchParams.append('state',duplicate.callback.searchParams.get('state'));
  assert.equal((await duplicate.finish()).headers.get('location'),'/login?error=failed');
  assert.ok((await login('hr')).cookie);
});

test('bad signed claims and signatures fail, while PXB UserInfo-only responses require a valid stable identity',async t=>{
  const {login,provider,db}=await setup(t);
  for(const behavior of [
    {signature:'invalid'}, {alg:'none'}, {claims:{nonce:'invalid'}}, {claims:{aud:'another-app'}},
    {claims:{iss:'https://elsewhere.example/'}}, {claims:{exp:1}}, {claims:{sub:''}},
    {userInfo:{sub:'different'}}, {authorizationError:true}
  ]){
    provider.change(behavior);
    const response=await login('hr');
    assert.equal(response.res.headers.get('location'),'/login?error=failed',JSON.stringify(behavior));
    assert.equal(response.cookie,undefined);
  }
  provider.change({omitIdToken:true,userInfo:{sub:undefined}});
  assert.equal((await login('hr')).res.headers.get('location'),'/login?error=failed');
  for (const behavior of [
    {claims:{pxb_root_company_id:202}}, {userInfo:{pxb_student_id:0}},
    {omitIdToken:true,userInfo:{sub:'member-with-conflicting-student-id'}}
  ]){
    provider.change(behavior);
    assert.equal((await login('hr')).res.headers.get('location'),'/login?error=access');
  }
  provider.change({omitIdToken:true});
  assert.ok((await login('hr')).cookie);
  assert.equal(db.prepare("SELECT count(*) n FROM identity_audit WHERE action='userinfo_only'").get().n,1);
  provider.change({claims:{iss:provider.as.slice(0,-1)}});
  assert.ok((await login('hr')).cookie);
});

test('expiry and same-origin enforcement: spoofed proxy headers do not authorize writes',async t=>{
  const {login,db,call,base,request}=await setup(t);
  const {cookie}=await login('hr');
  for (const headers of [{cookie},{cookie,origin:'https://outside.example','x-forwarded-host':new URL(base).host}]){
    assert.equal((await call('/auth/logout',{method:'POST',headers})).status,403);
  }
  assert.equal((await call('/auth/logout',{headers:{cookie}})).status,405);
  await request('/api/overview',cookie,200);
  db.exec('UPDATE login_sessions SET expires_at=1');
  await request('/api/overview',cookie,401);
  assert.equal((await request('/api/session',cookie,200)).user,null);
});

test('real-mode configuration requires HTTPS and emits secure host-only cookies without contacting PXB',async t=>{
  const env={PXB_CLIENT_ID:'test-client',PXB_CLIENT_SECRET:'test-secret',
    PXB_REDIRECT_URI:'https://recruitment.example/auth/callback',PXB_COMPANY_ID:'101'};
  assert.equal(readPxbConfig({}),null);
  assert.equal(readPxbConfig({...env,PXB_COMPANY_ID:undefined}).companyId,'1861');
  assert.throws(()=>readPxbConfig({...env,PXB_REDIRECT_URI:'http://127.0.0.1/auth/callback'}));
  assert.throws(()=>readPxbConfig({...env,PXB_COMPANY_ID:'A10001'}));
  assert.throws(()=>pxbConfig({clientId:'id',clientSecret:'secret',companyId:'101',
    redirectUri:'http://127.0.0.1/auth/callback',mockIssuer:'http://192.0.2.1/'}));
  const pxb=readPxbConfig(env);
  const {server}=createApp({databasePath:':memory:',pxb});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  assert.equal((await fetch(base+'/api/session',{headers:{'x-forwarded-host':pxb.host}})).status,421);
  const response=await new Promise((resolve,reject)=>{
    const req=httpRequest(base+'/auth/logout',{method:'POST',headers:{host:pxb.host,origin:pxb.origin}},res=>{
      res.resume();
      resolve(res);
    });
    req.on('error',reject);
    req.end();
  });
  assert.equal(response.statusCode,204);
  assert.equal(response.headers['set-cookie'].length,2);
  for(const cookie of response.headers['set-cookie']){
    assert.match(cookie,/^__Host-recruitment_.*; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0; Secure$/);
    assert.doesNotMatch(cookie,/Domain=/i);
  }
});

test('HR imports a scoped roster, verifies first login, grants and removes interviewer access',async t=>{
  const {login,request,db}=await setup(t);
  const hr=(await login('hr')).cookie;
  const api='/api/members';
  const upload=(text,status=200)=>request(api+'/import',hr,status,'POST',{company:'101',text});
  const csv='\ufeff学员ID,姓名,根企业ID\r\n103,"王,明",101\r\n104,停用,101';
  assert.deepEqual(await upload(csv),{added:1,updated:1,unchanged:0});
  assert.equal((await upload(csv)).unchanged,2);
  await upload(csv+'\r\n107,他人,202',400);
  await upload('姓名\t学员ID\n甲\t108\n乙\t108',400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pxb_accounts').get().n,4);
  const list=async()=> (await request(api,hr,200)).members;
  const member=(await list()).find(m=>m.student_id==='103');
  assert.equal(member.verified,0);
  assert.equal(member.role,null);
  const assign=(id,action,status=200)=>request(api+'/interviewer',hr,status,'POST',{id,action});
  await assign(member.id,'grant',403);
  await assign(1,'remove',403);
  await assign(4,'grant',403);
  const first=await login('pending');
  assert.equal((await request('/api/session',first.cookie,200)).user.id,member.id);
  await request(api+'/interviewer',first.cookie,403,'POST',{id:member.id,action:'grant'});
  await assign(member.id,'grant');
  await request('/api/interviews',first.cookie,401);
  const second=await login('pending');
  assert.equal((await request('/api/session',second.cookie,200)).user.role,'interviewer');
  await request(api,second.cookie,403);
  await upload('学员ID\t姓名\n103\t新姓名');
  assert.ok((await request('/api/interviewers',hr,200)).some(m=>m.id===member.id&&m.name==='新姓名'));
  await assign(member.id,'remove');
  await request('/api/interviews',second.cookie,401);
  assert.equal((await list()).find(m=>m.id===member.id).member_enabled,0);
  const revoked=await login('pending');
  assert.equal((await request('/api/session',revoked.cookie,200)).user.role,'candidate');
  await request('/api/interviews',revoked.cookie,403);
  await request('/api/overview',revoked.cookie,403);
});

test('candidate owns a single profile, sees only personal schedules and can be granted HR',async t=>{
  const {db,login,request}=await setup(t);
  const hr=(await login('hr')).cookie;
  const employee=(await login('pending')).cookie;
  const id=(await request('/api/session',employee,200)).user.id;
  const api='/api/my-applications';
  assert.deepEqual(await request(api,employee,200),[]);
  const profile=db.prepare('SELECT candidate_id FROM pxb_candidates WHERE user_id=?').get(id);
  db.prepare('UPDATE applications SET candidate_id=? WHERE id=1').run(profile.candidate_id);
  const rows=await request(api+'?candidate_id=2',employee,200);
  assert.equal(rows.length,1);
  assert.equal(rows[0].method,'视频面试');
  assert.deepEqual(Object.keys(rows[0]).sort(),['interview_status','method','round','scheduled_at','status','title']);
  await request('/api/candidates',employee,403);
  const role='/api/members/role',grant={id,action:'grant',role:'hr'};
  await request(role,employee,403,'POST',grant);
  await request(role,hr,403,'POST',{...grant,id:1,action:'remove'});
  await request(role,hr,200,'POST',grant);
  await request(api,employee,401);
  const promoted=(await login('pending')).cookie;
  await request('/api/members',promoted,200);
  await request(role,hr,200,'POST',{...grant,action:'remove'});
  await request('/api/members',promoted,401);
  assert.deepEqual(await request(api,(await login('pending')).cookie,200),rows);
  assert.equal(db.prepare('SELECT count(*) n FROM pxb_candidates').get().n,1);
  await request('/api/members/sync',hr,503,'POST',{});
});

test('directory fetch validates all pages before importing and keeps existing roles',async t=>{
  const {db}=await setup(t);
  const config={companyId:'101',directory:{url:'https://example.org/directory',token:'fixture'}};
  const authorize=()=>({id:1,role:'hr'});
  const load=other=>async (url,opts)=>{
    const q=new URL(url).searchParams;
    assert.equal(q.get('pxb_root_company_id'),'101');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.Authorization,'Bearer fixture');
    const first=q.get('page')==='1';
    return Response.json({total:2,items:[{name:'测试',pxb_student_id:first?200:201,
      pxb_root_company_id:first?'101':other}]});
  };
  await assert.rejects(syncDirectory(db,config,authorize,load('102')),{status:502});
  await assert.rejects(syncDirectory(db,config,()=>({role:'candidate'}),load('101')),{status:403});
  assert.equal(db.prepare('SELECT count(*) n FROM pxb_accounts').get().n,3);
  assert.equal((await syncDirectory(db,config,authorize,load('101'))).added,2);
  assert.equal((await syncDirectory(db,config,authorize,load('101'))).unchanged,2);
  assert.equal(db.prepare('SELECT role FROM memberships WHERE user_id=1').get().role,'hr');
});
