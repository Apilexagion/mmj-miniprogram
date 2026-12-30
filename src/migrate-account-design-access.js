// 018 仅手动执行；默认只读。在线加列（MySQL 8.4 常量默认值为 INSTANT DDL，不重建表、不冻结），
// 并把历史 customer_design_access 已授权客户同步到 accounts.can_view_designs。
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {root,hash,snapshot,tableNames,migrations,migrationTables,validateTarget,verifyBackup} from './migrate.js';

export const designAccessMigrationFile='018_account_design_access.sql';
const files=migrations.slice(0,18).map(entry=>entry.filename);
const statements=[
 'ALTER TABLE accounts ADD COLUMN can_view_designs TINYINT(1) NOT NULL DEFAULT 0',
 "UPDATE accounts a JOIN customer_design_access g ON g.account_id=a.id AND g.enabled=1 AND a.role='customer' SET a.can_view_designs=1",
];
export function designAccessStatements(bytes){
 if(!Buffer.isBuffer(bytes))throw Error('DESIGN_ACCESS_SQL_REJECTED');
 const parts=bytes.toString('utf8').replace(/^--[^\n]*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean);
 if(JSON.stringify(parts)!==JSON.stringify(statements))throw Error('DESIGN_ACCESS_SQL_REJECTED');
 return parts;
}
export async function migrateAccountDesignAccess({db,apply=false,confirmProduction=false,backupDir,backupSha}={}){
 if(!db?.query)throw Error('EXPLICIT_DATABASE_REQUIRED');
 const name=await db.query('SELECT DATABASE()');
 if(!/^(mmj_renovation|mmj_design_access_[a-f0-9]{12})$/.test(name))throw Error('TARGET_NOT_ALLOWED');
 if(apply&&name==='mmj_renovation')verifyBackup(backupDir,backupSha);
 let locked=false,running=false;
 try{
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+name+"',0)")==='1';if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  const ledger=(await db.query('SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')).split('\n').filter(Boolean).map(r=>r.split('\t'));
  if(![17,18].includes(ledger.length))throw Error('MIGRATION_BASELINE_REJECTED');
  for(let i=0;i<17;i++){
   const e=ledger[i],k=migrations[i];
   if(e.length!==5||e[0]!==k.version||e[1]!==k.filename||e[3]!=='applied'||!/^[a-f0-9]{64}$/.test(e[2])||hash(await readFile(path.join(root,'db/migrations',k.filename)))!==e[2])throw Error('MIGRATION_BASELINE_REJECTED');
  }
  const bytes=await readFile(path.join(root,'db/migrations',designAccessMigrationFile)),checksum=hash(bytes);
  if(ledger.length===18){
   const e=ledger[17];if(e[0]!=='018'||e[1]!==designAccessMigrationFile||e[2]!==checksum||e[3]!=='applied')throw Error('MIGRATION_BASELINE_REJECTED');
   const after=await snapshot(db,migrationTables(18));if(hash(JSON.stringify(after))!==e[4])throw Error('SCHEMA_DRIFT');
   if(JSON.stringify(await tableNames(db))!==JSON.stringify([...Object.keys(after),...(name==='mmj_renovation'?['phase2_probe']:[])].sort()))throw Error('EXISTING_OBJECT_CONFLICT');
   return {version:'018',status:'applied',skipped:true,checksum,schemaHash:e[4]};
  }
  const base=await snapshot(db,migrationTables(17));
  if(hash(JSON.stringify(base))!==ledger[16][4])throw Error('SCHEMA_DRIFT');
  if(JSON.stringify(await tableNames(db))!==JSON.stringify([...Object.keys(base),...(name==='mmj_renovation'?['phase2_probe']:[])].sort()))throw Error('EXISTING_OBJECT_CONFLICT');
  if(base.accounts.includes('can_view_designs'))throw Error('DESIGN_ACCESS_COLUMN_PRESENT');
  if(!apply)return {version:'018',status:'pending',checksum,baseVerified:true};
  if(name==='mmj_renovation'&&!confirmProduction)throw Error('PRODUCTION_CONFIRMATION_REQUIRED');
  await db.query("INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('018','"+designAccessMigrationFile+"','"+checksum+"','running')");running=true;
  for(const statement of designAccessStatements(bytes))await db.query(statement);
  const after=await snapshot(db,migrationTables(18));
  if(JSON.stringify(await tableNames(db))!==JSON.stringify([...Object.keys(after),...(name==='mmj_renovation'?['phase2_probe']:[])].sort()))throw Error('EXISTING_OBJECT_CONFLICT');
  const schemaHash=hash(JSON.stringify(after));
  await db.query("UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash='"+schemaHash+"' WHERE version='018' AND status='running'");running=false;
  return {version:'018',status:'applied',skipped:false,checksum,schemaHash,backfilled:Number((await db.query('SELECT COUNT(*) FROM accounts WHERE can_view_designs=1'))||0)};
 }catch(e){if(running)await db.query("UPDATE schema_migrations SET status='failed',error_code='DESIGN_ACCESS_FAILED' WHERE version='018' AND status='running'").catch(()=>{});throw e;}
 finally{if(locked)await db.query("SELECT RELEASE_LOCK('mmj_migration:"+name+"')").catch(()=>{});}
}
if(process.argv[1]&&path.resolve(process.argv[1])===import.meta.filename){
 let db;try{
  const args=process.argv.slice(2),options={database:'mmj_renovation'};
  for(let i=0;i<args.length;i++){
   const a=args[i];
   if(a==='--apply')options.apply=true;else if(a==='--check')options.apply=false;else if(a==='--confirm-production')options.confirmProduction=true;
   else if(['--database','--backup-dir','--backup-sha'].includes(a)&&args[i+1])options[{'--database':'database','--backup-dir':'backupDir','--backup-sha':'backupSha'}[a]]=args[++i];else throw Error('UNKNOWN_ARGUMENT');
  }
  validateTarget(options.database);
  const {openAdmin}=await import('./migrate.js');db=openAdmin(options.database);
  console.log(JSON.stringify(await migrateAccountDesignAccess({...options,db})));
 }catch(e){console.error(JSON.stringify({status:'failed',code:/^[A-Z0-9_]+$/.test(e.message)?e.message:'DESIGN_ACCESS_MIGRATION_FAILED'}));process.exitCode=1;}
 finally{db?.close();}
}
