// 003增量：不移动文件、不更换ID。db复用现有管理通道的query(string)->TSV接口。
// 调用方必须先暂停本项目写入、核验备份与迁移001/002；本模块不会自动连接生产库。
import path from 'node:path';
import {readFile,lstat,realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {root,hash,snapshot,verifyBackup} from './migrate.js';

const filename='003_media_purpose.sql';
const keyPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.(png|jpg|webp|mp4)$/;
async function fileMatches(directory,key,size){
 try{
  const dir=path.resolve(directory),s=await lstat(dir);
  if(!s.isDirectory()||s.isSymbolicLink()||await realpath(dir)!==dir)return false;
  const p=path.join(dir,key),f=await lstat(p);
  if(!f.isFile()||f.isSymbolicLink()||await realpath(p)!==p)return false;
  const handle=await open(p,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{return (await handle.stat()).size===Number(size);}finally{await handle.close();}
 }catch(e){if(['ENOENT','ENOTDIR','ELOOP','EACCES'].includes(e.code))return false;throw e;}
}
export async function classifyLegacyMedia(db,mediaDir){
 const base=path.resolve(mediaDir),s=await lstat(base);
 if(!path.isAbsolute(mediaDir)||!s.isDirectory()||s.isSymbolicLink()||await realpath(base)!==base)throw Error('MEDIA_ROOT_REJECTED');
 // JSON封装避免原文件名中的制表符/换行改变解析，亦不输出私有文件名。
 const raw=await db.query("SELECT JSON_OBJECT('id',CAST(f.id AS CHAR),'key',f.storage_key,'name',f.original_name,'kind',f.kind,'mime',f.mime_type,'size',f.size_bytes,'role',a.role,'refs',(SELECT COUNT(*) FROM media_refs r WHERE r.media_id=f.id)) FROM media_files f JOIN accounts a ON a.id=f.uploaded_by ORDER BY f.id");
 const decisions=[];
 for(const row of raw?raw.split('\n').map(JSON.parse):[]){
  if(!/^[1-9]\d{0,19}$/.test(row.id))throw Error('INVALID_MEDIA_ID');
  let purpose='unclassified';
  const image=row.kind==='image'&&['image/png','image/jpeg','image/webp'].includes(row.mime);
  const validType=image||row.kind==='video'&&row.mime==='video/mp4';
  const ext={ 'image/png':'png','image/jpeg':'jpg','image/webp':'webp','video/mp4':'mp4' }[row.mime];
  if(keyPattern.test(row.key)&&row.key.endsWith('.'+ext)&&validType){
   const business=await fileMatches(base,row.key,row.size),avatar=await fileMatches(path.join(base,'avatars'),row.key,row.size);
   if(row.role==='customer'&&row.name==='mmj-avatar'&&image&&avatar&&!business&&Number(row.refs)===0)purpose='avatar';
   else if(['employee','admin','super_admin'].includes(row.role)&&business&&!avatar)purpose='business';
  }
  decisions.push({id:row.id,purpose});
 }
 return decisions;
}
export async function migrateMediaPurpose({db,mediaDir,apply=false,maintenanceConfirmed=false,backupDir,backupSha}={}){
 if(!db||typeof db.query!=='function')throw Error('EXPLICIT_DATABASE_REQUIRED');
 if(apply&&!maintenanceConfirmed)throw Error('MEDIA_MAINTENANCE_REQUIRED');
 const name=await db.query('SELECT DATABASE()');
 if(!/^(mmj_renovation|mmj_task71_[a-f0-9]{12})$/.test(name))throw Error('TARGET_NOT_ALLOWED');
 if(name==='mmj_renovation'&&apply){
  if(path.resolve(mediaDir).toLowerCase()!==path.resolve('E:/MMJ_MP_STORAGE/media').toLowerCase())throw Error('PRODUCTION_MEDIA_ROOT_REJECTED');
  verifyBackup(backupDir,backupSha);
 }
 const bytes=await readFile(path.join(root,'db/migrations',filename)),checksum=hash(bytes);
 let locked=false,running=false;
 try{
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+name+"',0)")==='1';if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  const ledger=(await db.query('SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')).split('\n').map(x=>x.split('\t'));
  const known=[['001','001_initial_business.sql'],['002','002_customer_profile.sql'],['003',filename]];
  if(ledger.length<2||ledger.length>3||ledger.some((e,i)=>e[0]!==known[i][0]||e[1]!==known[i][1]||e[3]!=='applied'))throw Error('MIGRATION_BASELINE_REJECTED');
  for(const e of ledger)if(hash(await readFile(path.join(root,'db/migrations',e[1])))!==e[2])throw Error('MIGRATION_CHECKSUM_CHANGED');
  if(hash(JSON.stringify(await snapshot(db)))!==ledger.at(-1)[4])throw Error('SCHEMA_DRIFT');
  if(ledger.length===3)return {version:'003',status:'applied',skipped:true};
  const decisions=await classifyLegacyMedia(db,mediaDir),counts={business:0,avatar:0,unclassified:0};
  for(const x of decisions)counts[x.purpose]++;
  if(!apply)return {version:'003',status:'pending',counts};
  // 未确认用途若已有业务引用，停止，不能悄悄让现有内容丢媒体；先人工核实，不删除引用。
  const ids=decisions.filter(x=>x.purpose!=='business').map(x=>x.id);
  if(ids.length&&await db.query('SELECT COUNT(*) FROM media_refs WHERE media_id IN ('+ids.join(',')+')')!=='0')throw Error('AMBIGUOUS_BUSINESS_REFERENCES');
  await db.query("INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('003','"+filename+"','"+checksum+"','running')");running=true;
  await db.query(bytes.toString('utf8').replace(/^--[^\n]*$/gm,''));
  await db.query('START TRANSACTION');
  try{
   for(const x of decisions)if(x.purpose!=='unclassified')await db.query("UPDATE media_files SET purpose='"+x.purpose+"' WHERE id="+x.id+" AND purpose='unclassified'");
   const schemaHash=hash(JSON.stringify(await snapshot(db)));
   await db.query("UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash='"+schemaHash+"' WHERE version='003' AND status='running'");
   await db.query('COMMIT');running=false;
   return {version:'003',status:'applied',counts,schemaHash,checksum};
  }catch(e){await db.query('ROLLBACK');throw e;}
 }catch(e){
  // MySQL DDL会隐式提交；失败留痕阻止静默重跑，不删列或删客户数据。
  if(running)await db.query("UPDATE schema_migrations SET status='failed',error_code='MEDIA_PURPOSE_FAILED' WHERE version='003' AND status='running'").catch(()=>{});
  throw e;
 }finally{if(locked)await db.query("SELECT RELEASE_LOCK('mmj_migration:"+name+"')").catch(()=>{});}
}
