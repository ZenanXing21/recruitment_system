import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanResumeText } from './resume-cleanup.js';
const run=promisify(execFile);
const script=fileURLToPath(new URL('./parse_resume.py',import.meta.url));
const ocrScript=fileURLToPath(new URL('./ocr_pdf.ps1',import.meta.url));
async function localOCR(path,sample=false){if(process.platform!=='win32')throw Error('当前系统未配置本地 OCR');const {stdout}=await run('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',ocrScript,'-Path',path,...(sample?['-Sample']:[])],{timeout:180000,maxBuffer:2*1024*1024,windowsHide:true,encoding:'utf8'});const line=stdout.trim().split(/\r?\n/).at(-1);const result=JSON.parse(line);if(!result.text)throw Error('本地 OCR 未识别到文字：'+(result.error||'请人工补充'));return result.text.replace(/(?<=[\p{Script=Han}：，。；、])[ \t]+(?=[\p{Script=Han}：，。；、])/gu,'').trim();}
export function pythonPath(){
 if(process.env.RESUME_PYTHON)return process.env.RESUME_PYTHON;
 if(process.platform!=='win32')return 'python3';
 const known=join(process.env.LOCALAPPDATA||'','Python','pythoncore-3.14-64','python.exe');
 return existsSync(known)?known:'python';
}
// Decide whether OCR is necessary after cleaning the text layer, not before.
export async function resolvePdfText(raw,ocr,{portfolio=false}={}){
 const cleaned=cleanResumeText(raw||'').trim();
 if(cleaned&&(!portfolio||cleaned.length>=200))return cleaned;
 try{const recognized=cleanResumeText(await ocr()).trim();if(!recognized)throw Error('未识别到有效文字');return [...new Set([cleaned,recognized].filter(Boolean).join('\n').split(/\r?\n/))].join('\n').slice(0,100000);}catch(err){if(cleaned)return cleaned;throw Error('PDF 无有效文本层；本地 OCR 失败：'+err.message);}
}
export async function parseResume(path,kind,bytes,{portfolio=false}={}){
 if(kind==='txt'){
  let text;try{let encoding=bytes[0]===0xff&&bytes[1]===0xfe?'utf-16le':bytes[0]===0xfe&&bytes[1]===0xff?'utf-16be':'utf-8';text=new TextDecoder(encoding,{fatal:true}).decode(bytes);}catch{try{text=new TextDecoder('gb18030',{fatal:true}).decode(bytes);}catch{throw Error('TXT 编码无法识别，请使用 UTF-8 或 GB18030');}}
  if(!text.trim()||text.includes('\0'))throw Error('TXT 无有效文字');if(text.length>100000)throw Error('简历文本超过 100000 字限制');return text.trim();
 }
 let result;
 try{const {stdout}=await run(pythonPath(),[script,path,kind],{timeout:30000,maxBuffer:2*1024*1024,windowsHide:true});result=JSON.parse(stdout);}catch(err){if(kind==='pdf')return resolvePdfText('',()=>localOCR(path,true),{portfolio});if(err.code==='ENOENT')throw Error('未找到 Python 解析器，请在服务端配置 RESUME_PYTHON');if(err.killed)throw Error('解析超时，请手工补全文本');throw Error('文件解析器异常，请检查文件或手工补全文本');}
 if(kind==='pdf'){
  if(result.error&&/加密 PDF|页数超过|100000 字/.test(result.error))throw Error(result.error);
  return resolvePdfText(result.text,()=>localOCR(path,true),{portfolio});
 }
 if(result.error)throw Error(result.error);const text=cleanResumeText(result.text||'').trim();if(!text)throw Error('未提取到有效文字');return text;
}
export function extractFields(text){
 const name=text.match(/(?:^|\n)\s*(?:姓名|Name)\s*[:：]\s*([^\r\n]{1,80})/i)?.[1]?.trim()||'';
 const email=text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]||'';
 const phone=text.match(/(?:电话|手机|联系电话|Phone|Mobile|Tel)\s*[:：]?\s*(\+?[\d ()-]{7,25}\d)/i)?.[1]?.trim()||text.match(/(?<!\d)1[3-9]\d{9}(?!\d)/)?.[0]||'';
 const sections={education:'',experience:'',skills:[]};let active='';
 for(const line of text.split(/\r?\n/)){const m=line.match(/^\s*(教育(?:经历|背景)?|学历|Education|工作(?:经历|经验)?|项目(?:经历|经验)?|Experience|Skills?|技能|专业技能)\s*[:：]?\s*(.*)$/i);if(m){active=/教育|学历|education/i.test(m[1])?'education':/技能|skills?/i.test(m[1])?'skills':'experience';if(m[2]){if(active==='skills')sections.skills.push(...m[2].split(/[,，、;；]/));else sections[active]+=(sections[active]?'\n':'')+m[2];}}else if(active&&line.trim()){if(active==='skills')sections.skills.push(...line.split(/[,，、;；]/));else sections[active]+=(sections[active]?'\n':'')+line;}}
 return {name,contact:{phone,email,other:''},education:sections.education.slice(0,5000),experience:sections.experience.slice(0,30000),skills:[...new Set(sections.skills.map(x=>x.trim()).filter(x=>x&&x.length<=80))].slice(0,80),missing:[...(!name?['姓名']:[]),...(!phone&&!email?['联系方式']:[]),...(!sections.education?['教育经历']:[]),...(!sections.experience?['工作经历']:[]),...(!sections.skills.length?['技能']:[])]};
}
