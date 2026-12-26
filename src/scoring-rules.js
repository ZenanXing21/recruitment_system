import { validateCriteriaDraft } from './model-service.js';
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const clean=s=>String(s??'').trim();

// Recognize simple pasted lines/tables exactly; complex prose is sent to the model for preview.
export function explicitWeights(text){
 const lines=clean(text).split(/\r?\n/).map(s=>s.replace(/\*\*/g,'').trim()).filter(Boolean).filter(s=>!/^(?:\|?\s*(?:评分维度|维度|评分项|名称|项目)\s*[|｜\t][^\n]*权重\s*[|｜]?|[|:\s-]+|[|｜]?\s*(?:总计|合计|总权重|总分)\s*[:：|｜\s]*\d+\s*%?\s*\|?)$/u.test(s));
 const rows=[];
 for(const line of lines){
  const m=line.match(/^\s*(?:[-*•]\s+|\d+[.、]\s*)?[|｜]?\s*([^|｜\t:：%]+?)\s*(?:[|｜\t:：]\s*|\s+)(\d{1,3})\s*[%％]?\s*[|｜]?\s*$/u)||line.match(/^(?:[-*•]\s+|\d+[.、]\s*)?([^|｜\t:：%]+?)(\d{1,3})\s*[%％]$/u);
  if(!m)return null;
  rows.push({name:m[1].trim().replace(/^\*\*|\*\*$/g,''),weight:Number(m[2])});
 }
 if(!rows.length)return null;
 return rows;
}
export function assertExplicitWeights(rows){
 if(!rows?.length)return;
 if(rows.length>12||rows.some(r=>!r.name||r.name.length>60||r.weight>100)||new Set(rows.map(r=>r.name)).size!==rows.length||rows.reduce((n,r)=>n+r.weight,0)!==100)fail(400,'粘贴权重须为 1–12 个不同维度、整数且合计 100%，请修改原文后重新识别（不会自动调整权重）');
}
export function validateRulesPreview(output,explicit){
 const criteria=validateCriteriaDraft(output.criteria,{requireStandard:true});
 if(explicit&&(explicit.length!==criteria.length||explicit.some(r=>!criteria.some(c=>c.name===r.name&&c.weight===r.weight))))fail(422,'AI 识别结果改变了原始维度名称或权重，请保持原样');
 return explicit?explicit.map(r=>criteria.find(c=>c.name===r.name)):criteria;
}

export function assertModelDestination(model,destination){
 const now=model.status();
 if(!now.configured&&!destination.configured)fail(503,'模型尚未配置，请先在 AI 招聘助手中设置');
 if(!now.configured||now.baseURL!==destination.baseURL||now.model!==destination.model)fail(409,'模型配置已变更，请重新确认授权');
}
// At most one corrective replay, only on malformed model output; never retry network/auth/quota.
export async function callValidated(model,system,data,confirmed,destination,validate,options={}){
 let formatError='';
 const metrics={attempts:0,retries:0,model_ms:0,usage_calls:0,prompt_tokens:null,completion_tokens:null,total_tokens:null,reasoning_tokens:null};
 const capture=(started,usage)=>{
  metrics.model_ms+=Math.round(performance.now()-started);
  if(usage?.total_tokens!=null)metrics.usage_calls++;
  for(const key of ['prompt_tokens','completion_tokens','total_tokens','reasoning_tokens'])if(Number.isSafeInteger(usage?.[key])&&usage[key]>=0)metrics[key]=(metrics[key]??0)+usage[key];
 };
 for(let attempt=0;attempt<2;attempt++){
  try{assertModelDestination(model,destination);}catch(err){err.score_metrics={...metrics};throw err;}
  const started=performance.now();metrics.attempts++;metrics.retries=metrics.attempts-1;
  let result;
  try{
   result=await model.call(system+(attempt?' 上次输出未通过格式校验。严格按指定 JSON 字段、完整且唯一的维度、正确字段类型返回，不要输出额外文字。':''),{...data,...(attempt?{format_error:formatError}:{})},confirmed,options);
  }catch(err){
   capture(started,err.modelUsage);
   if(err.status!==422||attempt===1){err.score_metrics={...metrics};throw err;}
   formatError=String(err.message).slice(0,300);continue;
  }
  capture(started,result.usage);
  try{assertModelDestination(model,destination);return {value:validate(result.output),model:result.model,metrics:{...metrics}};}
  catch(err){if(err.status!==422||attempt===1){err.score_metrics={...metrics};throw err;}formatError=String(err.message).slice(0,300);}
 }
}

// Conservative local checks: don't mistake a short but readable CV for corrupt text.
export function scoringMaterialIssue(text,resume){
 const source=clean(text);
 if(resume?.parse_status==='failed'||resume?.parse_status==='pending')return '简历解析未完成或失败，请重新解析或补充原文';
 if(!source)return '缺少可用简历文本，请重新导入或手工补充';
 const compact=source.replace(/\s/g,'');
 if(/^(?:by\s*[:：]\s*[\p{L}\p{N}_ .-]{1,40})$/iu.test(source))return '仅识别到署名，缺少简历正文';
 if((compact.match(/\uFFFD/g)||[]).length>=3&&(compact.match(/\uFFFD/g)||[]).length/compact.length>0.08)return '简历文字疑似乱码，请检查原件与解析结果';
 const placeholders=(source.match(/单击(?:此处|输入|添加)|空白演示|单击输入您的封面副标题|CLICK TO ADD (?:TITLE|TEXT)/gi)||[]).length;
 if(placeholders>=1&&!/技能|工作经历|项目经历|工作内容|experience|skills/i.test(source))return '解析文本疑似演示模板占位内容，请检查原件';
 const withoutTokens=source.replace(/[A-Za-z0-9_-]{40,}(?:~~)?/g,'').replace(/[\s\p{P}\p{S}\d]/gu,'');
 if(withoutTokens.length<5&&/[A-Za-z0-9_-]{40,}/.test(source))return '解析文本主要为乱码或水印标识，请检查原件';
 return '';
}
