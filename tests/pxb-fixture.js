import {createServer} from 'node:http';
import {createHash, generateKeyPairSync, randomUUID, sign} from 'node:crypto';
import {once} from 'node:events';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createApp} from '../src/server.js';
import {pxbConfig} from '../src/pxb-auth.js';

const clientId='recruitment-local-demo';
const clientSecret='fixture-only';
const companyId='101';
const accounts={
  hr:{sub:'pxb.sub.101',name:'模拟 HR',pxb_student_id:101,pxb_role:'student'},
  interviewer:{sub:'pxb.sub.102',name:'模拟面试官',pxb_student_id:102,pxb_role:'student'},
  pending:{sub:'pxb.sub.103',name:'模拟待授权员工',pxb_student_id:103,pxb_role:'super_manager'},
  disabled:{sub:'pxb.sub.104',name:'模拟停用员工',pxb_student_id:104,pxb_role:'super_manager'},
  foreign:{sub:'pxb.sub.105',name:'模拟其他企业员工',pxb_student_id:105,pxb_root_company_id:202}
};
const encode = item => Buffer.from(JSON.stringify(item)).toString('base64url');
function listen(server,port) {
  const ready=once(server,'listening');
  server.listen(port,'127.0.0.1');
  return ready;
}
const address=server=>'http://127.0.0.1:'+server.address().port;
const close=server=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));

