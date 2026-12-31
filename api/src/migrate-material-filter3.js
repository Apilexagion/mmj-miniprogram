// 015 仅手动执行；默认只读。生产 apply 另需明确确认、停写后新鲜完整备份和 API 停止。
// ALTER 隐式提交；失败保留 running/failed 台账与现存结构，不删列、不恢复旧数据、不授予权限。
// 使用 mysql 容器本地 socket 管理通道；因容器 compose 标签仍保留旧目录名，独立实现容器身份核对。
import {readFile} from 'node:fs/promises';
import {spawn,spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {root,hash,snapshot,tableNames,verifyBackup,migrations,migrationTables,validateTarget} from './migrate.js';

export const filter3MigrationFile='015_material_filter3.sql';
const targetPattern=/^(mmj_renovation|mmj_material_[a-f0-9]{12})$/;
const statements=[
 "ALTER TABLE materials ADD COLUMN filter_3_value VARCHAR(100) NULL AFTER filter_2_value, ADD KEY idx_materials_filter3 (category_id,filter_3_value,state,sort_order,id)",
 "ALTER TABLE material_categories ADD COLUMN filter_3_label VARCHAR(40) NULL AFTER filter_2_label",
 "ALTER TABLE material_filter_options MODIFY COLUMN slot ENUM('filter1','filter2','filter3') NOT NULL",
];
export function filter3MigrationStatements(bytes){
 if(!Buffer.isBuffer(bytes))throw Error('FILTER3_MIGRATION_SQL_REJECTED');
 const parts=bytes.toString('utf8').replace(/^--[^\n]*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean);
 if(JSON.stringify(parts)!==JSON.stringify(statements))throw Error('FILTER3_MIGRATION_SQL_REJECTED');
 return parts;
}
function dockerInspect(name){
 const p=spawnSync('docker',['--context','desktop-linux','inspect',name,'--format','{"Id":{{json .Id}},"Running":{{json .State.Running}},"FinishedAt":{{json .State.FinishedAt}},"Project":{{json (index .Config.Labels "com.docker.compose.project")}},"Service":{{json (index .Config.Labels "com.docker.compose.service")}},"Mounts":{{json .Mounts}}}'],{encoding:'utf8',windowsHide:true,timeout:20000});
 if(p.error||p.status!==0)throw Error('CONTAINER_INSPECT_FAILED');
 return JSON.parse(p.stdout);
}
function requireApiStopped(){
 const st=dockerInspect('mmj_renovation-api-1');
 if(st.Running!==false||st.Project!=='mmj_renovation'||st.Service!=='api')throw Error('API_MUST_BE_STOPPED');
 return st;
}
function openMysqlAdmin(database){
 validateTarget(database);
 if(process.env.COMPUTERNAME!=='MMJ-2080TI')throw Error('WRONG_SERVER');
 const info=dockerInspect('mmj_renovation-mysql-1');
 if(info.Running!==true||info.Project!=='mmj_renovation'||info.Service!=='mysql')throw Error('MYSQL_CONTAINER_MISMATCH');
 const data=(info.Mounts||[]).filter(m=>m.Destination==='/var/lib/mysql');
 if(data.length!==1||data[0].Type!=='bind'||path.resolve(data[0].Source).toLowerCase()!=='e:\\mmj_mp_storage\\mysql_mmj_renovation')throw Error('MYSQL_STORAGE_MISMATCH');
 const p=spawn('docker',['--context','desktop-linux','exec','-i',info.Id,'sh','-c',
   'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; exec mysql --protocol=socket --user=root --default-character-set=utf8mb4 --batch --raw --skip-column-names --unbuffered --binary-mode "$1"','sh',database],{windowsHide:true,stdio:['pipe','pipe','pipe']});
 let buffer='',stderr='',pending=null,dead=false;
 p.stdout.setEncoding('utf8');p.stderr.setEncoding('utf8');
 const fail=()=>{dead=true;if(pending){clearTimeout(pending.timer);pending.reject(new Error(stderr.match(/ERROR (\d+)/)?.[0]?.replace(' ','_')??'MYSQL_CHANNEL_FAILED'));pending=null;}};
 p.stderr.on('data',s=>{stderr=(stderr+s).slice(-8192);});
 p.on('error',fail);p.on('close',fail);p.stdin.on('error',fail);
 p.stdout.on('data',s=>{buffer+=s;let pos;while((pos=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,pos).replace(/\r$/,'');buffer=buffer.slice(pos+1);if(!pending)continue;if(line===pending.marker){const job=pending;pending=null;clearTimeout(job.timer);job.resolve(job.lines.join('\n'));}else pending.lines.push(line);}});
 return {id:info.Id,query(sql){if(dead||pending)return Promise.reject(new Error('MYSQL_SESSION_NOT_READY'));return new Promise((resolve,reject)=>{const marker='mmj_end_'+randomUUID().replaceAll('-','');const timer=setTimeout(()=>{fail();p.kill();},60000);pending={resolve,reject,marker,timer,lines:[]};p.stdin.write(sql.trim().replace(/;?$/,';')+`\nSELECT '${marker}';\n`);});},close(){p.stdin.end();},abort(){p.stdin.destroy();p.kill();}};
}
function maintenanceGate(name,{apply,maintenanceConfirmed,backupDir,backupSha}){
 if(apply&&!maintenanceConfirmed)throw Error('MAINTENANCE_REQUIRED');
 if(apply&&name==='mmj_renovation'){verifyBackup(backupDir,backupSha);requireApiStopped();}
}
function previousStructure(structure){
 const colLine=/^  `filter_3_value` varchar\(100\) DEFAULT NULL,$/;
 const keyLine=/^  KEY `idx_materials_filter3` \(`category_id`,`filter_3_value`,`state`,`sort_order`,`id`\),$/;
 const labelLine=/^  `filter_3_label` varchar\(40\) DEFAULT NULL,$/;
 const ddl=structure?.materials;if(typeof ddl!=='string')throw Error('FILTER3_SCHEMA_REJECTED');
 const lines=ddl.split('\n');
 if(lines.filter(l=>colLine.test(l)).length!==1||lines.filter(l=>keyLine.test(l)).length!==1)throw Error('FILTER3_SCHEMA_REJECTED');
 const rest=lines.filter(l=>!colLine.test(l)&&!keyLine.test(l));
 let end=rest.findIndex(l=>/^\) ENGINE=/.test(l));if(end<2||end!==rest.length-1)throw Error('FILTER3_SCHEMA_REJECTED');
 rest[end-1]=rest[end-1].replace(/,$/,'');
 structure={...structure,materials:rest.join('\n')};
 const cats=structure?.material_categories;if(typeof cats!=='string')throw Error('FILTER3_SCHEMA_REJECTED');
 const clines=cats.split('\n');
 if(clines.filter(l=>labelLine.test(l)).length!==1)throw Error('FILTER3_SCHEMA_REJECTED');
 const crest=clines.filter(l=>!labelLine.test(l));
 end=crest.findIndex(l=>/^\) ENGINE=/.test(l));if(end<2||end!==crest.length-1)throw Error('FILTER3_SCHEMA_REJECTED');
 crest[end-1]=crest[end-1].replace(/,$/,'');
 structure={...structure,material_categories:crest.join('\n')};
 const opt=structure?.material_filter_options;
 if(typeof opt!=='string'||opt.split('\n').filter(l=>l.includes("enum('filter1','filter2','filter3')")).length!==1)throw Error('FILTER3_SCHEMA_REJECTED');
 const olines=opt.split('\n').map(l=>l.replace("enum('filter1','filter2','filter3')","enum('filter1','filter2')"));
 structure={...structure,material_filter_options:olines.join('\n')};
 if(JSON.stringify(structure).includes('idx_materials_filter3')||JSON.stringify(structure).includes('filter_3_value')||JSON.stringify(structure).includes('filter_3_label'))throw Error('FILTER3_SCHEMA_REJECTED');
 return structure;
}

