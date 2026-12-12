import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {root,hash,migrations,migrationTables,businessTables,validateTarget} from '../src/migrate.js';
import {esaTables,esaRights} from '../src/esa-config.js';
import {migrateESACache,grantESACachePrivileges,esaMigrationStatements} from '../src/migrate-esa-cache.js';
import {baseTables,submissionUpdates,verifyApplicationPrivileges} from '../src/database-security.js';

// 真实迁移器/权限验证器使用SQL通道替身；没有执行正式DDL、GRANT或Docker操作。
const writeSQL=sql=>/^(CREATE|INSERT|UPDATE|DELETE|GRANT|REVOKE|DROP|TRUNCATE|ALTER)\b/i.test(sql);
const mediaWatermarkChecksum=hash(await readFile(path.join(root,'db/migrations/013_media_watermark.sql')));
const structure=count=>Object.fromEntries([...businessTables,'schema_migrations',...migrationTables(count)].sort().map(name=>[name,'CREATE TABLE `'+name+'` (id INT)']));
async function adminFixture(options={}){
 const {ledgerCount=10,name='mmj_esa_123456abcdef'}=options;
 const schema=structure(ledgerCount),queries=[];
 const ledger=await Promise.all(migrations.slice(0,ledgerCount).map(async(entry,index)=>[entry.version,entry.filename,hash(await readFile(path.join(root,'db/migrations',entry.filename))),'applied',index===ledgerCount-1?hash(JSON.stringify(schema)):'a'.repeat(64)]));
 if(options.status)ledger.at(-1)[3]=options.status;
 if(options.checksumMismatch)ledger[0][2]='0'.repeat(64);
 if(options.schemaDrift)ledger.at(-1)[4]='0'.repeat(64);
 const initialLedger=JSON.parse(JSON.stringify(ledger));
 const tables=new Set(Object.keys(schema));if(name==='mmj_renovation')tables.add('phase2_probe');if(options.extraTable)tables.add('unexpected_table');
 const rights=(options.tablePrivileges??[]).map(row=>[...row]);let createCount=0;
 const db={query:async sql=>{
  queries.push(sql);
  if(sql==='SELECT DATABASE()')return name;
  if(sql==='SELECT VERSION(),@@lower_case_table_names')return options.server??'8.4.7\t2';
  if(sql.startsWith('SELECT GET_LOCK('))return options.lockBusy?'0':'1';
  if(sql.startsWith('SELECT RELEASE_LOCK('))return '1';
  if(sql==='SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')return ledger.map(row=>row.join('\t')).join('\n');
  if(sql.startsWith('SHOW CREATE TABLE `')){const table=sql.match(/^SHOW CREATE TABLE `([^`]+)`$/)?.[1];if(!tables.has(table))throw Error('MOCK_TABLE_MISSING');return table+'\t'+(schema[table]??('CREATE TABLE `'+table+'` (id INT)'));}
  if(sql==='SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY table_name')return [...tables].sort().join('\n');
  if(sql.startsWith('INSERT INTO schema_migrations(')){const entry=migrations[10];ledger.push(['011',entry.filename,hash(await readFile(path.join(root,'db/migrations',entry.filename))),'running','']);return '';}
  if(sql.startsWith('CREATE TABLE ')){createCount++;if(options.failAtCreate===createCount)throw Error('MOCK_DDL_FAILURE');const table=sql.match(/^CREATE TABLE ([a-z_]+) \(/)?.[1];assert.ok(esaTables.includes(table));tables.add(table);schema[table]='CREATE TABLE `'+table+'` (id INT)';return '';}
  if(sql.startsWith("UPDATE schema_migrations SET status='applied'")){ledger.at(-1)[3]='applied';ledger.at(-1)[4]=sql.match(/schema_hash='([a-f0-9]{64})'/)[1];return '';}
  if(sql.startsWith("UPDATE schema_migrations SET status='failed'")){ledger.at(-1)[3]='failed';return '';}
  if(sql.startsWith('SELECT COUNT(*) FROM mysql.user'))return options.userMissing?'0':'1';
  if(sql.includes('FROM information_schema.USER_PRIVILEGES'))return options.globalPrivileges??'';
  if(sql.includes('FROM information_schema.SCHEMA_PRIVILEGES'))return options.schemaPrivileges??'';
  if(sql.includes('FROM mysql.role_edges'))return options.rolePrivileges??'';
  if(sql.includes('FROM information_schema.TABLE_PRIVILEGES'))return rights.map(row=>row.join('\t')).join('\n');
  if(sql.includes('FROM information_schema.COLUMN_PRIVILEGES'))return options.columnPrivileges??'';
  if(sql.startsWith('GRANT ')){const match=/^GRANT ([A-Z,]+) ON `([^`]+)`\.`([^`]+)` TO 'esa_app'@'%'$/.exec(sql);assert.ok(match);assert.equal(match[2],name);for(const right of match[1].split(','))rights.push([match[3],right,'NO']);return '';}
  throw Error('未预期的隔离SQL：'+sql.slice(0,100));
 }};
 return {db,queries,ledger,initialLedger,tables,rights};
}

test('011只接受六表CREATE，拒绝附加DML/DDL/改名且白名单新增隔离库',async()=>{
 const bytes=await readFile(path.join(root,'db/migrations/011_esa_cache.sql'));
 assert.equal(esaMigrationStatements(bytes).length,6);
 for(const sql of [bytes+'\nDROP TABLE accounts;',bytes+'\nINSERT INTO esa_cache_logs VALUES (1);',bytes.toString().replace('CREATE TABLE esa_cache_logs (','CREATE TABLE private_logs ('),bytes.toString().replace('CREATE TABLE esa_cache_jobs (','ALTER TABLE esa_cache_jobs (')])assert.throws(()=>esaMigrationStatements(Buffer.from(sql)),/ESA_MIGRATION_SQL_REJECTED/);
 assert.doesNotThrow(()=>validateTarget('mmj_esa_123456abcdef'));
 assert.throws(()=>validateTarget('mmj_esa_bad'),/TARGET_NOT_ALLOWED/);
});

test('迁移默认只读检查010完整基线，已有011只校验且不重复执行',async()=>{
 const pending=await adminFixture();const result=await migrateESACache({db:pending.db});assert.equal(result.status,'pending');assert.equal(result.statementCount,6);assert.equal(pending.queries.filter(writeSQL).length,0);assert.deepEqual(pending.ledger,pending.initialLedger);
 const done=await adminFixture({ledgerCount:11});assert.deepEqual((await migrateESACache({db:done.db})).status,'applied');assert.equal(done.queries.filter(writeSQL).length,0);
 assert.ok(pending.queries.at(-1).startsWith('SELECT RELEASE_LOCK('));
});

test('迁移拒绝错误目标、缺维护、缺可信备份、旧/失败/篡改台账、漂移及未知对象',async()=>{
 await assert.rejects(migrateESACache(),/EXPLICIT_DATABASE_REQUIRED/);
 for(const [options,expected]of [[{name:'unrelated'},'TARGET_NOT_ALLOWED'],[{ledgerCount:9},'MIGRATION_BASELINE_REJECTED'],[{status:'running'},'MIGRATION_BASELINE_REJECTED'],[{status:'failed'},'MIGRATION_BASELINE_REJECTED'],[{checksumMismatch:true},'MIGRATION_BASELINE_REJECTED'],[{schemaDrift:true},'SCHEMA_DRIFT'],[{extraTable:true},'EXISTING_OBJECT_CONFLICT'],[{lockBusy:true},'MIGRATION_LOCK_BUSY'],[{server:'8.0.40\t2'},'MYSQL_VERSION_OR_CASE_MISMATCH']]){
  const f=await adminFixture(options);await assert.rejects(migrateESACache({db:f.db}),new RegExp(expected));assert.equal(f.queries.filter(writeSQL).length,0);
 }
 const noMaintenance=await adminFixture();await assert.rejects(migrateESACache({db:noMaintenance.db,apply:true}),/MAINTENANCE_REQUIRED/);
 const production=await adminFixture({name:'mmj_renovation'});await assert.rejects(migrateESACache({db:production.db,apply:true,maintenanceConfirmed:true}),/VERIFIED_BACKUP_REQUIRED/);assert.equal(production.queries.filter(writeSQL).length,0);
});

test('隔离SQL通道验证六表顺序、011台账与010原台账不变；DDL失败保留现场',async()=>{
 const f=await adminFixture();const result=await migrateESACache({db:f.db,apply:true,maintenanceConfirmed:true});assert.equal(result.status,'applied');assert.equal(result.grantsApplied,false);assert.equal(f.ledger.length,11);assert.equal(f.ledger.at(-1)[3],'applied');assert.deepEqual(f.ledger.slice(0,10),f.initialLedger);assert.equal(f.queries.filter(sql=>sql.startsWith('CREATE TABLE ')).length,6);assert.ok(!f.queries.some(sql=>/^(GRANT|REVOKE|DROP|DELETE|TRUNCATE)\b/.test(sql)));
 const failed=await adminFixture({failAtCreate:2});await assert.rejects(migrateESACache({db:failed.db,apply:true,maintenanceConfirmed:true}),/MOCK_DDL_FAILURE/);assert.equal(failed.ledger.at(-1)[3],'failed');assert.ok(failed.tables.has('esa_cache_settings'));assert.ok(!failed.tables.has('esa_cache_resources'));assert.deepEqual(failed.ledger.slice(0,10),failed.initialLedger);assert.ok(failed.queries.at(-1).startsWith('SELECT RELEASE_LOCK('));
 await assert.rejects(migrateESACache({db:failed.db,apply:true,maintenanceConfirmed:true}),/MIGRATION_BASELINE_REJECTED/);assert.equal(failed.queries.filter(sql=>sql.startsWith('CREATE TABLE ')).length,2);
});

test('最小授权默认只读；仅六表缺失权限可授予，日志无UPDATE/DELETE',async()=>{
 const pending=await adminFixture({ledgerCount:11});const plan=await grantESACachePrivileges({db:pending.db,appUser:'esa_app'});assert.equal(plan.status,'pending');assert.equal(plan.missing.length,17);assert.equal(pending.queries.filter(writeSQL).length,0);
 const f=await adminFixture({ledgerCount:11});const result=await grantESACachePrivileges({db:f.db,appUser:'esa_app',apply:true,maintenanceConfirmed:true});assert.equal(result.status,'applied');assert.equal(result.tableCount,6);const grants=f.queries.filter(sql=>sql.startsWith('GRANT '));assert.equal(grants.length,6);assert.ok(grants.includes("GRANT SELECT,INSERT ON `mmj_esa_123456abcdef`.`esa_cache_logs` TO 'esa_app'@'%'") );assert.ok(!grants.some(sql=>/DELETE|ALL|\*|WITH GRANT OPTION/.test(sql)));assert.ok(!f.queries.some(sql=>sql.startsWith('REVOKE ')));
});

test('授权拒绝宽权限、角色、列授权、过量新表权限、错账号及未迁移状态',async()=>{
 for(const [options,expected]of [[{globalPrivileges:'SUPER'},'APP_GLOBAL_PRIVILEGES_REJECTED'],[{schemaPrivileges:'mmj_esa_123456abcdef\tSELECT'},'APP_SCHEMA_PRIVILEGES_REJECTED'],[{rolePrivileges:'broad_role\t%'},'APP_ROLE_PRIVILEGES_REJECTED'],[{tablePrivileges:[['esa_cache_logs','UPDATE','NO']]},'APP_TABLE_PRIVILEGES_REJECTED'],[{tablePrivileges:[['esa_cache_items','SELECT','YES']]},'APP_TABLE_PRIVILEGES_REJECTED'],[{columnPrivileges:'esa_cache_items\turl\tUPDATE'},'APP_COLUMN_PRIVILEGES_REJECTED'],[{userMissing:true},'APP_ACCOUNT_INVALID']]){
  const f=await adminFixture({ledgerCount:11,...options});await assert.rejects(grantESACachePrivileges({db:f.db,appUser:'esa_app',apply:true,maintenanceConfirmed:true}),new RegExp(expected));assert.equal(f.queries.filter(writeSQL).length,0);
 }
 const old=await adminFixture();await assert.rejects(grantESACachePrivileges({db:old.db,appUser:'esa_app'}),/ESA_SCHEMA_REQUIRED/);
 const rootUser=await adminFixture({ledgerCount:11});await assert.rejects(grantESACachePrivileges({db:rootUser.db,appUser:'root'}),/APP_ACCOUNT_INVALID/);
 const prod=await adminFixture({name:'mmj_renovation',ledgerCount:11});await assert.rejects(grantESACachePrivileges({db:prod.db,appUser:'override'}),/PRODUCTION_USER_OVERRIDE_REJECTED/);
});

function runtimeFixture({esa=false,extra=[],global=[],schema=[]}={}){
 const name='mmj_esa_123456abcdef';
 const rights=Object.fromEntries(baseTables.map(table=>[table,['SELECT','INSERT','UPDATE','DELETE']]));Object.assign(rights,{customer_design_access:['SELECT','INSERT','UPDATE'],audit_logs:['SELECT','INSERT'],design_plan_drafts:['SELECT','INSERT','UPDATE'],design_plan_submissions:['SELECT','INSERT'],design_plan_work_refs:['SELECT','INSERT','DELETE']});if(esa)Object.assign(rights,esaRights);
 const rows=Object.entries(rights).flatMap(([TABLE_NAME,values])=>values.map(PRIVILEGE_TYPE=>({TABLE_SCHEMA:name,TABLE_NAME,PRIVILEGE_TYPE,IS_GRANTABLE:'NO'}))).concat(extra.map(row=>({TABLE_SCHEMA:name,IS_GRANTABLE:'NO',...row})));
 return {query:async sql=>{
  if(sql.includes('FROM information_schema.USER_PRIVILEGES'))return global;
  if(sql.includes('FROM information_schema.SCHEMA_PRIVILEGES'))return schema;
  if(sql.includes('FROM information_schema.TABLE_PRIVILEGES'))return rows;
  if(sql==='SELECT DATABASE() AS name,CURRENT_ROLE() AS activeRole')return [{name,activeRole:'NONE'}];
  if(sql.includes('FROM information_schema.COLUMN_PRIVILEGES'))return submissionUpdates.map(COLUMN_NAME=>({TABLE_SCHEMA:name,TABLE_NAME:'design_plan_submissions',COLUMN_NAME,PRIVILEGE_TYPE:'UPDATE',IS_GRANTABLE:'NO'}));
  if(sql==="SELECT status,filename,checksum FROM schema_migrations WHERE version='013'")return [{status:'applied',filename:'013_media_watermark.sql',checksum:mediaWatermarkChecksum}];
  if(sql.includes('FROM information_schema.COLUMNS'))return [{COLUMN_TYPE:'tinyint(1)',IS_NULLABLE:'NO',COLUMN_DEFAULT:'1',EXTRA:''}];
  if(sql.includes('FROM information_schema.TABLE_CONSTRAINTS'))return [{CHECK_CLAUSE:'(`watermark_enabled` in (0,1))',ENFORCED:'YES'}];
  throw Error('未预期的运行权限SQL');
 }};
}

test('启动只读权限门禁仅启用ESA才要求六表，但任何开关下拒绝日志更新和库级权限',async()=>{
 assert.equal((await verifyApplicationPrivileges(runtimeFixture())).通过,true);
 await assert.rejects(verifyApplicationPrivileges(runtimeFixture(),{esaEnabled:true}),{code:'APP_PRIVILEGES_MISSING'});
 const exact=await verifyApplicationPrivileges(runtimeFixture({esa:true}),{esaEnabled:true});assert.equal(exact.通过,true);assert.equal(exact.ESA权限要求,true);
 assert.equal((await verifyApplicationPrivileges(runtimeFixture({esa:true}))).通过,true);
 for(const esaEnabled of [false,true])await assert.rejects(verifyApplicationPrivileges(runtimeFixture({esa:true,extra:[{TABLE_NAME:'esa_cache_logs',PRIVILEGE_TYPE:'UPDATE'}]}),{esaEnabled}),{code:'APP_TABLE_PRIVILEGES'});
 await assert.rejects(verifyApplicationPrivileges(runtimeFixture({esa:true,schema:[{PRIVILEGE_TYPE:'SELECT'}]}),{esaEnabled:true}),{code:'APP_BROAD_PRIVILEGES'});
});
