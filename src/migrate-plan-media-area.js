// 016 仅手动执行；默认只读。生产 apply 仍需明确确认、停写与受控发布流程。
// ALTER 隐式提交；失败保留 running/failed 台账与现存结构，不删列、不恢复旧数据、不授予权限。
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {root,hash,snapshot,tableNames,verifyBackup,migrations,migrationTables} from './migrate.js';

export const planMediaAreaMigrationFile='016_plan_media_area.sql';
const files=migrations.slice(0,16).map(entry=>entry.filename);

export async function migratePlanMediaArea({db,apply=false,maintenanceConfirmed=false,confirmProduction=false,backupDir,backupSha}={}){
 if(!db?.query)throw Error('EXPLICIT_DATABASE_REQUIRED');
 const name=await db.query('SELECT DATABASE()');
 if(!/^(mmj_renovation|mmj_area_[a-f0-9]{12})$/.test(name))throw Error('TARGET_NOT_ALLOWED');
 if(apply&&!maintenanceConfirmed)throw Error('MAINTENANCE_REQUIRED');
 // 016仅为新增可空列/枚举扩展/种子词条，可在线执行；生产必须显式确认，不强制停API或全量备份。
 if(apply&&name==='mmj_renovation'){
  if(!confirmProduction)throw Error('PRODUCTION_CONFIRMATION_REQUIRED');
  if(backupDir||backupSha)verifyBackup(backupDir,backupSha);
 }
 let locked=false,running=false;
 try{
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+name+"',0)")==='1';if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  const ledger=(await db.query('SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')).split('\n').filter(Boolean).map(r=>r.split('\t'));
  if(![15,16].includes(ledger.length))throw Error('MIGRATION_BASELINE_REJECTED');
  for(let i=0;i<ledger.length;i++){
   if(ledger[i][0]!==String(i+1).padStart(3,'0')||ledger[i][1]!==files[i]||ledger[i][3]!=='applied'||hash(await readFile(path.join(root,'db/migrations',files[i])))!==ledger[i][2])throw Error('MIGRATION_BASELINE_REJECTED');
  }
  const structure=await snapshot(db,migrationTables(ledger.length));
  if(hash(JSON.stringify(structure))!==ledger.at(-1)[4])throw Error('SCHEMA_DRIFT');
  if(JSON.stringify(await tableNames(db))!==JSON.stringify([...Object.keys(structure),...(name==='mmj_renovation'?['phase2_probe']:[])].sort()))throw Error('EXISTING_OBJECT_CONFLICT');
  const bytes=await readFile(path.join(root,'db/migrations',planMediaAreaMigrationFile)),checksum=hash(bytes);
  if(ledger.length===16)return {version:'016',status:'applied',skipped:true,checksum,schemaHash:ledger[15][4]};
  if(structure.tags&&!structure.tags.includes("enum('label','scene','style','area')"))throw Error('AREA_SCHEMA_REJECTED');
  if(structure.media_refs&&structure.media_refs.includes('area_tag_id'))throw Error('AREA_SCHEMA_REJECTED');
  if(!apply)return {version:'016',status:'pending',checksum,baseVerified:true};
  await db.query("INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('016','"+planMediaAreaMigrationFile+"','"+checksum+"','running')");running=true;
  for(const sql of bytes.toString('utf8').replace(/^--[^\n]*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean))await db.query(sql);
  const after=await snapshot(db,migrationTables(16));
  const schemaHash=hash(JSON.stringify(after));
  await db.query("UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash='"+schemaHash+"' WHERE version='016' AND status='running'");running=false;
  return {version:'016',status:'applied',skipped:false,checksum,schemaHash};
 }catch(e){if(running)await db.query("UPDATE schema_migrations SET status='failed',error_code='PLAN_MEDIA_AREA_FAILED' WHERE version='016' AND status='running'").catch(()=>{});throw e;}
 finally{if(locked)await db.query("SELECT RELEASE_LOCK('mmj_migration:"+name+"')").catch(()=>{});}
}
