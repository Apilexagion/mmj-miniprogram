// 017 仅手动执行；默认只读。仅新增/排序区域标签种子数据，不改表结构、不停止 API。
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {root,hash,snapshot,tableNames,migrations,migrationTables} from './migrate.js';

export const areaPresetsMigrationFile='017_area_presets.sql';
const files=migrations.slice(0,17).map(entry=>entry.filename);

export async function migrateAreaPresets({db,apply=false,maintenanceConfirmed=false,confirmProduction=false}={}){
 if(!db?.query)throw Error('EXPLICIT_DATABASE_REQUIRED');
 const name=await db.query('SELECT DATABASE()');
 if(!/^(mmj_renovation|mmj_area_[a-f0-9]{12})$/.test(name))throw Error('TARGET_NOT_ALLOWED');
 if(apply&&!maintenanceConfirmed)throw Error('MAINTENANCE_REQUIRED');
 if(apply&&name==='mmj_renovation'&&!confirmProduction)throw Error('PRODUCTION_CONFIRMATION_REQUIRED');
 let locked=false,running=false;
 try{
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+name+"',0)")==='1';if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  const ledger=(await db.query('SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')).split('\n').filter(Boolean).map(r=>r.split('\t'));
  if(![16,17].includes(ledger.length))throw Error('MIGRATION_BASELINE_REJECTED');
  for(let i=0;i<ledger.length;i++){
   if(ledger[i][0]!==String(i+1).padStart(3,'0')||ledger[i][1]!==files[i]||ledger[i][3]!=='applied'||hash(await readFile(path.join(root,'db/migrations',files[i])))!==ledger[i][2])throw Error('MIGRATION_BASELINE_REJECTED');
  }
  const structure=await snapshot(db,migrationTables(ledger.length));
  if(hash(JSON.stringify(structure))!==ledger.at(-1)[4])throw Error('SCHEMA_DRIFT');
  if(JSON.stringify(await tableNames(db))!==JSON.stringify([...Object.keys(structure),...(name==='mmj_renovation'?['phase2_probe']:[])].sort()))throw Error('EXISTING_OBJECT_CONFLICT');
  const bytes=await readFile(path.join(root,'db/migrations',areaPresetsMigrationFile)),checksum=hash(bytes);
  if(ledger.length===17)return {version:'017',status:'applied',skipped:true,checksum,schemaHash:ledger[16][4]};
  if(!apply)return {version:'017',status:'pending',checksum,baseVerified:true};
  await db.query("INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('017','"+areaPresetsMigrationFile+"','"+checksum+"','running')");running=true;
  for(const sql of bytes.toString('utf8').replace(/^--[^\n]*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean))await db.query(sql);
  const after=await snapshot(db,migrationTables(17));
  const schemaHash=hash(JSON.stringify(after));
  await db.query("UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash='"+schemaHash+"' WHERE version='017' AND status='running'");running=false;
  return {version:'017',status:'applied',skipped:false,checksum,schemaHash};
 }catch(e){if(running)await db.query("UPDATE schema_migrations SET status='failed',error_code='AREA_PRESETS_FAILED' WHERE version='017' AND status='running'").catch(()=>{});throw e;}
 finally{if(locked)await db.query("SELECT RELEASE_LOCK('mmj_migration:"+name+"')").catch(()=>{});}
}
