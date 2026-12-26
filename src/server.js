import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDatabase, getOverview } from './db.js';
import { handleRecruitment } from './recruitment.js';
import { createModelService } from './model-service.js';
import { createPhase3 } from './phase3.js';
import { createPhase4 } from './phase4.js';
import { createPhase5 } from './phase5.js';
import { createFolderImport } from './folder-import.js';

import {principal,interviewers,restrictedInterview} from './access.js';
import {roster, importRoster, assignRole, syncDirectory} from './pxb-roster.js';
import {createPxbAuth,readPxbConfig} from './pxb-auth.js';
import {storagePaths} from './storage-paths.js';
import {createScoreTasks} from './score-tasks.js';
const BUILD="0.10-enterprise-2";
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const routes = new Set(['/', '/jobs', '/candidates', '/pipeline', '/interviews', '/assistant', '/login', '/my-interviews']);
const assets = new Map([['/app.js','text/javascript; charset=utf-8'], ['/business.js','text/javascript; charset=utf-8'], ['/phase3-ui.js','text/javascript; charset=utf-8'], ['/import-task.js','text/javascript; charset=utf-8'], ['/score-task.js','text/javascript; charset=utf-8'], ['/phase4-ui.js','text/javascript; charset=utf-8'], ['/interview-state.js','text/javascript; charset=utf-8'], ['/phase5-ui.js','text/javascript; charset=utf-8'], ['/assistant-dock.js','text/javascript; charset=utf-8'], ['/styles.css','text/css; charset=utf-8'], ['/favicon.svg','image/svg+xml']]);
function json(res, status, data) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(data));
}
assets.set('/members.js','text/javascript; charset=utf-8');
assets.set('/workspaces.js','text/javascript; charset=utf-8');
assets.set('/server-score-task.js','text/javascript; charset=utf-8');
async function jsonBody(req,limit=512*1024){
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw Object.assign(new Error('请求必须使用 JSON'),{status:415});
  if(Number(req.headers['content-length'])>limit)throw Object.assign(new Error('请求内容过大'),{status:413});
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>limit)throw Object.assign(new Error('请求内容过大'),{status:413});chunks.push(chunk);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Object.assign(new Error('JSON 格式错误'),{status:400});}
}
export function createApp({databasePath,uploadDir,dataRoot,modelOptions={},folderPicker,
  mode='multi',owner='internal',authenticate,developmentUser,pxb} = {}) {
  if(!['personal','development','multi'].includes(mode)||typeof owner!=='string'||!/^[a-z0-9_-]{1,64}$/.test(owner))throw Error('Invalid scope');
  if(mode==='personal'&&(owner!=='internal'||process.env.NODE_ENV==='production'))throw Error('Personal scope required');
  if(mode==='development'&&(databasePath!==':memory:'||uploadDir||process.env.NODE_ENV==='production'||!(developmentUser>0)))throw Error('Development requires isolated fixtures');
  if(mode==='personal'&&dataRoot!==undefined)throw Error('Personal mode uses local storage');
  const expected=storagePaths(dataRoot,owner).database;
  databasePath??=expected;
  if(pxb&&(mode!=='multi'||authenticate||pxb.mock&&(databasePath!==':memory:'||process.env.NODE_ENV==='production')))throw Error('Invalid SSO mode');
  if(mode!=='personal'){
    if(uploadDir)throw Error('Storage override forbidden');
    if(databasePath!==':memory:'&&resolve(databasePath)!==expected)throw Error('Unexpected organization database');
    modelOptions={env:{},fetcher:modelOptions.fetcher};
  }
  const db = openDatabase(databasePath,owner);
  let syncing=false;
  const auth=pxb?createPxbAuth(db,owner,pxb):null;
  const scope={mode,owner,authenticate:auth?req=>{
    const user=auth.session(req);
    return user&&{organizationId:user.organization_id,userId:user.id};
  }:authenticate,developmentUser};
  const tempUpload=!uploadDir&&databasePath===':memory:'?mkdtempSync(resolve(tmpdir(),'recruitment-resumes-')):null;
  const dir=uploadDir||tempUpload||resolve(dirname(databasePath),'resumes');
  const model=createModelService({configPath:databasePath===':memory:'?undefined:resolve(dirname(databasePath),'model.env'),...modelOptions});
  const phase3=createPhase3(db,{uploadDir:dir,model,strictUploads:mode==='multi'});
  const scores=mode==='multi'?createScoreTasks(db,model,phase3):null;
  const folderImport=createFolderImport(db,{phase3,picker:folderPicker});
  const phase4=createPhase4(db,{model});
  const assistants=new Map();
  let activeUploads=0;
  const server = http.createServer(async (req,res) => {
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    let releaseUpload=false;
    try {
      const url = new URL(req.url,'http://localhost');const {pathname}=url;
      if(auth&&req.headers.host!==pxb.host)return json(res,421,{error:'请使用已登记的应用地址'});
      if(pathname==='/auth/login'||pathname==='/auth/callback'){
        if(req.method!=='GET')return json(res,405,{error:'不支持此操作'});
        if(!auth)return json(res,503,{error:'培训宝登录尚未配置'});
        if(pathname==='/auth/callback')return await auth.callback(req,res,url);
        try{return await auth.begin(req,res,url);}
        catch{res.writeHead(303,{Location:'/login?error=unavailable','Cache-Control':'no-store'});return res.end();}
      }
      if(pathname==='/auth/logout'){
        if(req.method!=='POST')return json(res,405,{error:'不支持此操作'});
        if(!auth)return json(res,503,{error:'培训宝登录尚未配置'});
        return auth.logout(req,res);
      }
      if(auth && pathname==='/api/my-applications' && req.method==='GET'){
        const identity=auth.session(req);
        if(!identity || identity.role)return json(res,identity?403:401,{error:'仅面试者可查看自己的安排'});
        const rows=db.prepare(`
          SELECT j.title,a.status,i.round,i.scheduled_at,i.method,i.status AS interview_status
          FROM pxb_candidates pc JOIN applications a ON a.candidate_id=pc.candidate_id
          JOIN jobs j ON j.id=a.job_id LEFT JOIN interviews i ON i.application_id=a.id
          WHERE pc.user_id=? AND a.archived_at IS NULL ORDER BY a.id DESC,i.scheduled_at DESC
        `).all(identity.id);
        return json(res,200,rows);
      }
      if(pathname==='/api/session'&&req.method==='GET'){
        const identity=auth?.session(req);
        if(identity && !identity.role) {
          return json(res,200,{mode,loginAvailable:true,user:{id:identity.id,name:identity.name,role:'candidate'}});
        }
        let user;
        try{user=await principal(db,req,scope);}
        catch(error){if(![401,403].includes(error.status))throw error;}
        return json(res,200,{mode,loginAvailable:!!auth,mock:pxb?.mock??false,
          user:user?{id:user.id,name:user.name,role:user.role}:null});
      }
      const business=/^\/api\/(members|interviewers|jobs|candidates|applications|resumes|model|settings|interviews|feedback|assistant|score-tasks)(\/|$)/.test(pathname);
      if(pathname.startsWith('/api/')&&pathname!=='/api/health'&&!business){
        const user=await principal(db,req,scope);
        if(user.role!=='hr')return json(res,403,{error:'没有访问权限'});
      }
      if(business){
        if(!['GET','POST','PATCH','DELETE'].includes(req.method))return json(res,405,{error:'不支持此操作'});
        if(req.method!=='GET'){
          if(auth)auth.checkWrite(req);
          else if(req.headers['sec-fetch-site']==='cross-site'||(req.headers.origin&&req.headers.origin!==`http://${req.headers.host}`))return json(res,403,{error:'拒绝跨站写入'});
        }
        const initial=await principal(db,req,scope);
        if(mode==='multi'&&pathname==='/api/resumes'&&req.method==='POST'){
          if(initial.role!=='hr')return json(res,403,{error:'没有访问权限'});
          if(activeUploads>=2)return json(res,503,{error:'当前有两份文件正在上传或解析，请稍后重试'});
          activeUploads++;
          releaseUpload=true;
        }
        const input=['POST','PATCH'].includes(req.method)?await jsonBody(req,pathname==='/api/resumes'?70*1024*1024:pathname==='/api/members/import'?8*1024*1024:512*1024):{};
        if(!input||typeof input!=='object'||Array.isArray(input))return json(res,400,{error:'请提供 JSON 对象'});
        const user=req.method==='GET'?initial:await principal(db,req,scope);
        if(user.id!==initial.id)return json(res,403,{error:'身份已改变'});
        if(user.role==='interviewer'){
          const [status,data]=await restrictedInterview(db,phase4,user,req.method,url,input);
          return json(res,status,data);
        }
        if(user.role!=='hr'||(mode!=='personal'&&pathname.startsWith('/api/resumes/folder/')))return json(res,403,{error:'没有访问权限'});
        if(auth && pathname==='/api/members' && req.method==='GET')return json(res,200,{...roster(db,pxb),self:user.id});
        if(auth && pathname==='/api/members/sync' && req.method==='POST'){
          if(syncing)return json(res,409,{error:'已有同步任务运行中'});
          syncing=true;
          try{return json(res,200,await syncDirectory(db,pxb,()=>principal(db,req,scope)));}
          finally{syncing=false;}
        }
        if(auth && pathname==='/api/members/import' && req.method==='POST')return json(res,200,importRoster(db,pxb,user,input));
        if(auth && pathname==='/api/members/role' && req.method==='POST')return json(res,200,assignRole(db,pxb,user,input));
        if(auth && pathname==='/api/members/interviewer' && req.method==='POST')return json(res,200,assignRole(db,pxb,user,{...input,role:'interviewer'}));
        if(pathname==='/api/score-tasks'&&scores){
          if(req.method==='GET')return json(res,200,scores.list(user.id));
          if(req.method==='POST')return json(res,202,scores.enqueue(user.id,input));
        }
        if(pathname==='/api/interviewers'&&req.method==='GET')return json(res,200,interviewers(db));
        if(!assistants.has(user.id))assistants.set(user.id,createPhase5(db,{model,phase4}));
        const phase5=assistants.get(user.id);
        const result=await phase5(req.method,url,input)||await folderImport(req.method,url,input)||await phase4(req.method,url,input,user.id)||await phase3(req.method,url,input)||handleRecruitment(db,req.method,url,input);
        if(!result)return json(res,404,{error:'接口不存在'});
        const [status,data]=result;if(data.download){res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(data.filename)}`,'Cache-Control':'no-store'});return res.end(data.bytes);}
        return json(res,status,data);
      }
      if (req.method !== 'GET') return json(res,405,{error:'不支持此操作'});
      if(pathname==='/api/runtime') return json(res,200,{service:'recruitment-agent',pid:process.pid,root,build:BUILD});
      if(pathname==='/api/health') return json(res,200,{status:'ok',database:db.prepare('SELECT 1 AS ok').get().ok===1?'ready':'error',schemaVersion:db.prepare('PRAGMA user_version').get().user_version,build:BUILD});
      if(pathname==='/api/overview') return json(res,200,getOverview(db));
      const type=assets.get(pathname);
      if (routes.has(pathname)||type) {
        const file=routes.has(pathname)?'index.html':pathname.slice(1);
        const content=await readFile(resolve(root,'public',file));
        res.writeHead(200,{'Content-Type':type||'text/html; charset=utf-8','Cache-Control':'no-cache'}); return res.end(content);
      }
      return json(res,404,{error:'页面或接口不存在'});
    } catch(error) { if(error.status&&((error.status>=400&&error.status<500)||[502,503].includes(error.status)))return json(res,error.status,{error:error.message,...(error.score_metrics?{score_metrics:error.score_metrics}:{})});console.error('Request failed');return json(res,500,{error:'服务暂时不可用，请重试'}); }
    finally {if(releaseUpload)activeUploads--;}
  });
  if(scores) server.on('listening',()=>scores.start());
  server.on('close',()=>{
    const cleanup=()=>{db.close();if(tempUpload)rmSync(tempUpload,{recursive:true,force:true});};
    const running=scores?.stop();
    if(running)void running.then(cleanup,cleanup);
    else cleanup();
  });
  return {server,db,shutdown(){
    scores?.stop();
    server.close();
  }};
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const port=Number(process.env.PORT || 8766);
  const mode=process.argv.includes('--personal')?'personal':'multi';
  const pxb=mode==='multi'?readPxbConfig():null;
  if(process.env.NODE_ENV==='production'&&!pxb)throw Error('生产模式需要完整的培训宝配置');
  const {server,shutdown}=createApp({mode,pxb,dataRoot:mode==='multi'?process.env.RECRUITMENT_DATA_DIR:undefined});
  server.listen(port,'127.0.0.1',()=>console.log(`Recruitment workspace: http://127.0.0.1:${port}`));
  server.on('error',error=>{console.error(error.message);process.exitCode=1;server.close();});
  for(const signal of ['SIGINT','SIGTERM']) process.once(signal,shutdown);
}