async function mockProvider(port, callback) {
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const jwk={...publicKey.export({format:'jwk'}),kid:'demo',alg:'RS256',use:'sig'};
  const codes=new Map(), tokens=new Map();
  let behavior={};
  const server=createServer(async (req,res)=>{
    const origin=address(server);
    const url=new URL(req.url,origin);
    const params=url.searchParams;
    const json=(data,status=200)=>{
      res.writeHead(status,{'Content-Type':'application/json'});
      res.end(JSON.stringify(data));
    };
    if(url.pathname==='/oauth/discovery.php'){
      return json({issuer:origin+'/',authorization_endpoint:origin+'/oauth/authorize.php',
        token_endpoint:origin+'/oauth/token.php',userinfo_endpoint:origin+'/oauth/userinfo.php',
        jwks_uri:origin+'/oauth/jwks.php',id_token_signing_alg_values_supported:['RS256']});
    }
    if(url.pathname==='/oauth/jwks.php')return json({keys:[jwk]});
    if(url.pathname==='/oauth/authorize.php'){
      if(params.get('client_id')!==clientId||params.get('redirect_uri')!==callback||
          params.get('response_type')!=='code'||params.get('code_challenge_method')!=='S256'||
          params.get('scope')!=='openid profile pxb'||!params.get('state')||!params.get('nonce')||
          !params.get('code_challenge'))return json({error:'invalid_request'},400);
      const account=params.get('account');
      if(!account){
        const choices=Object.entries(accounts).map(([key,value])=>{
          params.set('account',key);
          return `<a href="/oauth/authorize.php?${params.toString().replaceAll('&','&amp;')}">${value.name}</a>`;
        }).join('');
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
        return res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>模拟培训宝</title>
          <style>body{font:16px system-ui;background:#f2f7f4;color:#203c2f;margin:12vh auto;padding:20px;max-width:480px} main{background:white;padding:26px;border-radius:12px} a{display:block;margin:12px 0;padding:12px;border:1px solid #dbe9e1;border-radius:6px;color:#286b4a}</style>
          <main><h1>模拟培训宝登录</h1><p>选择一个虚构账号</p>${choices}</main></html>`);
      }
      if(!Object.hasOwn(accounts,account))return json({error:'unknown_account'},400);
      const code=randomUUID();
      codes.set(code,{account,nonce:params.get('nonce'),challenge:params.get('code_challenge')});
      const location=new URL(callback);
      location.searchParams.set('state',params.get('state'));
      if(behavior.authorizationError)location.searchParams.set('error','access_denied');
      else location.searchParams.set('code',code);
      res.writeHead(303,{Location:location.href});
      return res.end();
    }
    if(url.pathname==='/oauth/token.php'&&req.method==='POST'){
      let body='';
      for await(const chunk of req)body+=chunk;
      const form=new URLSearchParams(body);
      const code=form.get('code'),attempt=codes.get(code);
      codes.delete(code);
      if(!attempt||form.get('grant_type')!=='authorization_code'||
          form.get('client_id')!==clientId||form.get('client_secret')!==clientSecret||
          form.get('redirect_uri')!==callback||
          createHash('sha256').update(form.get('code_verifier')||'').digest('base64url')!==attempt.challenge) {
        return json({error:'invalid_grant'},400);
      }
      const token=randomUUID();
      const info={iss:origin+'/',pxb_root_company_id:101,...accounts[attempt.account]};
      const now=Math.floor(Date.now()/1000);
      const claims={...info,aud:clientId,exp:now+600,iat:now,nonce:attempt.nonce,...behavior.claims};
      const data=encode({alg:behavior.alg??'RS256',kid:'demo'})+'.'+encode(claims);
      const signature=behavior.signature ?? sign('RSA-SHA256',Buffer.from(data),privateKey).toString('base64url');
      const idToken=behavior.omitIdToken?{}:{id_token:data+'.'+signature};
      tokens.set(token,{...info,...behavior.userInfo});
      return json({access_token:token,token_type:'Bearer',expires_in:600,...idToken});
    }
    if(url.pathname==='/oauth/userinfo.php'){
      const profile=tokens.get(req.headers.authorization?.replace(/^Bearer /,''));
      if(!profile)return json({error:'invalid_token'},401);
      return json(profile);
    }
    json({error:'not_found'},404);
  });
  await listen(server,port);
  return {server,as:address(server)+'/',change:value=>{behavior=value;}};
}

function seed(db, issuer) {
  db.exec(`
    INSERT INTO users(id,name,enabled) VALUES (1,'模拟 HR',1),(2,'模拟面试官',1),(4,'模拟停用员工',0);
    INSERT INTO memberships VALUES (1,'internal','hr',1),(2,'internal','interviewer',1),(4,'internal','hr',0);
    INSERT INTO jobs(id,title,jd,salary_range) VALUES
      (1,'产品设计师','与研发协作，完成产品原型与可用性测试。','INTERNAL-SALARY'),
      (2,'内容运营','负责内容计划。','INTERNAL-SALARY');
    INSERT INTO candidates(id,name,contact_json,education,skills_json,resume_text) VALUES
      (1,'许知遥（虚构）','{"phone":"INTERNAL-PHONE"}','设计学本科','["产品原型","可用性测试"]','INTERNAL-RESUME'),
      (2,'林书禾（虚构）','{}','','[]','');
    INSERT INTO applications(id,job_id,candidate_id,status) VALUES (1,1,1,'待沟通'),(2,2,2,'待沟通');
    INSERT INTO interview_outlines(id,application_id,content_json) VALUES
      (1,1,'{"questions":[{"question":"请介绍一次根据用户反馈调整原型的经历。"}]}');
    INSERT INTO interviews(id,application_id,round,scheduled_at,interviewer,method,notes,assigned_user_id,outline_id) VALUES
      (1,1,1,'2027-01-05T02:00:00.000Z','模拟面试官','视频面试','INTERNAL-NOTES',2,1),
      (2,2,1,'2027-01-06T02:00:00.000Z','待关联','现场面试','INTERNAL-NOTES',NULL,NULL);
  `);
  for(const [id,key] of [[1,'hr'],[2,'interviewer'],[4,'disabled']]){
    db.prepare('INSERT INTO external_identities VALUES (?,?,?,?)').run('pxb',issuer.slice(0,-1),accounts[key].sub,id);
    db.prepare('INSERT INTO pxb_accounts VALUES (?,?,?)').run(id,companyId,String(accounts[key].pxb_student_id));
  }
}

export async function pxbFixture({appPort=0, providerPort=0, seeded=true, httpsOrigin}={}) {
  if(process.env.NODE_ENV==='production')throw Error('模拟登录仅供本地测试');
  if(!appPort){
    const reservation=createServer();
    await listen(reservation,0);
    appPort=reservation.address().port;
    await close(reservation);
  }
  const base='http://127.0.0.1:'+appPort;
  const redirectUri=(httpsOrigin??base)+'/auth/callback';
  const provider=await mockProvider(providerPort,redirectUri);
  try{
    const pxb=pxbConfig({clientId,clientSecret,companyId,redirectUri,mockIssuer:provider.as});
    const {server,db}=createApp({databasePath:':memory:',pxb});
    if(seeded)seed(db,provider.as);
    await listen(server,appPort);
    return {base,db,provider,stop:async()=>{await Promise.all([close(server),close(provider.server)]);}};
  }catch(error){
    await close(provider.server);
    throw error;
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const fixture=await pxbFixture({appPort:18768,providerPort:18769});
  console.log('模拟验收地址 '+fixture.base);
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>fixture.stop());
}
