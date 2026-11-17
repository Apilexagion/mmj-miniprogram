// 手工维护入口；不自动连接生产，不更改001～003或已有内容。DDL失败保留现场供前向修复。
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {root,hash,snapshot,tableNames,verifyBackup} from './migrate.js';
export const optionMigrationFile='004_material_filter_options.sql';
export const optionTables=['material_filter_options'];
export async function verifyOptionSchema(db){
 const ledger=(await db.query('SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')).split('\n').map(r=>r.split('\t'));
 const files=['001_initial_business.sql','002_customer_profile.sql','003_media_purpose.sql',optionMigrationFile,'005_home_banner_types.sql','006_account_codes.sql'];
 if(![3,4,5,6].includes(ledger.length))throw Error('MIGRATION_BASELINE_REJECTED');
 for(let i=0;i<ledger.length;i++)if(ledger[i][0]!==String(i+1).padStart(3,'0')||ledger[i][1]!==files[i]||ledger[i][3]!=='applied'||hash(await readFile(path.join(root,'db/migrations',files[i])))!==ledger[i][2])throw Error('MIGRATION_BASELINE_REJECTED');
 const extra=ledger.length>=4?optionTables:[],structure=await snapshot(db,extra);
 if(hash(JSON.stringify(structure))!==ledger.at(-1)[4])throw Error('SCHEMA_DRIFT');
 const names=await tableNames(db),expected=[...Object.keys(structure),...(await db.query('SELECT DATABASE()')==='mmj_renovation'?['phase2_probe']:[])].sort();
 if(JSON.stringify(names)!==JSON.stringify(expected))throw Error('EXISTING_OBJECT_CONFLICT');
 return ledger;
}
export async function optionMaintenanceGuard(db,{apply,maintenanceConfirmed,backupDir,backupSha}={}){
 const name=await db.query('SELECT DATABASE()');if(!/^(mmj_renovation|mmj_task(?:73a|77|78)_[a-f0-9]{12})$/.test(name))throw Error('TARGET_NOT_ALLOWED');
 if(apply&&!maintenanceConfirmed)throw Error('MAINTENANCE_REQUIRED');
 if(name==='mmj_renovation'&&apply)verifyBackup(backupDir,backupSha);
 return name;
}
export async function migrateMaterialOptions(options={}){
 const {db,apply=false}=options;if(!db?.query)throw Error('EXPLICIT_DATABASE_REQUIRED');const name=await optionMaintenanceGuard(db,options);
 let locked=false,running=false;
 try{
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+name+"',0)")==='1';if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  const ledger=await verifyOptionSchema(db),bytes=await readFile(path.join(root,'db/migrations',optionMigrationFile)),checksum=hash(bytes);
  if(ledger.length>=4)return {version:'004',status:'applied',skipped:true,checksum};
  if(!apply)return {version:'004',status:'pending',checksum,baseVerified:true};
  await db.query("INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('004','"+optionMigrationFile+"','"+checksum+"','running')");running=true;
  await db.query(bytes.toString('utf8').replace(/^--[^\n]*$/gm,''));
  const schemaHash=hash(JSON.stringify(await snapshot(db,optionTables)));
  await db.query("UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash='"+schemaHash+"' WHERE version='004' AND status='running'");running=false;
  return {version:'004',status:'applied',checksum,schemaHash};
 }catch(e){if(running)await db.query("UPDATE schema_migrations SET status='failed',error_code='MATERIAL_OPTIONS_FAILED' WHERE version='004' AND status='running'").catch(()=>{});throw e;}
 finally{if(locked)await db.query("SELECT RELEASE_LOCK('mmj_migration:"+name+"')").catch(()=>{});}
}
