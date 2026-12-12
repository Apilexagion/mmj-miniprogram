// 013仅手动执行；默认只读。生产apply另需明确确认、停写后新鲜完整备份和API停止。
// ALTER隐式提交；失败保留running/failed台账与现存结构，不删列、不恢复旧数据、不授予权限。
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {root,hash,snapshot,tableNames,verifyBackup,migrations,migrationTables,openAdmin,validateTarget} from './migrate.js';

export const mediaWatermarkMigrationFile='013_media_watermark.sql';
const targetPattern=/^(mmj_renovation|mmj_watermark_[a-f0-9]{12})$/;
const expectedSQL='ALTER TABLE media_files ADD COLUMN watermark_enabled TINYINT(1) NOT NULL DEFAULT 1, ADD CONSTRAINT ck_media_watermark_enabled CHECK (watermark_enabled IN (0,1))';
export function mediaWatermarkMigrationStatements(bytes){
 if(!Buffer.isBuffer(bytes))throw Error('MEDIA_WATERMARK_MIGRATION_SQL_REJECTED');
 const statements=bytes.toString('utf8').replace(/^--[^\n]*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean);
 if(statements.length!==1||statements[0].replace(/\s+/g,' ')!==expectedSQL)throw Error('MEDIA_WATERMARK_MIGRATION_SQL_REJECTED');
 return statements;
}

// 从013实际SHOW CREATE中只移除本次精确新增项，再对照原012哈希。
// 历史台账保留原值；不能拿已经加列的media_files直接与012结构摘要比较。
export function mediaWatermarkPreviousStructure(structure){
 const ddl=structure?.media_files;
 if(typeof ddl!=='string')throw Error('MEDIA_WATERMARK_SCHEMA_REJECTED');
 const lines=ddl.split('\n'),column=/^  `watermark_enabled` tinyint\(1\) NOT NULL DEFAULT '1',$/;
 const constraint=/^  CONSTRAINT `ck_media_watermark_enabled` CHECK \(\(`watermark_enabled` in \(0,1\)\)\),?$/;
 if(lines.filter(line=>column.test(line)).length!==1||lines.filter(line=>constraint.test(line)).length!==1)throw Error('MEDIA_WATERMARK_SCHEMA_REJECTED');
 const remaining=lines.filter(line=>!column.test(line)&&!constraint.test(line));
 const end=remaining.findIndex(line=>/^\) ENGINE=/.test(line));
 if(end<2||end!==remaining.length-1)throw Error('MEDIA_WATERMARK_SCHEMA_REJECTED');
 remaining[end-1]=remaining[end-1].replace(/,$/,'');
 const previous={...structure,media_files:remaining.join('\n')};
 if(previous.media_files.includes('watermark_enabled'))throw Error('MEDIA_WATERMARK_SCHEMA_REJECTED');
 return previous;
}

export function verifyMediaWatermarkBackupFreshness(manifest,stoppedAt,{now=Date.now()}={}){
 const timestamp=manifest?.时间;
 const completed=typeof timestamp==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)$/.test(timestamp)?Date.parse(timestamp):NaN;
 const stopped=typeof stoppedAt==='string'?Date.parse(stoppedAt):NaN;
 if(!Number.isFinite(completed)||!Number.isFinite(stopped)||!Number.isFinite(now)||completed>now||now-completed>6*60*60*1000||completed<stopped)throw Error('FRESH_STOPPED_BACKUP_REQUIRED');
}
function requireProductionStopped(){
 const p=spawnSync('docker',['inspect','mmj_renovation-api-1','--format','{"running":{{json .State.Running}},"finishedAt":{{json .State.FinishedAt}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},"service":{{json (index .Config.Labels "com.docker.compose.service")}},"directory":{{json (index .Config.Labels "com.docker.compose.project.working_dir")}}}'],{encoding:'utf8',windowsHide:true,timeout:20000});
 let state;try{state=JSON.parse(p.stdout);}catch{throw Error('API_MUST_BE_STOPPED');}
 if(p.error||p.status!==0||state.running!==false||state.project!=='mmj_renovation'||state.service!=='api'||typeof state.directory!=='string'||path.resolve(state.directory).toLowerCase()!==root.toLowerCase())throw Error('API_MUST_BE_STOPPED');
 return state;
}

