import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {root,hash,migrations,migrationTables,businessTables} from '../src/migrate.js';
import {filter3MigrationStatements,filter3MigrationFile,migrateMaterialFilter3} from '../src/migrate-material-filter3.js';

// 纯内存通道；不连接生产、不调用Docker、不执行实际DDL。
const file=path.join(root,'db/migrations',filter3MigrationFile);
const bytes=await readFile(file),checksum=hash(bytes);
const ddl={
 materials:"CREATE TABLE `materials` (\n  `id` bigint unsigned NOT NULL AUTO_INCREMENT,\n  `filter_2_value` varchar(100) DEFAULT NULL,\n  `filter_3_value` varchar(100) DEFAULT NULL,\n  KEY `idx_materials_filter3` (`category_id`,`filter_3_value`,`state`,`sort_order`,`id`),\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB",
 material_categories:"CREATE TABLE `material_categories` (\n  `id` bigint unsigned NOT NULL AUTO_INCREMENT,\n  `filter_2_label` varchar(40) DEFAULT NULL,\n  `filter_3_label` varchar(40) DEFAULT NULL,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB",
 material_filter_options:"CREATE TABLE `material_filter_options` (\n  `id` bigint unsigned NOT NULL AUTO_INCREMENT,\n  `slot` enum('filter1','filter2','filter3') NOT NULL,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB",
};
const beforeMaterials="CREATE TABLE `materials` (\n  `id` bigint unsigned NOT NULL AUTO_INCREMENT,\n  `filter_2_value` varchar(100) DEFAULT NULL,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB";
const beforeCategories="CREATE TABLE `material_categories` (\n  `id` bigint unsigned NOT NULL AUTO_INCREMENT,\n  `filter_2_label` varchar(40) DEFAULT NULL,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB";
const beforeOptions="CREATE TABLE `material_filter_options` (\n  `id` bigint unsigned NOT NULL AUTO_INCREMENT,\n  `slot` enum('filter1','filter2') NOT NULL,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB";
const beforeDDL={...ddl,materials:beforeMaterials,material_categories:beforeCategories,material_filter_options:beforeOptions};
const structure=(count,applied=false)=>Object.fromEntries([...businessTables,'schema_migrations',...migrationTables(count)].sort().map(name=>[name,(applied?ddl:beforeDDL)[name]??'CREATE TABLE `'+name+'` (id INT)']));
const writeSQL=sql=>/^(INSERT|UPDATE|DELETE|GRANT|REVOKE|DROP|TRUNCATE|ALTER)\b/i.test(sql);
async function fixture(options={}){
 const {count=14,name='mmj_material_123456abcdef'}=options,queries=[],schema=structure(count,options.applied),tables=new Set(Object.keys(schema));
 if(name==='mmj_renovation')tables.add('phase2_probe');if(options.extraTable)tables.add('unexpected_table');
 const ledger=await Promise.all(migrations.slice(0,count).map(async(e,i)=>[e.version,e.filename,hash(await readFile(path.join(root,'db/migrations',e.filename))),'applied',i===count-1?hash(JSON.stringify(structure(count,options.applied))):'b'.repeat(64)]));
 if(options.status)ledger.at(-1)[3]=options.status;if(options.badChecksum)ledger[0][2]='0'.repeat(64);if(options.badHash)ledger[0][2]='0'.repeat(64);
 const original=structuredClone(ledger);let alterCount=0;
 const db={query:async sql=>{
  queries.push(sql);
  if(sql==='SELECT DATABASE()')return name;
  if(sql==='SELECT VERSION(),@@lower_case_table_names')return options.server??'8.4.11\t2';
  if(sql.startsWith('SELECT GET_LOCK('))return options.busy?'0':'1';if(sql.startsWith('SELECT RELEASE_LOCK('))return '1';
  if(sql==='SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')return ledger.map(r=>r.join('\t')).join('\n');
  if(sql.startsWith('SHOW CREATE TABLE `')){const t=sql.match(/^SHOW CREATE TABLE `([^`]+)`$/)?.[1];return t+'\t'+schema[t];}
  if(sql==='SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY table_name')return [...tables].sort().join('\n');
  if(sql==="SELECT COUNT(*) FROM material_filter_options WHERE slot='filter3'")return options.existingSlot??'0';
  if(sql.startsWith('INSERT INTO schema_migrations(')){ledger.push(['015',filter3MigrationFile,checksum,'running','']);return '';}
  if(sql.startsWith('ALTER TABLE')){alterCount++;if(options.ddlFailure)throw Error('FIXTURE_DDL_FAILED');for(const [t,v]of Object.entries(ddl))if(sql.includes('TABLE '+t))schema[t]=options.afterDDL??v;return '';}
  if(sql.startsWith("UPDATE schema_migrations SET status='applied'")){ledger.at(-1)[3]='applied';ledger.at(-1)[4]=sql.match(/schema_hash='([a-f0-9]{64})'/)[1];return '';}
  if(sql.startsWith("UPDATE schema_migrations SET status='failed'")){ledger.at(-1)[3]='failed';return '';}
  throw Error('未预期SQL：'+sql);
 }};
 return {db,queries,schema,ledger,original,get alterCount(){return alterCount;}};
}
test('015白名单只容许三条精确ALTER，拒绝额外DDL/DML',()=>{
 assert.equal(filter3MigrationStatements(bytes).length,3);
 for(const bad of [null,bytes.toString(),Buffer.from(bytes+'\nDROP TABLE accounts;'),Buffer.from(bytes.toString().replace('VARCHAR(100)','VARCHAR(50)')),Buffer.from(bytes.toString().replace("ENUM('filter1','filter2','filter3')","ENUM('filter1','filter2','filter4')"))])assert.throws(()=>filter3MigrationStatements(bad),/FILTER3_MIGRATION_SQL_REJECTED/);
});
test('015默认只读检查014基线；已迁移重入不改库',async()=>{
 const pending=await fixture();const r=await migrateMaterialFilter3({db:pending.db});assert.equal(r.status,'pending');assert.equal(pending.queries.filter(writeSQL).length,0);assert.deepEqual(pending.ledger,pending.original);
 assert.equal(beforeDDL.materials.includes('filter_3_value'),false);assert.equal(beforeDDL.material_filter_options.includes('filter3'),false);
});
test('015拒绝未知schema、对象、台账和SQL摘要',async()=>{
 await assert.rejects(migrateMaterialFilter3(),/EXPLICIT_DATABASE_REQUIRED/);
 for(const [options,expected]of [[{name:'unrelated'},'TARGET_NOT_ALLOWED'],[{count:13},'MIGRATION_BASELINE_REJECTED'],[{status:'running'},'MIGRATION_BASELINE_REJECTED'],[{badChecksum:true},'MIGRATION_BASELINE_REJECTED'],[{extraTable:true},'EXISTING_OBJECT_CONFLICT'],[{busy:true},'MIGRATION_LOCK_BUSY'],[{server:'8.0.40\t2'},'MYSQL_VERSION_OR_CASE_MISMATCH'],[{existingSlot:'1'},'FILTER3_SCHEMA_REJECTED']]){
  const f=await fixture(options);await assert.rejects(migrateMaterialFilter3({db:f.db}),new RegExp(expected));assert.equal(f.queries.filter(writeSQL).length,0);
 }
});
test('015维护确认与非生产目标应用仅追加台账与三列',async()=>{
 const f=await fixture(),r=await migrateMaterialFilter3({db:f.db,apply:true,maintenanceConfirmed:true});assert.equal(r.status,'applied');assert.equal(r.statementCount,3);assert.equal(f.alterCount,3);assert.equal(f.ledger.length,15);assert.equal(f.ledger[14][4],hash(JSON.stringify(structure(15,true))));assert.ok(!f.queries.some(sql=>/^(GRANT|REVOKE|DROP|DELETE|TRUNCATE)\b/.test(sql)));
 const done=await fixture({count:15,applied:true});assert.equal((await migrateMaterialFilter3({db:done.db})).skipped,true);
});
test('015生产无显式确认或可信备份缺失时不写库',async()=>{
 const prod=await fixture({name:'mmj_renovation'});await assert.rejects(migrateMaterialFilter3({db:prod.db,apply:true,maintenanceConfirmed:true}),/PRODUCTION_CONFIRMATION_REQUIRED/);await assert.rejects(migrateMaterialFilter3({db:prod.db,apply:true,maintenanceConfirmed:true,confirmProduction:true}),/VERIFIED_BACKUP_REQUIRED/);assert.equal(prod.queries.filter(writeSQL).length,0);
});
