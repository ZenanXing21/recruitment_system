// Remove only the specific standalone opaque PDF watermark pattern observed
// in the imported resumes; do not strip ordinary IDs, emails or URLs.
const watermark=/^(?:[A-Za-z0-9_-]{28,}~~+|[A-Za-z0-9_-]{30,}TQMBNj3Q[—–])$/;
export function cleanResumeText(text){
 if(typeof text!=='string')return text;
 const lines=text.split(/\r?\n/);
 return lines.some(line=>watermark.test(line.trim()))?lines.filter(line=>!watermark.test(line.trim())).join(text.includes('\r\n')?'\r\n':'\n'):text;
}
// Only transport copies are compacted; the source remains intact for evidence checking.
export function prepareScoringText(text){
 if(typeof text!=='string')return '';
 return cleanResumeText(text).replace(/\f/g,'\n').split(/\r?\n/).filter(line=>!/^\s*(?:第\s*\d+\s*页\s*(?:(?:[\/／]\s*)?共\s*\d+\s*页)?|Page\s+\d+\s+of\s+\d+)\s*$/i.test(line)).join('\n').replace(/\n(?:[ \t]*\n){2,}/g,'\n\n').trim();
}
function cleanValue(v){
 if(typeof v==='string')return cleanResumeText(v);
 if(Array.isArray(v))return v.map(cleanValue).filter(x=>x!=='');
 if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,cleanValue(x)]));
 return v;
}
function cleanJSON(value){
 if(!value)return value;
 try{const parsed=JSON.parse(value),cleaned=cleanValue(parsed);return JSON.stringify(parsed)===JSON.stringify(cleaned)?value:JSON.stringify(cleaned);}catch{return value;}
}
export function cleanupStoredResumes(db){
 let resumes=0,candidates=0;
 db.exec('BEGIN IMMEDIATE');
 try{
  const updateR=db.prepare('UPDATE resumes SET extracted_text=?,structured_json=?,text_version=text_version+? WHERE id=?');
  for(const r of db.prepare('SELECT id,extracted_text,structured_json FROM resumes').all()){
   const text=cleanResumeText(r.extracted_text),structured=cleanJSON(r.structured_json);
   if(text!==r.extracted_text||structured!==r.structured_json){updateR.run(text,structured,text!==r.extracted_text?1:0,r.id);resumes++;}
  }
  const updateC=db.prepare('UPDATE candidates SET resume_text=?,education=?,experience=?,skills_json=?,revision=revision+1 WHERE id=?');
  for(const c of db.prepare('SELECT id,resume_text,education,experience,skills_json FROM candidates').all()){
   const values=[cleanResumeText(c.resume_text),cleanResumeText(c.education),cleanResumeText(c.experience),cleanJSON(c.skills_json)];
   if(values.some((v,i)=>v!==[c.resume_text,c.education,c.experience,c.skills_json][i])){updateC.run(...values,c.id);candidates++;}
  }
  db.exec('COMMIT');return {resumes,candidates};
 }catch(err){db.exec('ROLLBACK');throw err;}
}
