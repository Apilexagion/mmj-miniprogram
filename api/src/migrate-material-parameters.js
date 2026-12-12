// 012仅手动执行，默认只读；正式apply要求可信备份和API维护停写。
// DDL隐式提交，失败保留已建对象与failed/running台账，禁止自动DROP或静默重跑。
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {root,hash,snapshot,tableNames,verifyBackup,migrations,migrationTables,openAdmin,validateTarget} from './migrate.js';
import {materialParameterTables as parameterTables,materialParameterRights as parameterRights} from './material-parameters.js';

export const materialParameterMigrationFile='012_material_parameters.sql';
const files=migrations.slice(0,12).map(entry=>entry.filename);
const targetPattern=/^(mmj_renovation|mmj_material_[a-f0-9]{12})$/;
const nonempty=value=>Boolean(String(value??'').trim());
function requireProductionStopped(){
 const p=spawnSync('docker',['inspect','mmj_renovation-api-1','--format','{"running":{{json .State.Running}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},"service":{{json (index .Config.Labels "com.docker.compose.service")}}}'],{encoding:'utf8',windowsHide:true,timeout:20000});
 let state;try{state=JSON.parse(p.stdout);}catch{throw Error('API_MUST_BE_STOPPED');}
 if(p.error||p.status!==0||state.running!==false||state.project!=='mmj_renovation'||state.service!=='api')throw Error('API_MUST_BE_STOPPED');
}
function applicationUser(){
 const p=spawnSync('docker',['exec','mmj_renovation-mysql-1','sh','-c','printf "%s" "$MYSQL_USER"'],{encoding:'utf8',windowsHide:true,timeout:20000});
 if(p.error||p.status!==0)throw Error('APP_ACCOUNT_INVALID');return p.stdout?.trim();
}
export function materialParameterMigrationStatements(bytes){
 if(!Buffer.isBuffer(bytes))throw Error('MATERIAL_PARAMETERS_MIGRATION_SQL_REJECTED');
 const sql=bytes.toString('utf8').replace(/^--[^\n]*$/gm,''),statements=sql.split(';').map(statement=>statement.trim()).filter(Boolean);
 if(JSON.stringify(statements.map(statement=>statement.match(/^CREATE TABLE ([a-z_]+) \(/)?.[1]))!==JSON.stringify(parameterTables)||/\b(ALTER|INSERT|UPDATE|DELETE|TRUNCATE|DROP|GRANT|REVOKE|USE)\b/i.test(sql.replace(/ON UPDATE CURRENT_TIMESTAMP\(3\)/g,'')))throw Error('MATERIAL_PARAMETERS_MIGRATION_SQL_REJECTED');
 return statements;
}
async function databaseName(db){
 if(!db||typeof db.query!=='function')throw Error('EXPLICIT_DATABASE_REQUIRED');
 const name=await db.query('SELECT DATABASE()');if(!targetPattern.test(name))throw Error('TARGET_NOT_ALLOWED');return name;
}
function maintenanceGate(name,{apply,maintenanceConfirmed,backupDir,backupSha}){
 if(apply&&!maintenanceConfirmed)throw Error('MAINTENANCE_REQUIRED');
 if(apply&&name==='mmj_renovation'){verifyBackup(backupDir,backupSha);requireProductionStopped();}
}

export async function migrateMaterialParameters({db,apply=false,maintenanceConfirmed=false,backupDir,backupSha}={}){
 const name=await databaseName(db);maintenanceGate(name,{apply,maintenanceConfirmed,backupDir,backupSha});
 let locked=false,running=false;
 try{
  const server=(await db.query('SELECT VERSION(),@@lower_case_table_names')).split('\t');if(!/^8\.4\./.test(server[0])||server[1]!=='2')throw Error('MYSQL_VERSION_OR_CASE_MISMATCH');
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+name+"',0)")==='1';if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  const ledger=(await db.query('SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')).split('\n').filter(Boolean).map(line=>line.split('\t'));
  if(![11,12].includes(ledger.length))throw Error('MIGRATION_BASELINE_REJECTED');
  for(let index=0;index<ledger.length;index++){
   const entry=ledger[index];
   if(entry.length!==5||entry[0]!==String(index+1).padStart(3,'0')||entry[1]!==files[index]||entry[3]!=='applied'||! /^[a-f0-9]{64}$/.test(entry[4])||hash(await readFile(path.join(root,'db/migrations',files[index])))!==entry[2])throw Error('MIGRATION_BASELINE_REJECTED');
  }
  const before=await snapshot(db,migrationTables(ledger.length)),beforeHash=hash(JSON.stringify(before));if(beforeHash!==ledger.at(-1)[4])throw Error('SCHEMA_DRIFT');
  const expected=structure=>[...Object.keys(structure),...(name==='mmj_renovation'?['phase2_probe']:[])].sort();
  if(JSON.stringify(await tableNames(db))!==JSON.stringify(expected(before)))throw Error('EXISTING_OBJECT_CONFLICT');
  const bytes=await readFile(path.join(root,'db/migrations',materialParameterMigrationFile)),checksum=hash(bytes),statements=materialParameterMigrationStatements(bytes);
  if(ledger.length===12)return {version:'012',status:'applied',skipped:true,checksum,schemaHash:beforeHash,statementCount:statements.length};
  if(!apply)return {version:'012',status:'pending',checksum,baseVerified:true,statementCount:statements.length};
  await db.query("INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('012','"+materialParameterMigrationFile+"','"+checksum+"','running')");running=true;
  for(const statement of statements)await db.query(statement);
  const after=await snapshot(db,migrationTables(12));if(JSON.stringify(await tableNames(db))!==JSON.stringify(expected(after)))throw Error('EXISTING_OBJECT_CONFLICT');
  const schemaHash=hash(JSON.stringify(after));await db.query("UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash='"+schemaHash+"' WHERE version='012' AND status='running'");running=false;
  return {version:'012',status:'applied',skipped:false,checksum,schemaHash,statementCount:statements.length,grantsApplied:false};
 }catch(error){
  if(running)await db.query("UPDATE schema_migrations SET status='failed',error_code='MATERIAL_PARAMETERS_MIGRATION_FAILED' WHERE version='012' AND status='running'").catch(()=>{});
  throw error;
 }finally{if(locked)await db.query("SELECT RELEASE_LOCK('mmj_migration:"+name+"')").catch(()=>{});}
}