export async function migrateMaterialFilter3({db,apply=false,maintenanceConfirmed=false,confirmProduction=false,backupDir,backupSha}={}){
 if(!db||typeof db.query!=='function')throw Error('EXPLICIT_DATABASE_REQUIRED');
 const name=await db.query('SELECT DATABASE()');if(!targetPattern.test(name))throw Error('TARGET_NOT_ALLOWED');
 if(apply&&!maintenanceConfirmed)throw Error('MAINTENANCE_REQUIRED');
 if(apply&&name==='mmj_renovation'&&!confirmProduction)throw Error('PRODUCTION_CONFIRMATION_REQUIRED');
 maintenanceGate(name,{apply,maintenanceConfirmed,backupDir,backupSha});
 let locked=false,running=false;
 try{
  const server=(await db.query('SELECT VERSION(),@@lower_case_table_names')).split('\t');if(!/^8\.4\./.test(server[0])||server[1]!=='2')throw Error('MYSQL_VERSION_OR_CASE_MISMATCH');
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+name+"',0)")==='1';if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  const ledger=(await db.query('SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')).split('\n').filter(Boolean).map(l=>l.split('\t'));
  if(![14,15].includes(ledger.length))throw Error('MIGRATION_BASELINE_REJECTED');
  for(let i=0;i<14;i++){
   const e=ledger[i],k=migrations[i];
   if(e.length!==5||e[0]!==k.version||e[1]!==k.filename||e[3]!=='applied'||!/^[a-f0-9]{64}$/.test(e[2])||hash(await readFile(path.join(root,'db/migrations',k.filename)))!==e[2])throw Error('MIGRATION_BASELINE_REJECTED');
  }
  const bytes=await readFile(path.join(root,'db/migrations',filter3MigrationFile)),checksum=hash(bytes),stmts=filter3MigrationStatements(bytes);
  const expected=structure=>[...Object.keys(structure),...(name==='mmj_renovation'?['phase2_probe']:[])].sort();
  if(ledger.length===15){
   const e=ledger[14];if(e[0]!=='015'||e[1]!==filter3MigrationFile||e[2]!==checksum||e[3]!=='applied')throw Error('MIGRATION_BASELINE_REJECTED');
   const after=await snapshot(db,migrationTables(15));if(hash(JSON.stringify(after))!==e[4])throw Error('SCHEMA_DRIFT');
   return {version:'015',status:'applied',skipped:true,checksum,schemaHash:e[4],statementCount:stmts.length};
  }
  const before=await snapshot(db,migrationTables(15));
  if(JSON.stringify(await tableNames(db))!==JSON.stringify(expected(before)))throw Error('EXISTING_OBJECT_CONFLICT');
  if(before.materials.includes('filter_3_value')||before.material_categories.includes('filter_3_label'))throw Error('FILTER3_SCHEMA_REJECTED');
  if((await db.query('SELECT COUNT(*) FROM material_filter_options WHERE slot=\'filter3\'')).trim()!=='0')throw Error('FILTER3_SCHEMA_REJECTED');
  if(!apply)return {version:'015',status:'pending',checksum,baseVerified:true,statementCount:stmts.length,baselineHash:hash(JSON.stringify(before))};
  await db.query("INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('015','"+filter3MigrationFile+"','"+checksum+"','running')");running=true;
  for(const statement of stmts)await db.query(statement);
  const after=await snapshot(db,migrationTables(15));if(JSON.stringify(await tableNames(db))!==JSON.stringify(expected(after)))throw Error('EXISTING_OBJECT_CONFLICT');
  if(hash(JSON.stringify(previousStructure(after)))!==hash(JSON.stringify(before)))throw Error('PREVIOUS_SCHEMA_DRIFT');
  const schemaHash=hash(JSON.stringify(after));await db.query("UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash='"+schemaHash+"' WHERE version='015' AND status='running'");running=false;
  return {version:'015',status:'applied',skipped:false,checksum,schemaHash,statementCount:stmts.length};
 }catch(error){
  if(running)await db.query("UPDATE schema_migrations SET status='failed',error_code='FILTER3_MIGRATION_FAILED' WHERE version='015' AND status='running'").catch(()=>{});
  throw error;
 }finally{if(locked)await db.query("SELECT RELEASE_LOCK('mmj_migration:"+name+"')").catch(()=>{});}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 let db;try{
  const args=process.argv.slice(2),options={database:'mmj_renovation'};
  for(let i=0;i<args.length;i++){
   const a=args[i];
   if(a==='--apply')options.apply=true;else if(a==='--check')options.apply=false;else if(a==='--maintenance-confirmed')options.maintenanceConfirmed=true;else if(a==='--confirm-production')options.confirmProduction=true;
   else if(['--database','--backup-dir','--backup-sha'].includes(a)&&args[i+1])options[{'--database':'database','--backup-dir':'backupDir','--backup-sha':'backupSha'}[a]]=args[++i];else throw Error('UNKNOWN_ARGUMENT');
  }
  validateTarget(options.database);if(!targetPattern.test(options.database))throw Error('TARGET_NOT_ALLOWED');
  db=openMysqlAdmin(options.database);console.log(JSON.stringify(await migrateMaterialFilter3({...options,db})));
 }catch(error){console.error(JSON.stringify({status:'failed',code:/^[A-Z0-9_]+$/.test(error.message)?error.message:'FILTER3_MIGRATION_FAILED',message:'迁移停止；保留台账及结构，不自动恢复数据、删列或扩大权限'}));process.exitCode=1;}
 finally{db?.close();}
}
