import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/db.js';
import {cleanResumeText,cleanupStoredResumes} from '../src/resume-cleanup.js';
import {validateEvaluation} from '../src/model-service.js';

test('PDF watermark cleanup is narrow, idempotent and invalidates changed text versions only',()=>{
 const token='26b8d63b16ad921203Z73d65FVdRxoq9UP-fWOGgnfTQMBNj3Q~~';
 const source='技能：Figma\r\n'+token+'\r\n'+token+'\r\n合法邮箱：a@example.com\r\nabc123456789012345678901234567890';
 const cleaned='技能：Figma\r\n合法邮箱：a@example.com\r\nabc123456789012345678901234567890';
 assert.equal(cleanResumeText(source),cleaned);assert.equal(cleanResumeText(cleaned),cleaned);
 const db=openDatabase(':memory:');
 try{
  db.prepare('INSERT INTO candidates(name,resume_text,experience,skills_json) VALUES (?,?,?,?)').run('虚构人选',source,source,JSON.stringify(['Figma',token]));
  db.prepare('INSERT INTO candidates(name,resume_text) VALUES (?,?)').run('虚构无乱码',cleaned);
  db.prepare('INSERT INTO resumes(original_name,stored_path,extracted_text,structured_json) VALUES (?,?,?,?)').run('demo.pdf','demo.pdf',source,JSON.stringify({experience:source,skills:['Figma',token]}));
  assert.deepEqual(cleanupStoredResumes(db),{resumes:1,candidates:1});
  assert.deepEqual(cleanupStoredResumes(db),{resumes:0,candidates:0});
  const r=db.prepare('SELECT * FROM resumes WHERE id=1').get();assert.equal(r.extracted_text,cleaned);assert.equal(r.text_version,2);assert.deepEqual(JSON.parse(r.structured_json).skills,['Figma']);
  assert.equal(db.prepare('SELECT revision FROM candidates WHERE id=1').get().revision,2);
  assert.equal(db.prepare('SELECT revision FROM candidates WHERE id=2').get().revision,1);
 }finally{db.close();}
});
test('evidence whitespace normalization preserves source quote; missing or fabricated evidence stays pending, not a failed evaluation',()=>{
 const rules=[{name:'技能',weight:40},{name:'经验',weight:35},{name:'项目',weight:25}];
 const out={total_score:75,dimensions:[{name:'技能',score_percent:100,evidence:['Figma'],reason:'匹配'},{name:'经验',score_percent:100,evidence:['虚构工作经历'],reason:'匹配'},{name:'项目',score_percent:0,evidence:[],reason:'无可核实信息'}],reasoning:'匹配',risks:[],verification:[]};
 const r=validateEvaluation(out,rules,'技能：Ｆ i g\n m a');
 assert.equal(r.total_score,null);assert.equal(r.dimensions[0].score,40);assert.deepEqual(r.dimensions[0].evidence,['Ｆ i g\n m a']);assert.equal(r.dimensions[1].score,null);assert.deepEqual(r.dimensions[1].evidence,[]);assert.ok(r.verification.some(x=>x.includes('经验')));
 const noEvidence={...out,total_score:0,dimensions:out.dimensions.map(d=>({...d,score_percent:0,evidence:[]}))};assert.equal(validateEvaluation(noEvidence,rules,'可读简历').total_score,null);
 assert.throws(()=>validateEvaluation({...out,dimensions:[]},rules,'可读简历'),/维度/);
});

 test('percentage scores are locally weighted and model totals are ignored',()=>{
  const rules=[{name:'技能',weight:20},{name:'作品集',weight:50},{name:'经验',weight:30}];
  const base={total_score:999,dimensions:[{name:'技能',score_percent:85.5,evidence:['Figma'],reason:'匹配'},{name:'作品集',score_percent:'80%',evidence:['国风'],reason:'匹配'},{name:'经验',score_percent:90,evidence:['项目'],reason:'匹配'}],reasoning:'匹配',risks:[],verification:[]};
  const val=validateEvaluation(base,rules,'Figma 项目',{'作品集':'国风'});assert.deepEqual(val.dimensions.map(d=>d.score),[17,40,27]);assert.equal(val.total_score,84);
  assert.throws(()=>validateEvaluation({...base,dimensions:base.dimensions.map(d=>({...d,score_percent:101}))},rules,'Figma 项目'),/0–100/);
 });
