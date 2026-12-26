// Run from the project root with the local, protected stage 6 backup directory.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFileSync,existsSync,lstatSync} from 'node:fs';
import {resolve} from 'node:path';
import {openDatabase} from './db.js';

const source=resolve('data'), saved=resolve(process.argv[2]||'');
const file='recruitment.sqlite';
if(saved===source||!existsSync(resolve(source,file)))throw Error('Separate backup required');
const backup=new DatabaseSync(resolve(saved,file),{readOnly:true});
const tables='jobs candidates resumes applications evaluations interview_outlines interviews feedback communication_logs status_history settings interview_summaries candidate_comparisons'.split(' ');
function check(ok){if(!ok)throw Error('Migration verification failed. Inspect locally before proceeding.');}
function integrity(db){
  check(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok');
  check(!db.prepare('PRAGMA foreign_key_check').all().length);
}
function digest(path){
  check(lstatSync(path).isFile());
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}
function verify(db){
  integrity(db);
  const counts={};
  for(const table of tables){
    const columns=backup.prepare('PRAGMA table_info('+table+')').all().map(c=>c.name);
    check(columns.length&&columns.every(c=>/^\w+$/.test(c)));
    const sql='SELECT '+columns.join(',')+' FROM '+table+' ORDER BY rowid';
    const before=backup.prepare(sql).all(),after=db.prepare(sql).all();
    check(JSON.stringify(before)===JSON.stringify(after));
    counts[table]=[before.length,after.length];
  }
  for(const {stored_path:name,sha256} of db.prepare('SELECT stored_path,sha256 FROM resumes').all()){
    check(/^[a-f0-9-]{36}\.(pdf|docx|txt)$/.test(name));
    for(const dir of [source,saved])check(digest(resolve(dir,'resumes',name))===sha256);
  }
  for(const name of ['model.env','.env']){
    const path=name==='.env'?resolve(name):resolve(source,name),copy=resolve(saved,name);
    if(existsSync(path)||existsSync(copy))check(digest(path)===digest(copy));
  }
  return counts;
}
try{
  integrity(backup);
  check(backup.prepare('PRAGMA user_version').get().user_version===6);
  check(backup.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table'").get().n===tables.length);
  const db=openDatabase(resolve(source,file),'internal',verify);
  try{
    console.log(verify(db));
    console.log('Verified schema',db.prepare('PRAGMA user_version').get().user_version);
  }finally{db.close();}
}finally{backup.close();}