export async function migrateMediaWatermark({db,apply=false,maintenanceConfirmed=false,confirmProduction=false,backupDir,backupSha}={}){
 if(!db||typeof db.query!=='function')throw Error('EXPLICIT_DATABASE_REQUIRED');
 const name=await db.query('SELECT DATABASE()');if(!targetPattern.test(name))throw Error('TARGET_NOT_ALLOWED');
 if(apply&&!maintenanceConfirmed)throw Error('MAINTENANCE_REQUIRED');
 if(apply&&name==='mmj_renovation'){
  if(!confirmProduction)throw Error('PRODUCTION_CONFIRMATION_REQUIRED');
  verifyBackup(backupDir,backupSha);
  const stopped=requireProductionStopped(),manifest=JSON.parse(await readFile(path.join(backupDir,'备份清单.json'),'utf8'));
  verifyMediaWatermarkBackupFreshness(manifest,stopped.finishedAt);
 }
 let locked=false,running=false;
 try{
  const server=(await db.query('SELECT VERSION(),@@lower_case_table_names')).split('\t');if(!/^8\.4\./.test(server[0])||server[1]!=='2')throw Error('MYSQL_VERSION_OR_CASE_MISMATCH');
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+name+"',0)")==='1';if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  const ledger=(await db.query('SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')).split('\n').filter(Boolean).map(line=>line.split('\t'));
  if(![12,13].includes(ledger.length))throw Error('MIGRATION_BASELINE_REJECTED');
  for(let index=0;index<ledger.length;index++){
   const entry=ledger[index],known=migrations[index];
   if(entry.length!==5||entry[0]!==known.version||entry[1]!==known.filename||entry[3]!=='applied'||! /^[a-f0-9]{64}$/.test(entry[4])||hash(await readFile(path.join(root,'db/migrations',known.filename)))!==entry[2])throw Error('MIGRATION_BASELINE_REJECTED');
  }
  const bytes=await readFile(path.join(root,'db/migrations',mediaWatermarkMigrationFile)),checksum=hash(bytes),statements=mediaWatermarkMigrationStatements(bytes);
  const before=await snapshot(db,migrationTables(ledger.length)),beforeHash=hash(JSON.stringify(before));if(beforeHash!==ledger.at(-1)[4])throw Error('SCHEMA_DRIFT');
  const expected=structure=>[...Object.keys(structure),...(name==='mmj_renovation'?['phase2_probe']:[])].sort();
  if(JSON.stringify(await tableNames(db))!==JSON.stringify(expected(before)))throw Error('EXISTING_OBJECT_CONFLICT');
  if(ledger.length===13){
   if(hash(JSON.stringify(mediaWatermarkPreviousStructure(before)))!==ledger[11][4])throw Error('PREVIOUS_SCHEMA_DRIFT');
   return {version:'013',status:'applied',skipped:true,checksum,schemaHash:beforeHash,statementCount:statements.length};
  }
  if(before.media_files.includes('watermark_enabled'))throw Error('MEDIA_WATERMARK_SCHEMA_REJECTED');
  if(!apply)return {version:'013',status:'pending',checksum,baseVerified:true,statementCount:statements.length};
  await db.query("INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('013','"+mediaWatermarkMigrationFile+"','"+checksum+"','running')");running=true;
  for(const statement of statements)await db.query(statement);
  const after=await snapshot(db,migrationTables(13));if(JSON.stringify(await tableNames(db))!==JSON.stringify(expected(after)))throw Error('EXISTING_OBJECT_CONFLICT');
  if(hash(JSON.stringify(mediaWatermarkPreviousStructure(after)))!==beforeHash)throw Error('PREVIOUS_SCHEMA_DRIFT');
  const schemaHash=hash(JSON.stringify(after));await db.query("UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash='"+schemaHash+"' WHERE version='013' AND status='running'");running=false;
  return {version:'013',status:'applied',skipped:false,checksum,schemaHash,statementCount:statements.length,grantsApplied:false};
 }catch(error){
  if(running)await db.query("UPDATE schema_migrations SET status='failed',error_code='MEDIA_WATERMARK_MIGRATION_FAILED' WHERE version='013' AND status='running'").catch(()=>{});
  throw error;
 }finally{if(locked)await db.query("SELECT RELEASE_LOCK('mmj_migration:"+name+"')").catch(()=>{});}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 let db;try{
  const args=process.argv.slice(2),options={database:'mmj_renovation'};
  for(let index=0;index<args.length;index++){
   const arg=args[index];
   if(arg==='--apply')options.apply=true;else if(arg==='--check')options.apply=false;else if(arg==='--maintenance-confirmed')options.maintenanceConfirmed=true;else if(arg==='--confirm-production')options.confirmProduction=true;
   else if(['--database','--backup-dir','--backup-sha'].includes(arg)&&args[index+1])options[{'--database':'database','--backup-dir':'backupDir','--backup-sha':'backupSha'}[arg]]=args[++index];else throw Error('UNKNOWN_ARGUMENT');
  }
  validateTarget(options.database);if(!targetPattern.test(options.database))throw Error('TARGET_NOT_ALLOWED');
  db=openAdmin(options.database);console.log(JSON.stringify(await migrateMediaWatermark({...options,db})));
 }catch(error){console.error(JSON.stringify({status:'failed',code:/^[A-Z0-9_]+$/.test(error.message)?error.message:'MEDIA_WATERMARK_MIGRATION_FAILED',message:'迁移停止；保留台账及结构，不自动恢复数据、删列或扩大权限'}));process.exitCode=1;}
 finally{db?.close();}
}
