// 010只手动执行；默认只读。生产apply需要另行批准、维护停写及可信完整备份。
// DDL失败保留running/failed台账及已建对象，不删除对象、不自动回滚、不静默重试。
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {root,hash,snapshot,tableNames,verifyBackup,migrations,migrationTables,openAdmin,validateTarget} from './migrate.js';

export const watermarkMigrationFile='010_watermark.sql';
export const watermarkTables=Object.freeze(['watermark_settings','watermark_grants']);
const files=migrations.slice(0,10).map(entry=>entry.filename);
function requireProductionStopped(){
 const p=spawnSync('docker',['inspect','mmj_renovation-api-1','--format','{"running":{{json .State.Running}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},"service":{{json (index .Config.Labels "com.docker.compose.service")}}}'],{encoding:'utf8',windowsHide:true,timeout:20000});
 let state;try{state=JSON.parse(p.stdout);}catch{throw Error('API_MUST_BE_STOPPED');}
 if(p.error||p.status!==0||state.running!==false||state.project!=='mmj_renovation'||state.service!=='api')throw Error('API_MUST_BE_STOPPED');
}
export function watermarkMigrationStatements(bytes){
 const sql=bytes.toString('utf8').replace(/^--[^\n]*$/gm,''),statements=sql.split(';').map(s=>s.trim()).filter(Boolean);
 if(JSON.stringify(statements.map(s=>s.match(/^CREATE TABLE ([a-z_]+) \(/)?.[1]))!==JSON.stringify(watermarkTables)||/\b(ALTER|INSERT|UPDATE|DELETE|TRUNCATE|DROP|GRANT|REVOKE|USE)\b/i.test(sql.replace(/ON UPDATE CURRENT_TIMESTAMP\(3\)/g,'')))throw Error('WATERMARK_MIGRATION_SQL_REJECTED');
 return statements;
}
export async function migrateWatermark({db,apply=false,maintenanceConfirmed=false,backupDir,backupSha}={}){
 if(!db?.query)throw Error('EXPLICIT_DATABASE_REQUIRED');
 const name=await db.query('SELECT DATABASE()');if(!/^(mmj_renovation|mmj_watermark_[a-f0-9]{12})$/.test(name))throw Error('TARGET_NOT_ALLOWED');
 if(apply&&!maintenanceConfirmed)throw Error('MAINTENANCE_REQUIRED');
 if(apply&&name==='mmj_renovation'){verifyBackup(backupDir,backupSha);requireProductionStopped();}
 let locked=false,running=false;
 try{
  const server=(await db.query('SELECT VERSION(),@@lower_case_table_names')).split('\t');if(!/^8\.4\./.test(server[0])||server[1]!=='2')throw Error('MYSQL_VERSION_OR_CASE_MISMATCH');
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+name+"',0)")==='1';if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  const ledger=(await db.query('SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')).split('\n').filter(Boolean).map(r=>r.split('\t'));
  if(![9,10].includes(ledger.length))throw Error('MIGRATION_BASELINE_REJECTED');
  for(let i=0;i<ledger.length;i++)if(ledger[i][0]!==String(i+1).padStart(3,'0')||ledger[i][1]!==files[i]||ledger[i][3]!=='applied'||hash(await readFile(path.join(root,'db/migrations',files[i])))!==ledger[i][2])throw Error('MIGRATION_BASELINE_REJECTED');
  const before=await snapshot(db,migrationTables(ledger.length));if(hash(JSON.stringify(before))!==ledger.at(-1)[4])throw Error('SCHEMA_DRIFT');
  if(JSON.stringify(await tableNames(db))!==JSON.stringify([...Object.keys(before),...(name==='mmj_renovation'?['phase2_probe']:[])].sort()))throw Error('EXISTING_OBJECT_CONFLICT');
  const bytes=await readFile(path.join(root,'db/migrations',watermarkMigrationFile)),checksum=hash(bytes),statements=watermarkMigrationStatements(bytes);
  if(ledger.length===10)return {version:'010',status:'applied',skipped:true,checksum};
  if(!apply)return {version:'010',status:'pending',checksum,baseVerified:true,statementCount:statements.length};
  await db.query("INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('010','"+watermarkMigrationFile+"','"+checksum+"','running')");running=true;
  for(const statement of statements)await db.query(statement);
  const after=await snapshot(db,migrationTables(10));if(JSON.stringify(await tableNames(db))!==JSON.stringify([...Object.keys(after),...(name==='mmj_renovation'?['phase2_probe']:[])].sort()))throw Error('EXISTING_OBJECT_CONFLICT');
  const schemaHash=hash(JSON.stringify(after));await db.query("UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash='"+schemaHash+"' WHERE version='010' AND status='running'");running=false;
  return {version:'010',status:'applied',skipped:false,checksum,schemaHash,statementCount:statements.length,grantsApplied:false};
 }catch(error){if(running)await db.query("UPDATE schema_migrations SET status='failed',error_code='WATERMARK_MIGRATION_FAILED' WHERE version='010' AND status='running'").catch(()=>{});throw error;}
 finally{if(locked)await db.query("SELECT RELEASE_LOCK('mmj_migration:"+name+"')").catch(()=>{});}
}
// 独立最小授权步骤；不会启动时GRANT，不会撤销宽权限来掩盖异常。
export async function grantWatermarkPrivileges({db,apply=false,maintenanceConfirmed=false,backupDir,backupSha,appUser}={}){
 if(!db?.query)throw Error('EXPLICIT_DATABASE_REQUIRED');const name=await db.query('SELECT DATABASE()');if(!/^(mmj_renovation|mmj_watermark_[a-f0-9]{12})$/.test(name))throw Error('TARGET_NOT_ALLOWED');
 if(apply&&!maintenanceConfirmed)throw Error('MAINTENANCE_REQUIRED');let user=appUser;
 if(name==='mmj_renovation'){
  if(appUser!==undefined)throw Error('PRODUCTION_USER_OVERRIDE_REJECTED');if(apply){verifyBackup(backupDir,backupSha);requireProductionStopped();}
  const p=spawnSync('docker',['exec','mmj_renovation-mysql-1','sh','-c','printf "%s" "$MYSQL_USER"'],{encoding:'utf8',windowsHide:true,timeout:20000});if(p.error||p.status!==0)throw Error('APP_ACCOUNT_INVALID');user=p.stdout?.trim();
 }
 if(!/^[a-z][a-z0-9_]{0,31}$/.test(user??'')||user==='root')throw Error('APP_ACCOUNT_INVALID');
 const principal="'"+user+"'@'%'",grantee="CONCAT(CHAR(39),'"+user+"',CHAR(39),'@',CHAR(39),'%',CHAR(39))";
 if(await db.query("SELECT COUNT(*) FROM mysql.user WHERE User='"+user+"' AND Host='%'")!=='1')throw Error('APP_ACCOUNT_INVALID');
 const nonempty=value=>Boolean(String(value??'').trim());
 if(nonempty(await db.query('SELECT PRIVILEGE_TYPE FROM information_schema.USER_PRIVILEGES WHERE GRANTEE='+grantee+" AND PRIVILEGE_TYPE<>'USAGE'")))throw Error('APP_GLOBAL_PRIVILEGES_REJECTED');
 if(nonempty(await db.query('SELECT TABLE_SCHEMA,PRIVILEGE_TYPE FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE='+grantee)))throw Error('APP_SCHEMA_PRIVILEGES_REJECTED');
 if(nonempty(await db.query("SELECT FROM_USER,FROM_HOST FROM mysql.role_edges WHERE TO_USER='"+user+"' AND TO_HOST='%'")))throw Error('APP_ROLE_PRIVILEGES_REJECTED');
 if((await migrateWatermark({db})).status!=='applied')throw Error('WATERMARK_SCHEMA_REQUIRED');
 const names=watermarkTables.map(t=>"'"+t+"'").join(','),rights=['SELECT','INSERT','UPDATE'];
 const rows=(await db.query('SELECT TABLE_NAME,PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE='+grantee+" AND TABLE_SCHEMA='"+name+"' AND TABLE_NAME IN ("+names+') ORDER BY TABLE_NAME,PRIVILEGE_TYPE')).split('\n').filter(Boolean).map(line=>line.split('\t'));
 if(rows.some(([table,right,grantable])=>!watermarkTables.includes(table)||!rights.includes(right)||grantable!=='NO'))throw Error('APP_TABLE_PRIVILEGES_REJECTED');
 if(nonempty(await db.query('SELECT TABLE_NAME,COLUMN_NAME,PRIVILEGE_TYPE FROM information_schema.COLUMN_PRIVILEGES WHERE GRANTEE='+grantee+" AND TABLE_SCHEMA='"+name+"' AND TABLE_NAME IN ("+names+')')))throw Error('APP_COLUMN_PRIVILEGES_REJECTED');
 const missing=watermarkTables.flatMap(table=>rights.filter(right=>!rows.some(r=>r[0]===table&&r[1]===right)).map(right=>({table,right})));
 if(!missing.length)return {status:'applied',skipped:true,tableCount:2};if(!apply)return {status:'pending',missing};
 for(const table of watermarkTables){const tableRights=missing.filter(r=>r.table===table).map(r=>r.right);if(tableRights.length)await db.query('GRANT '+tableRights.join(',')+' ON `'+name+'`.`'+table+'` TO '+principal);}
 const verified=await grantWatermarkPrivileges({db,appUser:name==='mmj_renovation'?undefined:user});if(verified.status!=='applied')throw Error('APP_GRANTS_INCOMPLETE');return {...verified,skipped:false};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 let db;try{
  const args=process.argv.slice(2),options={database:'mmj_renovation'};for(let i=0;i<args.length;i++){
   const a=args[i];if(a==='--apply')options.apply=true;else if(a==='--check')options.apply=false;else if(a==='--maintenance-confirmed')options.maintenanceConfirmed=true;else if(['--database','--backup-dir','--backup-sha'].includes(a)&&args[i+1])options[{'--database':'database','--backup-dir':'backupDir','--backup-sha':'backupSha'}[a]]=args[++i];else throw Error('UNKNOWN_ARGUMENT');
  }
  validateTarget(options.database);db=openAdmin(options.database);console.log(JSON.stringify(await migrateWatermark({...options,db})));
 }catch(error){console.error(JSON.stringify({status:'failed',code:/^[A-Z0-9_]+$/.test(error.message)?error.message:'WATERMARK_MIGRATION_FAILED',message:'迁移停止；不自动删除对象或恢复旧数据，请核对台账与安全门禁'}));process.exitCode=1;}finally{db?.close();}
}
