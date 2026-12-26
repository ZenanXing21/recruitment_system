import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseEnv } from 'node:util';
const error=(status,message)=>Object.assign(new Error(message),{status});
function validURL(value){try{const u=new URL(value);return !u.username&&!u.password&&!u.search&&!u.hash&&(u.protocol==='https:'||(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)));}catch{return false;}}
const deepseekHost=url=>{try{return new URL(url).hostname.toLowerCase()==='api.deepseek.com';}catch{return false;}};
const normalizeModel=(url,name)=>deepseekHost(url)&&name==='deepseek'?'deepseek-flash':name;
const connectionError=(e,timeoutMs,stage,signal)=>{const code=e?.cause?.code||e?.code||'';if(code==='UND_ERR_CONNECT_TIMEOUT')return '模型连接建立超时（UND_ERR_CONNECT_TIMEOUT），请检查网络后重试';if(signal?.aborted||e?.name==='TimeoutError')return '模型'+stage+'超时（'+timeoutMs/1000+' 秒），可能是模型处理较慢或网络不稳定，请重试';if(['ETIMEDOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT'].includes(code))return '模型'+stage+'超时（'+code+'），请检查网络或服务响应后重试';if(['ENOTFOUND','EAI_AGAIN'].includes(code))return '模型域名无法解析（DNS），请检查网络或 URL';if(['ECONNREFUSED','ECONNRESET','ENETUNREACH','EHOSTUNREACH','EACCES','EPERM'].includes(code))return '模型服务器连接失败（'+code+'），请检查网络或访问限制';if(typeof code==='string'&&/^[A-Z0-9_]{1,60}$/.test(code))return '模型连接失败（'+code+'），请检查网络或 TLS';return '模型连接失败，请检查地址和网络后重试';};
const httpError=status=>({400:'模型请求不被接受（HTTP 400），请核对模型名称和接口格式',401:'API Key 无效或已过期（HTTP 401）',402:'模型余额不足或额度用尽（HTTP 402）',403:'模型服务拒绝访问（HTTP 403），请核对权限',404:'模型或 API 路径不存在（HTTP 404），请核对模型名称、URL',429:'模型请求过多或额度受限（HTTP 429），请稍后重试'}[status]||'模型服务返回 HTTP '+status+'，请稍后重试');
const safeString=(v,label,max=4000)=>{if(typeof v!=='string'||!v.trim()||v.length>max)throw error(422,`模型返回的${label}不合格`);return v.trim();};
const strings=(v,label)=>{if(!Array.isArray(v)||v.length>30)throw error(422,`模型返回的${label}不合格`);return v.map(x=>safeString(x,label,1000));};
// Provider-reported counts only, never estimate missing usage.
export function readUsage(raw){
 if(!raw||typeof raw!=='object')return null;
 const result={};
 for(const [key,value] of Object.entries({prompt_tokens:raw.prompt_tokens,completion_tokens:raw.completion_tokens,total_tokens:raw.total_tokens,reasoning_tokens:raw.completion_tokens_details?.reasoning_tokens??raw.reasoning_tokens})){
  if(Number.isSafeInteger(value)&&value>=0)result[key]=value;
 }
 if(result.total_tokens===undefined&&result.prompt_tokens!==undefined&&result.completion_tokens!==undefined)result.total_tokens=result.prompt_tokens+result.completion_tokens;
 return Object.keys(result).length?result:null;
}
export function createModelService({configPath,env=process.env,fetcher=fetch}={}){
 let overrides={};let verified=false;
 if(configPath)try{overrides=parseEnv(readFileSync(configPath,'utf8'));}catch(e){if(e.code!=='ENOENT')console.error('Local model settings could not be read');}
 const config=()=>({baseURL:(overrides.AI_BASE_URL||env.AI_BASE_URL||'').trim(),model:(overrides.AI_MODEL||env.AI_MODEL||'').trim(),apiKey:(overrides.AI_API_KEY||env.AI_API_KEY||'').trim()});
 function status(){const c=config(),configured=Boolean(validURL(c.baseURL)&&c.model&&c.apiKey);return {configured,available:configured&&verified,phase:3,baseURL:validURL(c.baseURL)?c.baseURL:'',model:c.model,hasKey:!!c.apiKey,message:configured?(verified?'模型调用已验证':'已配置，尚未验证真实调用'):'请配置 OpenAI 兼容模型的地址、名称和密钥'};}
 function configure(input){const {baseURL,model,apiKey}=input||{};if(typeof baseURL!=='string'||!validURL(baseURL.trim())||baseURL.length>500)throw error(400,'API 地址必须使用 HTTPS（本机模型可用 HTTP），且不含凭据或查询参数');if(typeof model!=='string'||!model.trim()||model.length>150||/[\r\n]/.test(model))throw error(400,'模型名称不正确');if(typeof apiKey!=='string'||apiKey.length>2000||/[\r\n"\\]/.test(apiKey))throw error(400,'密钥格式不正确');const key=apiKey.trim()||config().apiKey;if(!key)throw error(400,'请填写 API Key');const next={AI_BASE_URL:baseURL.trim().replace(/\/+$/,''),AI_MODEL:normalizeModel(baseURL.trim(),model.trim()),AI_API_KEY:key};if(configPath){mkdirSync(dirname(configPath),{recursive:true});writeFileSync(configPath,Object.entries(next).map(([k,v])=>`${k}=${JSON.stringify(v)}`).join('\n')+'\n',{encoding:'utf8',mode:0o600});}overrides=next;verified=false;return status();}
 async function call(system,data,confirmed,{purpose}={}){let usage=null;try{if(confirmed!==true)throw error(400,'请先确认本次数据将发送至已配置的模型服务');const c=config();if(!status().configured)throw error(503,'模型尚未配置，请先在 AI 招聘助手中设置');const timeoutMs=purpose==='scoring'?150000:60000;const signal=AbortSignal.timeout(timeoutMs);let response;try{response=await fetcher(c.baseURL.replace(/\/+$/,'')+'/chat/completions',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${c.apiKey}`},body:JSON.stringify({model:c.model,messages:[{role:'system',content:system},{role:'user',content:JSON.stringify(data)}],temperature:0.1,max_tokens:8192,response_format:{type:'json_object'},...(deepseekHost(c.baseURL)?{thinking:{type:'disabled'}}:{})}),signal,redirect:'error'});}catch(e){throw error(502,connectionError(e,timeoutMs,'等待响应',signal));}if(!response.ok)throw error(502,httpError(response.status));let raw;try{raw=await response.json();}catch(e){if(signal.aborted||e?.name==='TimeoutError'||e?.name==='AbortError'||e?.cause?.code||e?.code)throw error(502,connectionError(e,timeoutMs,'读取响应',signal));throw error(422,'模型服务响应不是有效 JSON，请重试');}usage=readUsage(raw?.usage);let output;try{let content=raw.choices?.[0]?.message?.content;if(typeof content!=='string')throw Error();content=content.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');output=JSON.parse(content);if(!output||typeof output!=='object'||Array.isArray(output))throw Error();}catch{throw error(422,'模型返回内容不是有效的结构化 JSON，请重试');}verified=true;return {output,model:c.model,usage};}catch(err){if(usage)err.modelUsage=usage;throw err;}}
 async function test(){const result=await call('仅输出 JSON 对象 {"ok":true}，不要其他内容。',{test:'connectivity check'},true);if(result.output.ok!==true)throw error(422,'模型已连接，但未返回预期 JSON');return {...status(),message:'连接和 JSON 输出测试成功'};}
 return {status,configure,call,test};
}
export function validateCriteriaDraft(value,{requireStandard=false}={}){
 if(!Array.isArray(value)||!value.length||value.length>12)throw error(422,'模型返回的筛选规则不合格');
 const criteria=value.map(r=>{if(!r||typeof r!=='object')throw error(422,'模型返回的筛选规则不合格');const standard=r.standard===undefined&&!requireStandard?'':safeString(r.standard,'评分标准',2000);return {name:safeString(r.name,'维度名称',60),weight:r.weight,...(standard?{standard}:{})};});
 if(criteria.some(r=>!Number.isInteger(r.weight)||r.weight<0||r.weight>100)||criteria.reduce((n,r)=>n+r.weight,0)!==100||new Set(criteria.map(r=>r.name)).size!==criteria.length)throw error(422,'模型筛选规则名称须唯一、权重为整数且总和100');
 return criteria;
}
export function validateJD(output){return {jd:safeString(output.jd,'JD',50000),criteria:validateCriteriaDraft(output.criteria)};}
// PDF/OCR often inserts spaces between letters or wraps a quote onto multiple
// lines. Match after typography normalization, but store the actual source span.
const evidenceChar=c=>c.normalize('NFKC').toLowerCase().replace(/[\s\u200b\u00ad\ufeff]/gu,'');
function evidenceFinder(text){
 let normalized='',start=[],end=[],offset=0;
 for(const c of text){const n=evidenceChar(c);for(let i=0;i<n.length;i++){start.push(offset);end.push(offset+c.length);}normalized+=n;offset+=c.length;}
 return quote=>{
  if(text.includes(quote))return quote;
  const key=[...quote].map(evidenceChar).join('');if(!key)return null;
  const i=normalized.indexOf(key);return i<0?null:text.slice(start[i],end[i+key.length-1]);
 };
}
export function validateEvaluation(output,rules,text,sourceByRule={}){
 if(!Array.isArray(output.dimensions)||output.dimensions.length!==rules.length)throw error(422,'模型评分维度与岗位规则不一致');
 const resumeFind=evidenceFinder(text),adjustments=[];
 const dimensions=rules.map(rule=>{
  const matches=output.dimensions.filter(d=>d?.name===rule.name);if(matches.length!==1)throw error(422,'模型评分维度不完整或重复');
  const d=matches[0];
  const raw=d.score_percent??d.score; // Some compatible providers use the older key; the prompt always specifies 0–100.
  const percent=typeof raw==='number'?raw:typeof raw==='string'&&/^\s*\d+(?:\.\d+)?%?\s*$/.test(raw)?Number(raw.trim().replace(/%$/,'')):NaN;
  if(!Number.isFinite(percent)||percent<0||percent>100)throw error(422,'模型返回的「'+rule.name+'」百分制评分不在 0–100 范围，请重试');
  const find=Object.hasOwn(sourceByRule,rule.name)?evidenceFinder(sourceByRule[rule.name]):resumeFind;
  const quoted=strings(d.evidence,'证据'),evidence=[...new Set(quoted.map(find).filter(Boolean))];
  let score=Math.round(percent*rule.weight/100),reason=safeString(d.reason,'分项理由',2000);
  // Unverifiable model quotations are not evidence. Keep independently
  // supported dimensions, and mark insufficient evidence as pending rather than zero.
  if(d.assessment!==undefined&&!['match','no_match','insufficient'].includes(d.assessment))throw error(422,'模型返回的评估状态不合格');
  if(d.assessment==='insufficient'||!evidence.length){score=null;reason='缺少可核实的对应证据，本维度待评估，不计零分。'+reason;adjustments.push('证据不足：'+rule.name+(quoted.length?'（模型引用未核实）':''));}
  else if(d.assessment==='no_match'&&percent!==0)throw error(422,'明确不匹配的维度必须为0分');
  else if(quoted.length&&quoted.some(q=>!find(q))){reason='已移除未核实的引用。'+reason;adjustments.push(rule.name+'：部分引用未核实');}
  return {name:rule.name,weight:rule.weight,score,evidence,reason};
 });
 const total=dimensions.some(d=>d.score===null)?null:dimensions.reduce((n,d)=>n+d.score,0);
 const reasoning=safeString(output.reasoning,'匹配理由');
 return {total_score:total,dimensions,reasoning:total===null?'存在证据不足的维度，综合分暂不计算；已核实分项和待核实内容见下方。':adjustments.length?'按已核实证据计算得分 '+total+' 分。部分模型引用无法核实，已移除；具体依据见各维度。':reasoning,risks:strings(output.risks,'风险'),verification:[...strings(output.verification,'待核实项'),...adjustments]};
}
