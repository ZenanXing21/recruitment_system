import {basename,extname} from 'node:path';

export const isPortfolioRule=rule=>/作品集|portfolio/i.test(rule.name);
export function defaultCriteria(title=''){
 const design=/设计|美术|原画|插画|建模|动效|动画|UI\b|UX\b|视觉|designer|artist/i.test(title);
 return (design?[['核心技能',20],['相关经验',15],['项目业务经验',10],['其他必要要求',5],['作品集',50]]:[['核心技能',35],['相关经验',30],['项目业务经验',20],['其他必要要求',15],['作品集',0]]).map(([name,weight])=>({name,weight}));
}
const portfolioMarker=/(?:作品集|portfolio|设计作品|美术作品|作品展示)/i;
const resumeMarker=/(?:简历|resume|curriculum vitae|\bCV\b)/i;
const noRole=name=>basename(name,extname(name)).replace(/^[【\[][^】\]]+[】\]]\s*/,'').trim();
export function filenameKind(name){
 const stem=noRole(name);
 return portfolioMarker.test(stem)?resumeMarker.test(stem)?'combined':'portfolio':'resume';
}
export function personKey(name){
 return noRole(String(name||'')).normalize('NFKC').replace(/\s*\(\d+\)\s*$/,'').replace(/(?:个人)?简历\s*[及和与+&]\s*作品集|作品集\s*[及和与+&]\s*(?:个人)?简历/gi,'').replace(/(?:作品集|portfolio|个人简历|简历|resume|curriculum vitae|\bCV\b|设计作品|美术作品|作品展示)/gi,'').replace(/[\s_+·\-—–＆&、]+$/gu,'').replace(/\s*\d{2,4}年(?:应届生)?\s*$/,'').replace(/\s*\d+(?:\.\d+)?\s*年(?:经验)?\s*$/,'').replace(/\s*\(\d+\)\s*$/,'').replace(/[\s_+·\-—–＆&、]+/gu,'').toLowerCase();
}
export function classifyDocument(name,text=''){
 const kind=filenameKind(name),source=String(text||'');
 // A clear standalone section heading after resume content, not a URL/mention.
 const heading=/(?:^|\n)\s*(?:个人)?(?:作品集|作品展示|portfolio)\s*[:：]?\s*(?=\n|$)/gim;
 const resumeHeading=/(?:^|\n)\s*(?:个人简历|简历|resume|curriculum vitae)\s*[:：]?\s*(?=\n|$)/im;
 const resumeMatch=source.match(resumeHeading),portfolioMatch=[...source.matchAll(heading)][0];
 if(resumeMatch&&portfolioMatch&&resumeMatch.index>portfolioMatch.index)return {kind:'combined',portfolioText:source.slice(0,resumeMatch.index).trim()};
 let split=null;for(const m of source.matchAll(heading))if(m.index>25&&(kind!=='portfolio'||resumeMatch&&resumeMatch.index<m.index||/教育经历|工作经历|求职意向/.test(source.slice(0,m.index)))){split=m.index;break;}
 if(split!==null)return {kind:'combined',portfolioText:source.slice(split).trim()};
 if(kind==='portfolio')return {kind,portfolioText:source.trim()};
 if(kind==='combined')return {kind,portfolioText:source.trim()};
 const head=source.slice(0,250);
 if(/(?:^|\n)\s*(?:(?:个人|游戏|平面|视觉|交互|UI|UX|设计|美术|原画|\s){0,20}作品集|(?:game\s+)?(?:ui\s+)?(?:design\s+)?portfolio)\s*[:：]?\s*(?=\n|$)/im.test(head)&&!/(?:姓名|联系电话|教育经历|工作经历|个人简历|resume)/i.test(source.slice(0,2000)))return {kind:'portfolio',portfolioText:source.trim()};
 return {kind:'resume',portfolioText:''};
}
// Matching is exact and conservative: a name collision is left for review.
export function matchingPortfolioCandidate(db,row,jobId){
 const key=personKey(row.original_name);if(key.length<2)return null;
 const rows=db.prepare("SELECT c.id,c.name,r.original_name FROM candidates c LEFT JOIN resumes r ON r.candidate_id=c.id AND r.document_kind<>'portfolio'").all();
 const candidates=[...new Set(rows.filter(r=>personKey(r.name)===key||r.original_name&&personKey(r.original_name)===key).map(r=>r.id))];
 if(candidates.length===1){
  if(jobId&&!db.prepare('SELECT 1 FROM applications WHERE job_id=? AND candidate_id=?').get(jobId,candidates[0]))return null;
  return candidates[0];
 }
 if(jobId){const scoped=candidates.filter(cid=>db.prepare('SELECT 1 FROM applications WHERE job_id=? AND candidate_id=?').get(jobId,cid));if(scoped.length===1)return scoped[0];}
 return null;
}
