import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {root,hash,migrations,migrationTables,businessTables} from '../src/migrate.js';
import {designAccessMigrationFile,designAccessStatements,migrateAccountDesignAccess} from '../src/migrate-account-design-access.js';

const file=path.join(root,'db/migrations',designAccessMigrationFile);
const bytes=await readFile(file),checksum=hash(bytes);
const beforeAccounts="CREATE TABLE `accounts` (\n  `id` bigint unsigned NOT NULL AUTO_INCREMENT,\n  `account_code` varchar(6) NOT NULL,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB";
const afterAccounts="CREATE TABLE `accounts` (\n  `id` bigint unsigned NOT NULL AUTO_INCREMENT,\n  `account_code` varchar(6) NOT NULL,\n  `can_view_designs` tinyint(1) NOT NULL DEFAULT '0',\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB";
const structure=(count,applied=false)=>Object.fromEntries([...businessTables,'schema_migrations',...migrationTables(count)].sort().map(name=>[name,name==='accounts'?(applied?afterAccounts:beforeAccounts):'CREATE TABLE `'+name+'` (id INT)']));
const writeSQL=sql=>/^(INSERT|UPDATE|DELETE|GRANT|REVOKE|DROP|TRUNCATE|ALTER)\b/i.test(sql);
async function fixture(options={}){
 const {count=17,name='mmj_design_access_123456abcdef'}=options,queries=[],schema=structure(count,options.applied),tables=new Set(Object.keys(schema));
 if(name==='mmj_renovation')tables.add('phase2_probe');if(options.extraTable)tables.add('unexpected_table');
 const ledger=await Promise.all(migrations.slice(0,count).map(async(e,i)=>[e.version,e.filename,hash(await readFile(path.join(root,'db/migrations',e.filename))),'applied',i===count-1?hash(JSON.stringify(structure(count,options.applied))):'b'.repeat(64)]));
 if(options.status)ledger.at(-1)[3]=options.status;if(options.badChecksum)ledger[0][2]='0'.repeat(64);
 const original=structuredClone(ledger);let alterCount=0;
 const db={query:async sql=>{
  queries.push(sql);
  if(sql==='SELECT DATABASE()')return name;
  if(sql.startsWith('SELECT GET_LOCK('))return options.busy?'0':'1';if(sql.startsWith('SELECT RELEASE_LOCK('))return '1';
  if(sql==='SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')return ledger.map(r=>r.join('\t')).join('\n');
  if(sql.startsWith('SHOW CREATE TABLE `')){const t=sql.match(/^SHOW CREATE TABLE `([^`]+)`$/)?.[1];return t+'\t'+schema[t];}
  if(sql==='SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY table_name')return [...tables].sort().join('\n');
  if(sql.startsWith('INSERT INTO schema_migrations(')){ledger.push(['018',designAccessMigrationFile,checksum,'running','']);return '';}
  if(sql.startsWith('ALTER TABLE')){alterCount++;if(options.ddlFailure)throw Error('FIXTURE_DDL_FAILED');schema.accounts=afterAccounts;return '';}
  if(sql.startsWith('UPDATE accounts a JOIN customer_design_access'))return '';
  if(sql==='SELECT COUNT(*) FROM accounts WHERE can_view_designs=1')return options.backfilled??'3';
  if(sql.startsWith("UPDATE schema_migrations SET status='applied'")){ledger.at(-1)[3]='applied';ledger.at(-1)[4]=sql.match(/schema_hash='([a-f0-9]{64})'/)[1];return '';}
  if(sql.startsWith("UPDATE schema_migrations SET status='failed'")){ledger.at(-1)[3]='failed';return '';}
  throw Error('未预期SQL：'+sql);
 }};
 return {db,queries,ledger,original,get alterCount(){return alterCount;}};
}
test('018白名单只允许精确加列与兼容回填',()=>{
 assert.equal(designAccessStatements(bytes).length,2);
 for(const bad of [null,bytes.toString(),Buffer.from(bytes+'\nDROP TABLE accounts;'),Buffer.from(bytes.toString().replace('TINYINT(1)','VARCHAR(10)'))])assert.throws(()=>designAccessStatements(bad),/DESIGN_ACCESS_SQL_REJECTED/);
});
test('018默认只读检查017基线；已迁移重入不改库',async()=>{
 const pending=await fixture();const r=await migrateAccountDesignAccess({db:pending.db});assert.equal(r.status,'pending');assert.equal(pending.queries.filter(writeSQL).length,0);assert.deepEqual(pending.ledger,pending.original);
 const applied=await fixture({count:18,applied:true});const r2=await migrateAccountDesignAccess({db:applied.db});assert.equal(r2.status,'applied');assert.equal(r2.skipped,true);assert.equal(applied.queries.filter(writeSQL).length,0);
});
test('018在线加列并回填历史授权，登记台账与结构哈希',async()=>{
 const f=await fixture();const r=await migrateAccountDesignAccess({db:f.db,apply:true});
 assert.equal(r.status,'applied');assert.equal(r.skipped,false);assert.equal(r.backfilled,3);assert.equal(f.alterCount,1);
 assert.equal(f.ledger.length,18);assert.equal(f.ledger[17][3],'applied');assert.equal(f.ledger[17][4],r.schemaHash);
 assert.equal(f.queries.some(q=>q.includes('SET a.can_view_designs=1')),true);
});
test('018拒绝结构漂移、未知表、锁忙与DDL失败',async()=>{
 for(const o of [{badChecksum:true},{status:'running'},{extraTable:true},{busy:true}]){
  const f=await fixture(o);await assert.rejects(()=>migrateAccountDesignAccess({db:f.db,apply:true}));
 }
 const f=await fixture({ddlFailure:true});await assert.rejects(()=>migrateAccountDesignAccess({db:f.db,apply:true}),/FIXTURE_DDL_FAILED/);
 assert.equal(f.ledger.at(-1)[3],'failed');
});
