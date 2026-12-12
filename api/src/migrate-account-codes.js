// 默认只读。生产显式停写、确认备份；DDL失败保留现场，不自动删列或覆盖已分配编号。
import {readFile} from 'node:fs/promises';import path from 'node:path';
import {root,hash,snapshot,tableNames,verifyBackup} from './migrate.js';
import {allocateAccountCode,validAccountCode} from './account-codes.js';
const files=['001_initial_business.sql','002_customer_profile.sql','003_media_purpose.sql','004_material_filter_options.sql','005_home_banner_types.sql','006_account_codes.sql'];
export async function migrateAccountCodes({db,apply=false,maintenanceConfirmed=false,backupDir,backupSha}={}){
 if(!db?.query)throw Error('EXPLICIT_DATABASE_REQUIRED');const name=await db.query('SELECT DATABASE()');if(!/^(mmj_renovation|mmj_task78_[a-f0-9]{12})$/.test(name))throw Error('TARGET_NOT_ALLOWED');
 if(apply&&!maintenanceConfirmed)throw Error('MAINTENANCE_REQUIRED');if(apply&&name==='mmj_renovation')verifyBackup(backupDir,backupSha);
 let locked=false,running=false,transaction=false;
 try{
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+name+"',0)")==='1';if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  const ledger=(await db.query('SELECT version,filename,checksum,status,schema_hash FROM schema_migrations ORDER BY version')).split('\n').map(r=>r.split('\t'));
  if(![5,6].includes(ledger.length))throw Error('MIGRATION_BASELINE_REJECTED');for(let i=0;i<ledger.length;i++)if(ledger[i][0]!==String(i+1).padStart(3,'0')||ledger[i][1]!==files[i]||ledger[i][3]!=='applied'||hash(await readFile(path.join(root,'db/migrations',files[i])))!==ledger[i][2])throw Error('MIGRATION_BASELINE_REJECTED');
  const structure=await snapshot(db,['material_filter_options']);if(hash(JSON.stringify(structure))!==ledger.at(-1)[4])throw Error('SCHEMA_DRIFT');const expected=[...Object.keys(structure),...(name==='mmj_renovation'?['phase2_probe']:[])].sort();if(JSON.stringify(await tableNames(db))!==JSON.stringify(expected))throw Error('EXISTING_OBJECT_CONFLICT');
  const bytes=await readFile(path.join(root,'db/migrations',files[5])),checksum=hash(bytes);if(ledger.length===6)return {version:'006',status:'applied',skipped:true,checksum};
  const counts=(await db.query('SELECT role,COUNT(*) FROM accounts GROUP BY role ORDER BY role')).split('\n').filter(Boolean).map(r=>r.split('\t'));if(counts.filter(r=>r[0]!=='customer').reduce((n,r)=>n+Number(r[1]),0)>9999||counts.some(r=>r[0]==='customer'&&Number(r[1])>900000))throw Error('ACCOUNT_CODE_CAPACITY_EXCEEDED');
  if(!apply)return {version:'006',status:'pending',checksum,baseVerified:true};
  await db.query("INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('006','"+files[5]+"','"+checksum+"','running')");running=true;
  await db.query(bytes.toString('utf8').replace(/^--[^\n]*$/gm,''));
  await db.query('START TRANSACTION');transaction=true;
  const pending=(await db.query("SELECT id,role FROM accounts WHERE account_code IS NULL ORDER BY FIELD(role,'super_admin','admin','employee','customer'),id FOR UPDATE")).split('\n').filter(Boolean).map(r=>r.split('\t'));
  const tx={query:async q=>{const text=await db.query(q);return text?text.split('\n').map(r=>({account_code:r,n:r})):[];}};
  for(const[id,role]of pending){if(!/^[1-9]\d*$/.test(id))throw Error('ACCOUNT_ID_INVALID');await allocateAccountCode(tx,role,async code=>{if(!validAccountCode(code))throw Error('ACCOUNT_CODE_INVALID');await db.query("UPDATE accounts SET account_code='"+code+"' WHERE id="+id+' AND account_code IS NULL');});}
  if(await db.query('SELECT COUNT(*) FROM accounts WHERE account_code IS NULL')!=='0')throw Error('ACCOUNT_CODE_INCOMPLETE');await db.query('COMMIT');transaction=false;
  await db.query('ALTER TABLE accounts MODIFY COLUMN account_code VARCHAR(6) CHARACTER SET ascii COLLATE ascii_bin NOT NULL');
  const schemaHash=hash(JSON.stringify(await snapshot(db,['material_filter_options'])));await db.query("UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash='"+schemaHash+"' WHERE version='006' AND status='running'");running=false;
  return {version:'006',status:'applied',checksum,schemaHash,backfilled:pending.length};
 }catch(e){if(transaction)await db.query('ROLLBACK').catch(()=>{});if(running)await db.query("UPDATE schema_migrations SET status='failed',error_code='ACCOUNT_CODES_FAILED' WHERE version='006' AND status='running'").catch(()=>{});throw e;}
 finally{if(locked)await db.query("SELECT RELEASE_LOCK('mmj_migration:"+name+"')").catch(()=>{});}
}
