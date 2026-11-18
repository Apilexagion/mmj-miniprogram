// 默认只读；生产需显式维护授权、完整可信备份及API停写。原子DDL失败保留现场，不删除旧数据。
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {root,hash,snapshot,tableNames,verifyBackup} from './migrate.js';
const files=['001_initial_business.sql','002_customer_profile.sql','003_media_purpose.sql','004_material_filter_options.sql','005_home_banner_types.sql','006_account_codes.sql','007_plan_access.sql','008_home_display.sql'];
export async function migrateHomeDisplay({db,apply=false,maintenanceConfirmed=false,backupDir,backupSha}={}){
 if(!db?.query)throw Error('EXPLICIT_DATABASE_REQUIRED');const name=await db.query('SELECT DATABASE()');
 if(!/^(mmj_renovation|mmj_home_[a-f0-9]{12})$/.test(name))throw Error('TARGET_NOT_ALLOWED');
 if(apply&&!maintenanceConfirmed)throw Error('MAINTENANCE_REQUIRED');
 if(apply&&name==='mmj_renovation'){verifyBackup(backupDir,backupSha);const p=spawnSync('docker',['inspect','mmj_renovation-api-1','--format','{{.State.Running}}'],{encoding:'utf8',windowsHide:true});if(p.status!==0||p.stdout.trim()!=='false')throw Error('API_MUST_BE_STOPPED');}
 let locked=false,running=false;
 try{
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+name+"',0)")==='1';if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  const ledger=(await db.query('SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')).split('\n').map(r=>r.split('\t'));
  if(![7,8].includes(ledger.length))throw Error('MIGRATION_BASELINE_REJECTED');
  for(let i=0;i<ledger.length;i++)if(ledger[i][0]!==String(i+1).padStart(3,'0')||ledger[i][1]!==files[i]||ledger[i][3]!=='applied'||hash(await readFile(path.join(root,'db/migrations',files[i])))!==ledger[i][2])throw Error('MIGRATION_BASELINE_REJECTED');
  const structure=await snapshot(db,['material_filter_options','customer_design_access']);
  if(hash(JSON.stringify(structure))!==ledger.at(-1)[4])throw Error('SCHEMA_DRIFT');
  if(JSON.stringify(await tableNames(db))!==JSON.stringify([...Object.keys(structure),...(name==='mmj_renovation'?['phase2_probe']:[])].sort()))throw Error('EXISTING_OBJECT_CONFLICT');
  const bytes=await readFile(path.join(root,'db/migrations',files[7])),checksum=hash(bytes);
  if(ledger.length===8)return {version:'008',status:'applied',skipped:true,checksum};
  if(!apply)return {version:'008',status:'pending',checksum,baseVerified:true};
  await db.query("INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('008','008_home_display.sql','"+checksum+"','running')");running=true;
  await db.query(bytes.toString('utf8').replace(/^--[^\n]*$/gm,''));
  const schemaHash=hash(JSON.stringify(await snapshot(db,['material_filter_options','customer_design_access'])));
  await db.query("UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash='"+schemaHash+"' WHERE version='008' AND status='running'");running=false;
  return {version:'008',status:'applied',checksum,schemaHash};
 }catch(e){if(running)await db.query("UPDATE schema_migrations SET status='failed',error_code='HOME_DISPLAY_FAILED' WHERE version='008' AND status='running'").catch(()=>{});throw e;}
 finally{if(locked)await db.query("SELECT RELEASE_LOCK('mmj_migration:"+name+"')").catch(()=>{});}
}
