// 显式注入维护数据库通道；默认只读。不自动连接生产，不移动/删除媒体。
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {root,hash,snapshot,tableNames,verifyBackup} from './migrate.js';
const files=['001_initial_business.sql','002_customer_profile.sql','003_media_purpose.sql','004_material_filter_options.sql','005_home_banner_types.sql','006_account_codes.sql'];
export async function migrateHomeBanners({db,apply=false,maintenanceConfirmed=false,backupDir,backupSha}={}){
 if(!db?.query)throw Error('EXPLICIT_DATABASE_REQUIRED');
 const name=await db.query('SELECT DATABASE()');if(!/^(mmj_renovation|mmj_task(?:77|78)_[a-f0-9]{12})$/.test(name))throw Error('TARGET_NOT_ALLOWED');
 if(apply&&!maintenanceConfirmed)throw Error('MAINTENANCE_REQUIRED');if(apply&&name==='mmj_renovation')verifyBackup(backupDir,backupSha);
 let locked=false,running=false;
 try{
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+name+"',0)")==='1';if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  const ledger=(await db.query('SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')).split('\n').map(r=>r.split('\t'));
  if(![4,5,6].includes(ledger.length))throw Error('MIGRATION_BASELINE_REJECTED');
  for(let i=0;i<ledger.length;i++)if(ledger[i][0]!==String(i+1).padStart(3,'0')||ledger[i][1]!==files[i]||ledger[i][3]!=='applied'||hash(await readFile(path.join(root,'db/migrations',files[i])))!==ledger[i][2])throw Error('MIGRATION_BASELINE_REJECTED');
  const current=await snapshot(db,['material_filter_options']);if(hash(JSON.stringify(current))!==ledger.at(-1)[4])throw Error('SCHEMA_DRIFT');
  const names=await tableNames(db),expected=[...Object.keys(current),...(name==='mmj_renovation'?['phase2_probe']:[])].sort();if(JSON.stringify(names)!==JSON.stringify(expected))throw Error('EXISTING_OBJECT_CONFLICT');
  const bytes=await readFile(path.join(root,'db/migrations',files[4])),checksum=hash(bytes);
  if(ledger.length>=5)return {version:'005',status:'applied',skipped:true,checksum};if(!apply)return {version:'005',status:'pending',checksum,baseVerified:true};
  await db.query("INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('005','"+files[4]+"','"+checksum+"','running')");running=true;
  for(const sql of bytes.toString('utf8').replace(/^--[^\n]*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean))await db.query(sql);
  const schemaHash=hash(JSON.stringify(await snapshot(db,['material_filter_options'])));
  await db.query("UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash='"+schemaHash+"' WHERE version='005' AND status='running'");running=false;
  return {version:'005',status:'applied',checksum,schemaHash};
 }catch(e){if(running)await db.query("UPDATE schema_migrations SET status='failed',error_code='HOME_BANNERS_FAILED' WHERE version='005' AND status='running'").catch(()=>{});throw e;}
 finally{if(locked)await db.query("SELECT RELEASE_LOCK('mmj_migration:"+name+"')").catch(()=>{});}
}
