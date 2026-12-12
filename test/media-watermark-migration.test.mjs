import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {root,hash,migrations,migrationTables,businessTables} from '../src/migrate.js';
import {mediaWatermarkMigrationStatements,mediaWatermarkPreviousStructure,verifyMediaWatermarkBackupFreshness,migrateMediaWatermark} from '../src/migrate-media-watermark.js';
import {verifyMediaWatermarkSchema} from '../src/database-security.js';

// 所有SQL由内存通道处理；不连接生产、不调用Docker、不执行实际DDL。
const file=path.join(root,'db/migrations/013_media_watermark.sql');
const bytes=await readFile(file),checksum=hash(bytes);
const mediaBefore="CREATE TABLE `media_files` (\n  `id` bigint unsigned NOT NULL AUTO_INCREMENT,\n  `purpose` enum('unclassified','business','avatar') NOT NULL DEFAULT 'unclassified',\n  PRIMARY KEY (`id`),\n  CONSTRAINT `ck_media_size` CHECK ((`id` > 0))\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci";
const mediaAfter=mediaBefore.replace('  PRIMARY KEY',"  `watermark_enabled` tinyint(1) NOT NULL DEFAULT '1',\n  PRIMARY KEY").replace(' 0))\n',' 0)),\n  CONSTRAINT `ck_media_watermark_enabled` CHECK ((`watermark_enabled` in (0,1)))\n');
const structure=count=>Object.fromEntries([...businessTables,'schema_migrations',...migrationTables(count)].sort().map(name=>[name,name==='media_files'?(count===13?mediaAfter:mediaBefore):'CREATE TABLE `'+name+'` (id INT)']));
const writeSQL=sql=>/^(CREATE|INSERT|UPDATE|DELETE|GRANT|REVOKE|DROP|TRUNCATE|ALTER)\b/i.test(sql);
async function fixture(options={}){
 const {count=12,name='mmj_watermark_123456abcdef'}=options,queries=[],schema=structure(count),tables=new Set(Object.keys(schema));
 if(name==='mmj_renovation')tables.add('phase2_probe');if(options.extraTable)tables.add('unexpected_table');
 const ledger=await Promise.all(migrations.slice(0,count).map(async(entry,index)=>[entry.version,entry.filename,hash(await readFile(path.join(root,'db/migrations',entry.filename))),'applied',index>=11?hash(JSON.stringify(structure(index+1))):'a'.repeat(64)]));
 if(options.status)ledger.at(-1)[3]=options.status;if(options.badChecksum)ledger[0][2]='0'.repeat(64);if(options.badFilename)ledger[0][1]='unknown.sql';if(options.badVersion)ledger[0][0]='002';if(options.badHash)ledger.at(-1)[4]='0'.repeat(64);if(options.badPreviousHash&&count===13)ledger[11][4]='0'.repeat(64);
 if(options.badSchema){schema.media_files=options.badSchema;ledger.at(-1)[4]=hash(JSON.stringify(schema));}
 const original=structuredClone(ledger);let alterCount=0;
 const db={query:async sql=>{
  queries.push(sql);
  if(sql==='SELECT DATABASE()')return name;
  if(sql==='SELECT VERSION(),@@lower_case_table_names')return options.server??'8.4.11\t2';
  if(sql.startsWith('SELECT GET_LOCK('))return options.busy?'0':'1';if(sql.startsWith('SELECT RELEASE_LOCK('))return '1';
  if(sql==='SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')return ledger.map(row=>row.join('\t')).join('\n');
  if(sql.startsWith('SHOW CREATE TABLE `')){const table=sql.match(/^SHOW CREATE TABLE `([^`]+)`$/)?.[1];return table+'\t'+schema[table];}
  if(sql==='SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY table_name')return [...tables].sort().join('\n');
  if(sql.startsWith('INSERT INTO schema_migrations(')){ledger.push(['013','013_media_watermark.sql',checksum,'running','']);return '';}
  if(sql.startsWith('ALTER TABLE media_files')){alterCount++;if(options.ddlFailure)throw Error('FIXTURE_DDL_FAILED');schema.media_files=options.afterDDL??mediaAfter;return '';}
  if(sql.startsWith("UPDATE schema_migrations SET status='applied'")){ledger.at(-1)[3]='applied';ledger.at(-1)[4]=sql.match(/schema_hash='([a-f0-9]{64})'/)[1];return '';}
  if(sql.startsWith("UPDATE schema_migrations SET status='failed'")){ledger.at(-1)[3]='failed';return '';}
  throw Error('未预期SQL：'+sql);
 }};
 return {db,queries,schema,ledger,original,get alterCount(){return alterCount;}};
}

test('013精确白名单只容许一条ALTER，拒绝任意额外DDL/DML/授权及改列、默认值、约束',()=>{
 assert.equal(mediaWatermarkMigrationStatements(bytes).length,1);
 for(const bad of [null,bytes.toString(),Buffer.from(bytes+'\nDROP TABLE accounts;'),Buffer.from(bytes+'\nGRANT ALL ON *.* TO x;'),Buffer.from(bytes.toString().replace('DEFAULT 1','DEFAULT 0')),Buffer.from(bytes.toString().replace('media_files','accounts')),Buffer.from(bytes.toString().replace('IN (0,1)','IN (0,1,2)'))])assert.throws(()=>mediaWatermarkMigrationStatements(bad),/MEDIA_WATERMARK_MIGRATION_SQL_REJECTED/);
});
test('013默认只读检查012；已迁移重入保持历史001-012摘要、不重复ALTER',async()=>{
 const pending=await fixture(),result=await migrateMediaWatermark({db:pending.db});assert.equal(result.status,'pending');assert.equal(result.statementCount,1);assert.equal(pending.queries.filter(writeSQL).length,0);assert.deepEqual(pending.ledger,pending.original);
 const done=await fixture({count:13});assert.equal((await migrateMediaWatermark({db:done.db})).skipped,true);assert.equal(done.queries.filter(writeSQL).length,0);assert.deepEqual(done.ledger,done.original);assert.deepEqual(mediaWatermarkPreviousStructure(structure(13)),structure(12));
});
test('013拒绝未知schema、对象、台账和SQL摘要，不在异常情况下写库',async()=>{
 await assert.rejects(migrateMediaWatermark(),/EXPLICIT_DATABASE_REQUIRED/);
 for(const [options,expected]of [[{name:'unrelated'},'TARGET_NOT_ALLOWED'],[{count:11},'MIGRATION_BASELINE_REJECTED'],[{status:'running'},'MIGRATION_BASELINE_REJECTED'],[{status:'failed'},'MIGRATION_BASELINE_REJECTED'],[{badChecksum:true},'MIGRATION_BASELINE_REJECTED'],[{badFilename:true},'MIGRATION_BASELINE_REJECTED'],[{badVersion:true},'MIGRATION_BASELINE_REJECTED'],[{badHash:true},'SCHEMA_DRIFT'],[{extraTable:true},'EXISTING_OBJECT_CONFLICT'],[{busy:true},'MIGRATION_LOCK_BUSY'],[{server:'8.0.40\t2'},'MYSQL_VERSION_OR_CASE_MISMATCH'],[{count:13,badPreviousHash:true},'PREVIOUS_SCHEMA_DRIFT'],[{count:13,badSchema:mediaAfter.replace('DEFAULT \'1\'','DEFAULT \'0\'')},'MEDIA_WATERMARK_SCHEMA_REJECTED'],[{count:13,badSchema:mediaAfter.replace('IN (0,1)','IN (0,1,2)').replace('in (0,1)','in (0,1,2)')},'MEDIA_WATERMARK_SCHEMA_REJECTED']]){
  const f=await fixture(options);await assert.rejects(migrateMediaWatermark({db:f.db}),new RegExp(expected));assert.equal(f.queries.filter(writeSQL).length,0);
 }
});
test('013维护确认与生产显式确认/已验备份缺失时均不写库',async()=>{
 const local=await fixture();await assert.rejects(migrateMediaWatermark({db:local.db,apply:true}),/MAINTENANCE_REQUIRED/);assert.equal(local.queries.filter(writeSQL).length,0);
 const prod=await fixture({name:'mmj_renovation'});await assert.rejects(migrateMediaWatermark({db:prod.db,apply:true,maintenanceConfirmed:true}),/PRODUCTION_CONFIRMATION_REQUIRED/);await assert.rejects(migrateMediaWatermark({db:prod.db,apply:true,maintenanceConfirmed:true,confirmProduction:true}),/VERIFIED_BACKUP_REQUIRED/);assert.equal(prod.queries.filter(writeSQL).length,0);
});
test('013隔离应用仅追加一条台账与列/约束；DDL失败留痕拒绝静默重跑',async()=>{
 const f=await fixture(),result=await migrateMediaWatermark({db:f.db,apply:true,maintenanceConfirmed:true});assert.equal(result.status,'applied');assert.equal(result.grantsApplied,false);assert.equal(f.alterCount,1);assert.deepEqual(f.ledger.slice(0,12),f.original);assert.equal(f.ledger[12][4],hash(JSON.stringify(structure(13))));assert.ok(!f.queries.some(sql=>/^(GRANT|REVOKE|DROP|DELETE|TRUNCATE)\b/.test(sql)));assert.equal((await migrateMediaWatermark({db:f.db})).skipped,true);assert.equal(f.alterCount,1);
 const failed=await fixture({ddlFailure:true});await assert.rejects(migrateMediaWatermark({db:failed.db,apply:true,maintenanceConfirmed:true}),/FIXTURE_DDL_FAILED/);assert.equal(failed.ledger[12][3],'failed');assert.deepEqual(failed.ledger.slice(0,12),failed.original);await assert.rejects(migrateMediaWatermark({db:failed.db,apply:true,maintenanceConfirmed:true}),/MIGRATION_BASELINE_REJECTED/);assert.equal(failed.alterCount,1);
 const drift=await fixture({afterDDL:mediaAfter.replace('bigint unsigned','int unsigned')});await assert.rejects(migrateMediaWatermark({db:drift.db,apply:true,maintenanceConfirmed:true}),/PREVIOUS_SCHEMA_DRIFT/);assert.equal(drift.ledger[12][3],'failed');assert.equal(drift.schema.media_files.includes('watermark_enabled'),true);
});
test('新鲜备份必须六小时内、非未来且在本次API停写之后',()=>{
 const now=Date.parse('2026-12-08T10:00:00.000Z'),stopped='2026-12-08T08:00:00.1234567Z';
 assert.doesNotThrow(()=>verifyMediaWatermarkBackupFreshness({时间:'2026-12-08T09:00:00.0000000Z'},stopped,{now}));
 for(const time of ['2026-12-08T07:59:59.000Z','2026-12-08T10:00:01.000Z','2026-12-08T03:00:00.000Z','2026-12-08','invalid',null])assert.throws(()=>verifyMediaWatermarkBackupFreshness({时间:time},stopped,{now}),/FRESH_STOPPED_BACKUP_REQUIRED/);
 assert.throws(()=>verifyMediaWatermarkBackupFreshness({时间:'2026-12-08T09:00:00Z'},null,{now}),/FRESH_STOPPED_BACKUP_REQUIRED/);
});
function runtimeFixture(options={}){
 const queries=[];return {queries,db:{query:async sql=>{
  queries.push(sql);
  if(sql.includes('FROM schema_migrations'))return options.ledger??[{status:'applied',filename:'013_media_watermark.sql',checksum}];
  if(sql.includes('FROM information_schema.COLUMNS'))return options.columns??[{COLUMN_TYPE:'tinyint(1)',IS_NULLABLE:'NO',COLUMN_DEFAULT:'1',EXTRA:''}];
  if(sql.includes('FROM information_schema.TABLE_CONSTRAINTS'))return options.constraints??[{CHECK_CLAUSE:'(`watermark_enabled` in (0,1))',ENFORCED:'YES'}];
  throw Error('未预期SQL：'+sql);
 }}};
}
test('启动门禁只读校验013状态/文件摘要与实际列和启用约束，无自动DDL或授权',async()=>{
 const valid=runtimeFixture();assert.equal((await verifyMediaWatermarkSchema(valid.db)).version,'013');assert.equal(valid.queries.filter(writeSQL).length,0);
 for(const options of [{ledger:[]},{ledger:[{status:'running',filename:'013_media_watermark.sql',checksum}]},{ledger:[{status:'applied',filename:'unknown.sql',checksum}]},{ledger:[{status:'applied',filename:'013_media_watermark.sql',checksum:'0'.repeat(64)}]},{columns:[]},{columns:[{COLUMN_TYPE:'tinyint(1)',IS_NULLABLE:'YES',COLUMN_DEFAULT:'1',EXTRA:''}]},{columns:[{COLUMN_TYPE:'tinyint(1)',IS_NULLABLE:'NO',COLUMN_DEFAULT:'0',EXTRA:''}]},{constraints:[]},{constraints:[{CHECK_CLAUSE:'(`watermark_enabled` in (0,1,2))',ENFORCED:'YES'}]},{constraints:[{CHECK_CLAUSE:'(`watermark_enabled` in (0,1))',ENFORCED:'NO'}]}]){
  const f=runtimeFixture(options);await assert.rejects(verifyMediaWatermarkSchema(f.db),{code:'MEDIA_WATERMARK_SCHEMA_REQUIRED'});assert.equal(f.queries.filter(writeSQL).length,0);
 }
});
