// 009仅手工执行；默认只读。生产apply要求显式维护确认、可信完整备份与已停止的本项目API。
// 多条MySQL DDL会隐式提交：失败保留running/failed台账和已建对象，禁止静默重跑或自动删表回退。
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {root,hash,snapshot,tableNames,verifyBackup,migrations,migrationTables,openAdmin,validateTarget} from './migrate.js';

export const designerMigrationFile='009_designer_workflow.sql';
export const designerTables=Object.freeze(['design_plan_drafts','design_plan_submissions','design_plan_work_refs']);
const files=migrations.slice(0,9).map(entry=>entry.filename);
function loadStatements(bytes){
 const sql=bytes.toString('utf8').replace(/^--[^\n]*$/gm,'');
 const statements=sql.split(';').map(s=>s.trim()).filter(Boolean);
 const names=statements.map(s=>s.match(/^(?:ALTER TABLE|CREATE TABLE) ([a-z_]+)/)?.[1]);
 if(JSON.stringify(names)!==JSON.stringify(['accounts','design_plans',...designerTables])||
    /\b(INSERT|UPDATE|DELETE|TRUNCATE|GRANT|REVOKE|USE|DROP TABLE|DROP COLUMN)\b/i.test(sql.replace(/ON UPDATE CURRENT_TIMESTAMP\(3\)/g,'')))throw Error('DESIGNER_MIGRATION_SQL_REJECTED');
 return statements;
}
function requireProductionStopped(){
 const p=spawnSync('docker',['inspect','mmj_renovation-api-1','--format','{"running":{{json .State.Running}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},"service":{{json (index .Config.Labels "com.docker.compose.service")}}}'],{encoding:'utf8',windowsHide:true,timeout:20000});
 let state;try{state=JSON.parse(p.stdout);}catch{throw Error('API_MUST_BE_STOPPED');}
 if(p.error||p.status!==0||state.running!==false||state.project!=='mmj_renovation'||state.service!=='api')throw Error('API_MUST_BE_STOPPED');
}
const submissionUpdateColumns=Object.freeze(['state','version','reviewed_by','reviewed_at','return_reason','published_plan_id','published_plan_version']);
const desiredTableRights=Object.freeze({design_plan_drafts:['SELECT','INSERT','UPDATE'],design_plan_submissions:['SELECT','INSERT'],design_plan_work_refs:['SELECT','INSERT','DELETE']});
function applicationUser(){
 const p=spawnSync('docker',['exec','mmj_renovation-mysql-1','sh','-c','printf "%s" "$MYSQL_USER"'],{encoding:'utf8',windowsHide:true,timeout:20000});
 const user=p.stdout?.trim();if(p.error||p.status!==0||!/^[a-z][a-z0-9_]*$/.test(user??'')||user==='root')throw Error('APP_ACCOUNT_INVALID');return user;
}
// 单独的最小应用权限门禁。不会自动撤销或掩盖已有宽授权；快照列只能INSERT，审核结果仅七列UPDATE。
export async function grantDesignerWorkflowPrivileges({db,apply=false,maintenanceConfirmed=false,backupDir,backupSha,appUser}={}){
 if(!db?.query)throw Error('EXPLICIT_DATABASE_REQUIRED');
 const database=await db.query('SELECT DATABASE()');if(!/^(mmj_renovation|mmj_designer_[a-f0-9]{12})$/.test(database))throw Error('TARGET_NOT_ALLOWED');
 if(apply&&!maintenanceConfirmed)throw Error('MAINTENANCE_REQUIRED');
 if(database==='mmj_renovation'){if(appUser!==undefined)throw Error('PRODUCTION_USER_OVERRIDE_REJECTED');if(apply){verifyBackup(backupDir,backupSha);requireProductionStopped();}}
 const user=database==='mmj_renovation'?applicationUser():appUser;
 if(!/^[a-z][a-z0-9_]{0,31}$/.test(user??'')||user==='root')throw Error('APP_ACCOUNT_INVALID');
 const principal="'"+user+"'@'%'",grantee="CONCAT(CHAR(39),'"+user+"',CHAR(39),'@',CHAR(39),'%',CHAR(39))";
 const nonempty=text=>Boolean(String(text??'').trim());
 if(await db.query("SELECT COUNT(*) FROM mysql.user WHERE User='"+user+"' AND Host='%'")!=='1')throw Error('APP_ACCOUNT_INVALID');
 if(nonempty(await db.query('SELECT PRIVILEGE_TYPE FROM information_schema.USER_PRIVILEGES WHERE GRANTEE='+grantee+" AND PRIVILEGE_TYPE<>'USAGE'")))throw Error('APP_GLOBAL_PRIVILEGES_REJECTED');
 if(nonempty(await db.query("SELECT TABLE_SCHEMA,PRIVILEGE_TYPE FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE="+grantee)))throw Error('APP_SCHEMA_PRIVILEGES_REJECTED');
 if(nonempty(await db.query("SELECT FROM_USER,FROM_HOST FROM mysql.role_edges WHERE TO_USER='"+user+"' AND TO_HOST='%'") ))throw Error('APP_ROLE_PRIVILEGES_REJECTED');
 const schema=await migrateDesignerWorkflow({db});if(schema.status!=='applied')throw Error('DESIGNER_SCHEMA_REQUIRED');
 const names=designerTables.map(x=>"'"+x+"'").join(',');
 const tableRows=(await db.query('SELECT TABLE_NAME,PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE='+grantee+" AND TABLE_SCHEMA='"+database+"' AND TABLE_NAME IN ("+names+") ORDER BY TABLE_NAME,PRIVILEGE_TYPE")).split('\n').filter(Boolean).map(x=>x.split('\t'));
 for(const[table,right,grantable]of tableRows)if(!desiredTableRights[table]?.includes(right)||grantable!=='NO')throw Error('APP_TABLE_PRIVILEGES_REJECTED');
 const columnRows=(await db.query('SELECT TABLE_NAME,COLUMN_NAME,PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.COLUMN_PRIVILEGES WHERE GRANTEE='+grantee+" AND TABLE_SCHEMA='"+database+"' AND TABLE_NAME IN ("+names+") ORDER BY TABLE_NAME,COLUMN_NAME,PRIVILEGE_TYPE")).split('\n').filter(Boolean).map(x=>x.split('\t'));
 for(const[table,column,right,grantable]of columnRows)if(table!=='design_plan_submissions'||right!=='UPDATE'||!submissionUpdateColumns.includes(column)||grantable!=='NO')throw Error('APP_COLUMN_PRIVILEGES_REJECTED');
 const missingTables=Object.entries(desiredTableRights).map(([table,rights])=>({table,rights:rights.filter(right=>!tableRows.some(row=>row[0]===table&&row[1]===right))})).filter(x=>x.rights.length);
 const missingColumns=submissionUpdateColumns.filter(column=>!columnRows.some(row=>row[0]==='design_plan_submissions'&&row[1]===column&&row[2]==='UPDATE'));
 const result={status:missingTables.length||missingColumns.length?'pending':'applied',schemaVersion:'009',tableGrants:missingTables,columnUpdates:missingColumns,skipped:!missingTables.length&&!missingColumns.length,secretsLogged:false};
 if(!apply||result.skipped)return result;
 for(const item of missingTables)await db.query('GRANT '+item.rights.join(',')+' ON `'+database+'`.`'+item.table+'` TO '+principal);
 if(missingColumns.length)await db.query('GRANT UPDATE ('+missingColumns.map(x=>'`'+x+'`').join(',')+') ON `'+database+'`.`design_plan_submissions` TO '+principal);
 const verified=await grantDesignerWorkflowPrivileges({db,appUser:database==='mmj_renovation'?undefined:user});
 if(verified.status!=='applied')throw Error('APP_GRANTS_INCOMPLETE');return {...result,status:'applied',skipped:false};
}
export async function migrateDesignerWorkflow({db,apply=false,maintenanceConfirmed=false,backupDir,backupSha}={}){
 if(!db?.query)throw Error('EXPLICIT_DATABASE_REQUIRED');
 const name=await db.query('SELECT DATABASE()');
 if(!/^(mmj_renovation|mmj_designer_[a-f0-9]{12})$/.test(name))throw Error('TARGET_NOT_ALLOWED');
 if(apply&&!maintenanceConfirmed)throw Error('MAINTENANCE_REQUIRED');
 if(apply&&name==='mmj_renovation'){verifyBackup(backupDir,backupSha);requireProductionStopped();}
 let locked=false,running=false;
 try{
  const server=(await db.query('SELECT VERSION(),@@lower_case_table_names')).split('\t');
  if(!/^8\.4\./.test(server[0])||server[1]!=='2')throw Error('MYSQL_VERSION_OR_CASE_MISMATCH');
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+name+"',0)")==='1';
  if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  const ledger=(await db.query('SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')).split('\n').map(r=>r.split('\t'));
  if(![8,9].includes(ledger.length))throw Error('MIGRATION_BASELINE_REJECTED');
  for(let i=0;i<ledger.length;i++){
   if(ledger[i][0]!==String(i+1).padStart(3,'0')||ledger[i][1]!==files[i]||ledger[i][3]!=='applied'||
      hash(await readFile(path.join(root,'db/migrations',files[i])))!==ledger[i][2])throw Error('MIGRATION_BASELINE_REJECTED');
  }
  const structure=await snapshot(db,migrationTables(ledger.length));
  if(hash(JSON.stringify(structure))!==ledger.at(-1)[4])throw Error('SCHEMA_DRIFT');
  if(JSON.stringify(await tableNames(db))!==JSON.stringify([...Object.keys(structure),...(name==='mmj_renovation'?['phase2_probe']:[])].sort()))throw Error('EXISTING_OBJECT_CONFLICT');
  const bytes=await readFile(path.join(root,'db/migrations',designerMigrationFile)),checksum=hash(bytes),statements=loadStatements(bytes);
  if(ledger.length===9)return {version:'009',status:'applied',skipped:true,checksum};
  if(!apply)return {version:'009',status:'pending',checksum,baseVerified:true,statementCount:statements.length};
  await db.query("INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('009','"+designerMigrationFile+"','"+checksum+"','running')");running=true;
  for(const statement of statements)await db.query(statement);
  const after=await snapshot(db,migrationTables(9)),expected=[...Object.keys(after),...(name==='mmj_renovation'?['phase2_probe']:[])].sort();
  if(JSON.stringify(await tableNames(db))!==JSON.stringify(expected))throw Error('EXISTING_OBJECT_CONFLICT');
  const schemaHash=hash(JSON.stringify(after));
  await db.query("UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash='"+schemaHash+"' WHERE version='009' AND status='running'");running=false;
  return {version:'009',status:'applied',skipped:false,checksum,schemaHash,statementCount:statements.length,grantsApplied:false};
 }catch(error){
  if(running)await db.query("UPDATE schema_migrations SET status='failed',error_code='DESIGNER_WORKFLOW_FAILED' WHERE version='009' AND status='running'").catch(()=>{});
  throw error;
 }finally{if(locked)await db.query("SELECT RELEASE_LOCK('mmj_migration:"+name+"')").catch(()=>{});}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 let db;
 try{
  const args=process.argv.slice(2),options={database:'mmj_renovation'};
  for(let i=0;i<args.length;i++){
   const a=args[i];
   if(a==='--apply')options.apply=true;
   else if(a==='--check')options.apply=false;
   else if(a==='--maintenance-confirmed')options.maintenanceConfirmed=true;
   else if(['--database','--backup-dir','--backup-sha'].includes(a)&&args[i+1])options[{'--database':'database','--backup-dir':'backupDir','--backup-sha':'backupSha'}[a]]=args[++i];
   else throw Error('UNKNOWN_ARGUMENT');
  }
  validateTarget(options.database);db=openAdmin(options.database);
  console.log(JSON.stringify(await migrateDesignerWorkflow({...options,db})));
 }catch(error){console.error(JSON.stringify({status:'failed',code:/^[A-Z0-9_]+$/.test(error.message)?error.message:'DESIGNER_MIGRATION_FAILED',message:'迁移停止；不自动删除对象或恢复旧数据，请核对台账与安全门禁'}));process.exitCode=1;}
 finally{db?.close();}
}
