import {readdir, realpath, stat, open} from 'node:fs/promises';
import {isAbsolute, resolve, relative, parse, basename, extname, sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {handleRecruitment} from './recruitment.js';
import {filenameKind,personKey} from './portfolio.js';
import {chooseFolder} from './folder-picker.js';

const MAX=50*1024*1024, LIMIT=500, TTL=30*60*1000;
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const localUrl=p=>new URL('http://local'+p);
const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const folded=s=>String(s||'').normalize('NFKC').toLowerCase().trim();
const within=(root,path)=>{const r=relative(root,path);return !!r&&!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep);};

export function roleFromFilename(filename){
 const match=filename.match(/^[【\[]([^】\]]+)[】\]]/);
 if(!match)return null;
 let title=match[1].normalize('NFKC').trim(),salary_range='',location='';
 const salary=title.match(/\s+(\d+(?:\.\d+)?\s*[-~–]\s*\d+(?:\.\d+)?\s*[kK](?:[·xX×]\d+薪)?)$/);
 if(salary){salary_range=salary[1];title=title.slice(0,salary.index).trim();}
 const city=title.match(/_\s*(北京|上海|广州|深圳|杭州|成都|武汉|南京|苏州|天津|重庆|西安|长沙|郑州|合肥|青岛|厦门|福州|宁波|东莞|珠海|大连|沈阳|无锡|佛山|昆明|远程|全国)(?:市)?$/);
 if(city){location=city[1];title=title.slice(0,city.index).trim();}
 return title.length>=2&&title.length<=100?{title,location,salary_range}:null;
}
function classify(db,role){
 if(!role)return {job:null,warning:'未识别出明确岗位，已保留为待分类候选人'};
 const jobs=db.prepare('SELECT * FROM jobs ORDER BY id').all();
 const exact=jobs.filter(j=>norm(j.title)===norm(role.title));
 if(exact.length)return exact.length===1&&exact[0].status==='open'?{job:exact[0]}:{job:null,warning:'同名岗位已关闭或存在多个，需人工选择'};
 const title=folded(role.title);
 const prefix=jobs.filter(j=>folded(j.title).length>=2&&title.startsWith(folded(j.title))&&/^[-_· /（(]/.test(title.slice(folded(j.title).length)));
 if(prefix.length===1&&prefix[0].status==='open')return {job:prefix[0]};
 if(prefix.length)return {job:null,warning:'存在多个可能岗位或岗位已关闭，需人工选择'};
 return {job:null,create:role};
}
async function selectedRoot(path){
 if(typeof path!=='string'||!isAbsolute(path.trim().replace(/^"|"$/g,'')))fail(400,'请输入本机文件夹的完整路径');
 try{const root=await realpath(path.trim().replace(/^"|"$/g,''));if(root===parse(root).root)fail(400,'请选择具体简历文件夹，不能扫描整个磁盘');if(!(await stat(root)).isDirectory())fail(400,'该路径不是文件夹');return root;}catch(err){if(err.status)throw err;fail(400,'无法读取该文件夹，请检查路径及当前用户的访问权限（'+(err.code||'读取失败')+'）');}
}
export function createFolderImport(db,{phase3,picker=chooseFolder}){
 const scans=new Map();let picking=false;
 const remember=root=>db.prepare("INSERT INTO settings(key,value) VALUES('resume_folder_path',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(root);
 return async(method,url,input)=>{
  const p=url.pathname;
  if(p==='/api/resumes/folder/settings'&&method==='GET')return [200,{path:db.prepare("SELECT value FROM settings WHERE key='resume_folder_path'").get()?.value||''}];
  if(p==='/api/resumes/folder/pick'&&method==='POST'){if(picking)fail(409,'文件夹选择窗口已打开');picking=true;try{const saved=db.prepare("SELECT value FROM settings WHERE key='resume_folder_path'").get()?.value||'';const chosen=await picker(saved);if(!chosen)return [200,{cancelled:true}];const path=await selectedRoot(chosen);return [200,{path,cancelled:false}];}finally{picking=false;}}
  if(p==='/api/resumes/folder/scan'&&method==='POST'){
   const root=await selectedRoot(input.path),files=[],warnings=[];let truncated=false,visited=0;
   async function walk(dir,depth){
    if(depth>12){truncated=true;return;}
    let entries;try{entries=await readdir(dir,{withFileTypes:true});}catch(err){warnings.push(relative(root,dir)||'根目录');return;}
    entries.sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
    for(const entry of entries){
     if(files.length>=LIMIT||++visited>20000){truncated=true;return;}
     if(entry.isSymbolicLink()||entry.name.startsWith('.'))continue;
     const path=resolve(dir,entry.name);
     if(entry.isDirectory()){const actual=await realpath(path).catch(()=>null);if(actual&&within(root,actual))await walk(actual,depth+1);if(truncated&&files.length>=LIMIT)return;}
     else if(entry.isFile()&&['.pdf','.docx','.txt'].includes(extname(entry.name).toLowerCase())){const info=await stat(path).catch(()=>null);if(info)files.push({relative_path:relative(root,path),filename:entry.name,size:info.size,role:roleFromFilename(entry.name),document_kind:filenameKind(entry.name)});}
    }
   }
   await walk(root,0);files.sort((a,b)=>Number(a.document_kind==='portfolio')-Number(b.document_kind==='portfolio'));
   if(warnings.includes('根目录'))fail(400,'无法列出文件夹内容，请检查访问权限');
   remember(root);const scan_id=randomUUID();for(const [key,v] of scans)if(Date.now()-v.time>TTL)scans.delete(key);while(scans.size>=5)scans.delete(scans.keys().next().value);
   scans.set(scan_id,{root,time:Date.now(),files:new Map(files.map(f=>[f.relative_path,f])),busy:false});
   return [200,{scan_id,path:root,files,truncated,warnings}];
  }
  if(p==='/api/resumes/folder/import'&&method==='POST'){
   const scan=scans.get(input.scan_id);if(!scan||Date.now()-scan.time>TTL)fail(400,'读取会话已过期，请重新读取文件夹');
   const file=scan.files.get(input.relative_path);if(!file)fail(400,'文件不在本次读取范围内');if(scan.busy)fail(409,'正在处理其他简历，请稍后重试');
   scan.busy=true;scan.time=Date.now();
   try{
    const actual=await realpath(resolve(scan.root,file.relative_path)).catch(()=>null);if(!actual||!within(scan.root,actual))fail(400,'文件已移动或不在读取范围内');
    const fh=await open(actual,'r');let bytes;try{const info=await fh.stat();if(!info.isFile()||info.size<=0||info.size>MAX)fail(400,'文件为空或超过50MB限制');bytes=Buffer.alloc(info.size);const {bytesRead}=await fh.read(bytes,0,info.size,0);if(bytesRead!==info.size||(await fh.stat()).size!==info.size)fail(409,'文件正在变化，请重新读取');}finally{await fh.close();}
    const [,uploaded]=await phase3('POST',localUrl('/api/resumes'),{filename:basename(file.filename),base64:bytes.toString('base64'),skip_job_match:true});
    const row=uploaded.resume;
    if(row.document_kind==='portfolio'){
     const {job}=classify(db,file.role);
     if(file.role&&!job&&!row.candidate_id)return [200,{resume:{id:row.id,original_name:file.filename,parse_status:row.parse_status},portfolio:true,duplicate:uploaded.duplicate,candidate_id:null,warning:'作品集岗位不明确，待人工关联'}];
     const [,result]=await phase3('POST',localUrl('/api/resumes/'+row.id+'/auto'),{job_id:job?.id??null,confirm_external:input.confirm_external===true,expected_base_url:input.expected_base_url,expected_model:input.expected_model});
     const {resume,...rest}=result;
     return [200,{...rest,portfolio:true,resume:{id:resume.id,original_name:file.filename,parse_status:resume.parse_status},duplicate:uploaded.duplicate,job_id:job?.id??null,needs_jd:!!job&&!job.jd?.trim(),warning:result.import_warning}];
    }
    if(!row.extracted_text?.trim())return [200,{resume:{id:row.id,original_name:row.original_name,parse_status:row.parse_status,parse_error:row.parse_error},duplicate:uploaded.duplicate,failed:true}];
    let {job,create,warning}=classify(db,file.role),new_job=false;
    if(create){[,job]=handleRecruitment(db,'POST',localUrl('/api/jobs'),{...create,jd:''});new_job=true;}
    // Avoid re-confirming existing archives unless there is new classification or scoring work.
    const app=job&&row.candidate_id?db.prepare('SELECT id,resume_id,archived_at FROM applications WHERE job_id=? AND candidate_id=?').get(job.id,row.candidate_id):null;
    if(app?.archived_at)return [200,{resume:{id:row.id,original_name:row.original_name,parse_status:row.parse_status},duplicate:true,skipped:true,candidate_id:row.candidate_id,job_id:job.id,job_title:job.title,warning:'已归档应聘记录，未自动恢复'}];
    if(uploaded.duplicate&&row.candidate_id&&(!job||app?.resume_id)){
     let score=null,scoring_error=null;
     if(app&&job.jd?.trim()){
      const [,evaluation]=await phase3('GET',localUrl('/api/applications/'+app.id+'/evaluations'));
      score=evaluation.current?.total_score??null;
      if(score===null&&input.confirm_external===true){try{const [,saved]=await phase3('POST',localUrl('/api/applications/'+app.id+'/evaluations'),{confirm_external:true,expected_base_url:input.expected_base_url,expected_model:input.expected_model});score=saved.total_score;}catch(err){scoring_error=err.message;}}
     }
     return [200,{resume:{id:row.id,original_name:file.filename,parse_status:row.parse_status},duplicate:true,skipped:true,candidate_id:row.candidate_id,application_id:app?.id??null,job_id:job?.id??null,job_title:job?.title??null,new_job,needs_jd:!!job&&!job.jd?.trim(),score,scoring_error,warning:warning||(app&&app.resume_id!==row.id?'已有更新关联的简历，保留原关联':null)}];
    }
    const paired=[...scan.files.values()].some(f=>f.document_kind==='portfolio'&&personKey(f.filename)&&personKey(f.filename)===personKey(file.filename));const [,result]=await phase3('POST',localUrl('/api/resumes/'+row.id+'/auto'),{job_id:job?.id??null,skip_job_match:!job,defer_scoring:paired,confirm_external:input.confirm_external===true,expected_base_url:input.expected_base_url,expected_model:input.expected_model});
    const {resume,...rest}=result;
    return [200,{...rest,resume:{id:resume.id,original_name:resume.original_name,parse_status:resume.parse_status},duplicate:uploaded.duplicate,job_id:job?.id??null,new_job,needs_jd:!!job&&!job.jd?.trim(),warning}];
   }catch(err){if(err.status)throw err;if(err.code)fail(400,'文件读取失败（'+err.code+'），请检查文件是否仍在原目录');throw err;}finally{scan.busy=false;}
  }
 };
}