// 只给两张新表授予缺失的精确权限。发现宽授权时拒绝，不撤销它来掩盖异常。
export async function grantMaterialParametersPrivileges({db,apply=false,maintenanceConfirmed=false,backupDir,backupSha,appUser}={}){
 const name=await databaseName(db);maintenanceGate(name,{apply,maintenanceConfirmed,backupDir,backupSha});
 if(name==='mmj_renovation'&&appUser!==undefined)throw Error('PRODUCTION_USER_OVERRIDE_REJECTED');
 const user=name==='mmj_renovation'?applicationUser():appUser;
 if(!/^[a-z][a-z0-9_]{0,31}$/.test(user??'')||user==='root')throw Error('APP_ACCOUNT_INVALID');
 const principal="'"+user+"'@'%'",grantee="CONCAT(CHAR(39),'"+user+"',CHAR(39),'@',CHAR(39),'%',CHAR(39))";
 if(await db.query("SELECT COUNT(*) FROM mysql.user WHERE User='"+user+"' AND Host='%'")!=='1')throw Error('APP_ACCOUNT_INVALID');
 if(nonempty(await db.query('SELECT PRIVILEGE_TYPE FROM information_schema.USER_PRIVILEGES WHERE GRANTEE='+grantee+" AND PRIVILEGE_TYPE<>'USAGE'")))throw Error('APP_GLOBAL_PRIVILEGES_REJECTED');
 if(nonempty(await db.query('SELECT TABLE_SCHEMA,PRIVILEGE_TYPE FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE='+grantee)))throw Error('APP_SCHEMA_PRIVILEGES_REJECTED');
 if(nonempty(await db.query("SELECT FROM_USER,FROM_HOST FROM mysql.role_edges WHERE TO_USER='"+user+"' AND TO_HOST='%'")))throw Error('APP_ROLE_PRIVILEGES_REJECTED');
 if((await migrateMaterialParameters({db})).status!=='applied')throw Error('MATERIAL_PARAMETERS_SCHEMA_REQUIRED');
 const names=parameterTables.map(table=>"'"+table+"'").join(',');
 const rows=(await db.query('SELECT TABLE_NAME,PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE='+grantee+" AND TABLE_SCHEMA='"+name+"' AND TABLE_NAME IN ("+names+') ORDER BY TABLE_NAME,PRIVILEGE_TYPE')).split('\n').filter(Boolean).map(line=>line.split('\t'));
 if(rows.some(([table,right,grantable])=>!parameterRights[table]?.includes(right)||grantable!=='NO'))throw Error('APP_TABLE_PRIVILEGES_REJECTED');
 if(nonempty(await db.query('SELECT TABLE_NAME,COLUMN_NAME,PRIVILEGE_TYPE FROM information_schema.COLUMN_PRIVILEGES WHERE GRANTEE='+grantee+" AND TABLE_SCHEMA='"+name+"' AND TABLE_NAME IN ("+names+')')))throw Error('APP_COLUMN_PRIVILEGES_REJECTED');
 const missing=parameterTables.flatMap(table=>parameterRights[table].filter(right=>!rows.some(row=>row[0]===table&&row[1]===right)).map(right=>({table,right})));
 if(!missing.length)return {status:'applied',skipped:true,tableCount:parameterTables.length};
 if(!apply)return {status:'pending',missing};
 for(const table of parameterTables){const rights=missing.filter(row=>row.table===table).map(row=>row.right);if(rights.length)await db.query('GRANT '+rights.join(',')+' ON `'+name+'`.`'+table+'` TO '+principal);}
 const verified=await grantMaterialParametersPrivileges({db,appUser:name==='mmj_renovation'?undefined:user});if(verified.status!=='applied')throw Error('APP_GRANTS_INCOMPLETE');return {...verified,skipped:false};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 let db;try{
  const args=process.argv.slice(2),options={database:'mmj_renovation'};let grants=false;
  for(let index=0;index<args.length;index++){
   const arg=args[index];
   if(arg==='--apply')options.apply=true;else if(arg==='--check')options.apply=false;else if(arg==='--maintenance-confirmed')options.maintenanceConfirmed=true;else if(arg==='--grant-privileges')grants=true;
   else if(['--database','--backup-dir','--backup-sha','--app-user'].includes(arg)&&args[index+1])options[{'--database':'database','--backup-dir':'backupDir','--backup-sha':'backupSha','--app-user':'appUser'}[arg]]=args[++index];else throw Error('UNKNOWN_ARGUMENT');
  }
  validateTarget(options.database);if(!targetPattern.test(options.database))throw Error('TARGET_NOT_ALLOWED');
  db=openAdmin(options.database);console.log(JSON.stringify(await (grants?grantMaterialParametersPrivileges:migrateMaterialParameters)({...options,db})));
 }catch(error){console.error(JSON.stringify({status:'failed',code:/^[A-Z0-9_]+$/.test(error.message)?error.message:'MATERIAL_PARAMETERS_MIGRATION_FAILED',message:'迁移或授权停止；保留台账与已建对象，不自动恢复或掩盖宽权限'}));process.exitCode=1;}
 finally{db?.close();}
}
