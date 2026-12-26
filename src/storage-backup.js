import {createHash} from 'node:crypto';
import {createReadStream, constants} from 'node:fs';
import {copyFile, lstat, mkdir, readFile, realpath, writeFile} from 'node:fs/promises';
import {basename, dirname, isAbsolute, relative, resolve, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {backup, DatabaseSync} from 'node:sqlite';
import {storagePaths, storedResumeName} from './storage-paths.js';

const DB = 'recruitment.sqlite';
const MODEL = 'model.env';
const MANIFEST = 'manifest.json';

async function info(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function regular(path) {
  if (!(await info(path))?.isFile()) throw Error('备份所需的文件缺失或不是普通文件');
}

async function directory(path) {
  if (!(await info(path))?.isDirectory()) throw Error('备份所需的目录缺失或不是真实目录');
}

async function sha256(path) {
  await regular(path);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function audit(db) {
  if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').all().length) throw Error('数据库完整性检查失败');
  const schema = db.prepare('PRAGMA user_version').get().user_version;
  if (schema < 7) throw Error('备份工具需要企业化数据库（schema 7 或以上）');
  const owner = db.prepare('SELECT id FROM organizations').get()?.id;
  if (!owner) throw Error('数据库缺少企业归属');
  const attachments = db.prepare('SELECT stored_path,sha256 FROM resumes ORDER BY stored_path').all();
  return {owner,schema,attachments};
}

async function copy(source, destination) {
  await regular(source);
  await copyFile(source, destination, constants.COPYFILE_EXCL);
}

async function newDirectory(path, outside) {
  const parent=await realpath(dirname(resolve(path)));
  const target=resolve(parent,basename(resolve(path)));
  const rel=relative(await realpath(outside),target);
  if (!rel || (rel !== '..' && !rel.startsWith('..'+sep) && !isAbsolute(rel))) {
    throw Error('目标目录必须位于源目录之外');
  }
  await mkdir(target,{mode:0o700});
  return target;
}

export async function createBackup(store, destination) {
  await directory(store.directory);
  await regular(store.database);
  const target=await newDirectory(destination,store.directory);
  const attachmentsDir=resolve(target,'resumes');
  await mkdir(attachmentsDir,{mode:0o700});
  // Reserve the writer lock while the independent connection snapshots committed WAL.
  const guard=new DatabaseSync(store.database);
  try {
    guard.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;');
    const source=new DatabaseSync(store.database,{readOnly:true});
    try { await backup(source,resolve(target,DB)); }
    finally { source.close(); }
    const snapshot=new DatabaseSync(resolve(target,DB));
    let data;
    try {
      snapshot.exec('PRAGMA journal_mode=DELETE;');
      data=audit(snapshot);
      if (data.owner!==store.owner) throw Error('备份数据目录与选定企业不一致');
    } finally { snapshot.close(); }

    if (data.attachments.length) await directory(store.resumes);
    const files={};
    for (const {stored_path:name,sha256:expected} of data.attachments) {
      if (!storedResumeName(name)) throw Error('简历的存储文件名无效');
      const dest=resolve(attachmentsDir,name);
      await copy(resolve(store.resumes,name),dest);
      const hash=await sha256(dest);
      if (expected && hash!==expected) throw Error('简历文件与数据库记录的校验值不一致');
      files[name]=hash;
    }
    let model=null;
    if (await info(store.model)) {
      await copy(store.model,resolve(target,MODEL));
      model=await sha256(resolve(target,MODEL));
    }
    const manifest={format:1,createdAt:new Date().toISOString(),organization:data.owner,
      schema:data.schema,database:await sha256(resolve(target,DB)),model,files};
    await writeFile(resolve(target,MANIFEST),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
    return {organization:data.owner,schema:data.schema,attachments:data.attachments.length};
  } finally { guard.close(); }
}

async function verifyFiles(directoryPath, manifest) {
  for (const suffix of ['-wal','-shm','-journal']) {
    if (await info(resolve(directoryPath,DB+suffix))) throw Error('备份数据库必须是独立快照');
  }
  if (await sha256(resolve(directoryPath,DB))!==manifest.database) throw Error('数据库校验失败');
  const files=resolve(directoryPath,'resumes');
  await directory(files);
  for (const [name,expected] of Object.entries(manifest.files)) {
    if (!storedResumeName(name) || await sha256(resolve(files,name))!==expected) throw Error('简历文件校验失败');
  }
  if (manifest.model!==null && await sha256(resolve(directoryPath,MODEL))!==manifest.model) {
    throw Error('模型配置校验失败');
  }
}

export async function restoreBackup(source, destination) {
  await directory(source);
  await regular(resolve(source,MANIFEST));
  const manifest=JSON.parse(await readFile(resolve(source,MANIFEST),'utf8'));
  if (manifest?.format!==1 || !manifest.files || Array.isArray(manifest.files) ||
      typeof manifest.files!=='object') throw Error('备份清单格式无效');
  await verifyFiles(source,manifest);
  const db=new DatabaseSync(resolve(source,DB),{readOnly:true});
  let data;
  try { data=audit(db); } finally { db.close(); }
  if (data.owner!==manifest.organization || data.schema!==manifest.schema ||
      Object.keys(manifest.files).length!==data.attachments.length ||
      data.attachments.some(({stored_path,sha256})=>!Object.hasOwn(manifest.files,stored_path) ||
        sha256 && manifest.files[stored_path]!==sha256)) throw Error('备份清单与数据库记录不一致');

  const target=await newDirectory(destination,source);
  await mkdir(resolve(target,'resumes'),{mode:0o700});
  await copy(resolve(source,DB),resolve(target,DB));
  for (const name of Object.keys(manifest.files)) {
    await copy(resolve(source,'resumes',name),resolve(target,'resumes',name));
  }
  if (manifest.model!==null) await copy(resolve(source,MODEL),resolve(target,MODEL));
  await verifyFiles(target,manifest);
  const restored=new DatabaseSync(resolve(target,DB));
  try {
    if (data.schema>=8) restored.exec('DELETE FROM login_sessions;');
    if (data.schema>=9) restored.exec(`
      UPDATE score_tasks SET state='skipped',error='从备份恢复，请重新确认后提交评分',
        lease_until=NULL,finished_at=unixepoch() WHERE state IN ('queued','running')
    `);
    audit(restored);
  } finally { restored.close(); }
  return {organization:data.owner,schema:data.schema,attachments:data.attachments.length};
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [command,...args]=process.argv.slice(2);
    if (command==='backup' && args.length===1) {
      console.log(await createBackup(storagePaths(process.env.RECRUITMENT_DATA_DIR),args[0]));
    } else if (command==='restore' && args.length===2) {
      console.log(await restoreBackup(args[0],args[1]));
    } else {
      throw Error('用法：backup <新备份目录> 或 restore <备份目录> <新数据目录>');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
