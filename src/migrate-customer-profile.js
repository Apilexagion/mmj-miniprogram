// 仅002可选客户资料增量；复用既有本机Docker socket管理、备份及迁移锁。
import path from 'node:path';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {root,hash,migrate,openAdmin,snapshot,verifyBackup} from './migrate.js';
const filename='002_customer_profile.sql';
const rollbackSql='ALTER TABLE accounts DROP CHECK ck_accounts_profile_region, DROP CHECK ck_accounts_contact_phone, DROP COLUMN profile_region, DROP COLUMN profile_gender, DROP COLUMN contact_phone, DROP COLUMN profile_completed_at';
export async function migrateProfile({database='mmj_renovation',apply=false,rollback=false,backupDir,backupSha}={}){
 if(apply&&rollback)throw Error('INCOMPATIBLE_ACTIONS');
 const baseline=await migrate({database});
 if(!apply&&!rollback)return {...baseline,profileMigration:['002','003'].includes(baseline.version)?'applied':'pending'};
 if(baseline.version==='003'){if(rollback)throw Error('LATER_MIGRATION_PRESENT');return {status:'applied',version:'002',skipped:true};}
 if(database==='mmj_renovation')verifyBackup(backupDir,backupSha);
 const bytes=readFileSync(path.join(root,'db/migrations',filename)),checksum=hash(bytes),db=openAdmin(database);let locked=false,running=false;
 try{
  await db.query("SET SESSION time_zone='+00:00'");
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+database+"',0)")==='1';if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  const ledger=(await db.query("SELECT version,status,schema_hash FROM schema_migrations ORDER BY version")).split('\n').map(x=>x.split('\t'));
  const current=ledger.at(-1);if(current[1]!=='applied'||hash(JSON.stringify(await snapshot(db)))!==current[2])throw Error('SCHEMA_DRIFT');
  if(rollback){
   if(current[0]!=='002')throw Error('PROFILE_MIGRATION_NOT_APPLIED');
   // 有真实资料即拒绝破坏性回滚：先保留列、恢复旧API即可，不丢客户数据。
   if(await db.query("SELECT COUNT(*) FROM accounts WHERE profile_region IS NOT NULL OR profile_gender<>'undisclosed' OR contact_phone IS NOT NULL OR profile_completed_at IS NOT NULL")!=='0')throw Error('PROFILE_DATA_PRESENT_KEEP_COLUMNS');
   await db.query(rollbackSql);
   if(hash(JSON.stringify(await snapshot(db)))!==ledger[0][2])throw Error('ROLLBACK_SCHEMA_MISMATCH');
   await db.query("DELETE FROM schema_migrations WHERE version='002' AND filename='002_customer_profile.sql' AND status='applied'");
   return {status:'rolled_back',version:'002',customerDataDeleted:false};
  }
  if(current[0]==='002')return {status:'applied',version:'002',skipped:true};
  if(current[0]!=='001'||ledger.length!==1)throw Error('UNKNOWN_MIGRATION_STATE');
  await db.query("INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('002','"+filename+"','"+checksum+"','running')");running=true;
  await db.query(bytes.toString('utf8').replace(/^--[^\n]*$/gm,''));
  const schemaHash=hash(JSON.stringify(await snapshot(db)));
  await db.query("UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash='"+schemaHash+"' WHERE version='002' AND status='running'");running=false;
  return {status:'applied',version:'002',schemaHash,checksum};
 }catch(e){if(running){try{await db.query("UPDATE schema_migrations SET status='failed',error_code='PROFILE_DDL_FAILED' WHERE version='002' AND status='running'");}catch{}}throw e;}
 finally{if(locked){try{await db.query("SELECT RELEASE_LOCK('mmj_migration:"+database+"')");}catch{}}db.close();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const o={},args=process.argv.slice(2);for(let i=0;i<args.length;i++){const a=args[i];if(a==='--apply')o.apply=true;else if(a==='--rollback')o.rollback=true;else if(a==='--check'){}else if(['--database','--backup-dir','--backup-sha'].includes(a)&&args[i+1])o[{'--database':'database','--backup-dir':'backupDir','--backup-sha':'backupSha'}[a]]=args[++i];else throw Error('UNKNOWN_ARGUMENT');}console.log(JSON.stringify(await migrateProfile(o)));}
 catch(e){console.error(JSON.stringify({status:'failed',code:/^[A-Z0-9_]+$/.test(e.message)?e.message:'PROFILE_MIGRATION_FAILED'}));process.exitCode=1;}
}
