// 仅手工调用。复用数据库容器本地socket管理通道，密码不离开MySQL容器。
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 表结构摘要使用截至对应版本的新增表，保留原台账哈希算法。
export const migrations = Object.freeze([
  { filename: '001_initial_business.sql' },
  { filename: '002_customer_profile.sql' },
  { filename: '003_media_purpose.sql' },
  { filename: '004_material_filter_options.sql', newTable: 'material_filter_options' },
  { filename: '005_home_banner_types.sql' },
  { filename: '006_account_codes.sql' },
  { filename: '007_plan_access.sql', newTable: 'customer_design_access' },
  { filename: '008_home_display.sql' },
  { filename: '009_designer_workflow.sql', newTables: Object.freeze(['design_plan_drafts','design_plan_submissions','design_plan_work_refs']) },
  { filename: '010_watermark.sql', newTables: Object.freeze(['watermark_settings','watermark_grants']) },
  { filename: '011_esa_cache.sql', newTables: Object.freeze(['esa_cache_settings','esa_cache_resources','esa_cache_jobs','esa_cache_batches','esa_cache_items','esa_cache_logs']) },
  { filename: '012_material_parameters.sql', newTables: Object.freeze(['material_parameter_values','material_parameter_settings']) },
  { filename: '013_media_watermark.sql' },
  { filename: '014_design_plan_location.sql' },
  { filename: '015_material_filter3.sql' },
  { filename: '016_plan_media_area.sql' },
  { filename: '017_area_presets.sql' },
  { filename: '018_account_design_access.sql' },
].map(entry => Object.freeze({ ...entry, version: entry.filename.slice(0, 3) })));
export const {version, filename} = migrations[0];
export const migrationTables = appliedCount => migrations.slice(0, appliedCount).flatMap(({newTable,newTables}) => newTables ?? (newTable ? [newTable] : []));
export const businessTables = ['accounts','auth_sessions','material_categories','brands','tags','materials','design_plans','renovation_cases','content_tags','plan_materials','favorites','media_files','home_items','media_refs','audit_logs'];
export const hash = value => createHash('sha256').update(value).digest('hex');
const literal = value => "'" + String(value).replaceAll("'", "''") + "'";
const ledgerDDL = `CREATE TABLE schema_migrations (
 version VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
 filename VARCHAR(255) NOT NULL,
 checksum CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 status ENUM('running','applied','failed') NOT NULL,
 started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 applied_at DATETIME(3) NULL,
 schema_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 error_code VARCHAR(64) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`;

function docker(args) {
  const p = spawnSync('docker', args, { encoding:'utf8', windowsHide:true, timeout:20000, maxBuffer:4*1024*1024 });
  if (p.error || p.status !== 0) throw new Error('DOCKER_CHANNEL_FAILED');
  return p.stdout.trim();
}
export function validateTarget(database) {
  if (database !== 'mmj_renovation' && !/^mmj_task31_(test|failure)_[a-f0-9]{12}$/.test(database) && !/^mmj_designer_[a-f0-9]{12}$/.test(database) && !/^mmj_watermark_[a-f0-9]{12}$/.test(database) && !/^mmj_material_[a-f0-9]{12}$/.test(database) && !/^mmj_esa_[a-f0-9]{12}$/.test(database)) throw new Error('TARGET_NOT_ALLOWED');
}

// 一个持久mysql客户端会话：GET_LOCK跨所有DDL保持；批处理遇错退出，不启用--force。
export function openAdmin(database) {
  validateTarget(database);
  if (process.env.COMPUTERNAME !== 'MMJ-2080TI') throw new Error('WRONG_SERVER');
  const info = JSON.parse(docker(['inspect','mmj_renovation-mysql-1','--format','{"Id":{{json .Id}},"State":{"Status":{{json .State.Status}}},"Config":{"Labels":{{json .Config.Labels}}},"Mounts":{{json .Mounts}}}']));
  const data = info.Mounts.filter(m => m.Destination === '/var/lib/mysql');
  if (info.State.Status !== 'running' || info.Config.Labels['com.docker.compose.project'] !== 'mmj_renovation' ||
      info.Config.Labels['com.docker.compose.service'] !== 'mysql' ||
      path.resolve(info.Config.Labels['com.docker.compose.project.working_dir']).toLowerCase() !== root.toLowerCase() ||
      data.length !== 1 || data[0].Type !== 'bind' || path.resolve(data[0].Source).toLowerCase() !== 'e:\\mmj_mp_storage\\mysql_mmj_renovation') throw new Error('CONTAINER_OR_STORAGE_MISMATCH');
  const p = spawn('docker', ['exec','-i',info.Id,'sh','-c',
    'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; exec mysql --protocol=socket --user=root --default-character-set=utf8mb4 --batch --raw --skip-column-names --unbuffered --binary-mode "$1"', 'sh', database], { windowsHide:true, stdio:['pipe','pipe','pipe'] });
  let buffer = '', stderr = '', pending = null, dead = false;
  p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
  const fail = () => {
    dead = true;
    if (pending) { clearTimeout(pending.timer); pending.reject(new Error(stderr.match(/ERROR (\d+)/)?.[0]?.replace(' ','_') ?? 'MYSQL_CHANNEL_FAILED')); pending = null; }
  };
  p.stderr.on('data', s => { stderr = (stderr+s).slice(-8192); });
  p.on('error', fail); p.on('close', fail); p.stdin.on('error', fail);
  p.stdout.on('data', s => {
    buffer += s;
    let pos;
    while ((pos = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0,pos).replace(/\r$/, ''); buffer = buffer.slice(pos+1);
      if (!pending) continue;
      if (line === pending.marker) { const job=pending; pending=null; clearTimeout(job.timer); job.resolve(job.lines.join('\n')); }
      else pending.lines.push(line);
    }
  });
  return {
    id:info.Id,
    query(sql) {
      if (dead || pending) return Promise.reject(new Error('MYSQL_SESSION_NOT_READY'));
      return new Promise((resolve,reject) => {
        const marker='mmj_end_'+randomUUID().replaceAll('-','');
        const timer=setTimeout(() => { fail(); p.kill(); },60000);
        pending={resolve,reject,marker,timer,lines:[]};
        p.stdin.write(sql.trim().replace(/;?$/, ';') + `\nSELECT '${marker}';\n`);
      });
    },
    close() { p.stdin.end(); },
    // 仅关闭本客户端；断开时服务器释放会话锁，不停止容器。
    abort() { p.stdin.destroy(); p.kill(); }
  };
}

export async function tableNames(db) {
  const text=await db.query('SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY table_name');
  return text ? text.split('\n') : [];
}
export async function snapshot(db,extraTables=[]) {
  const result={};
  for (const name of [...businessTables,'schema_migrations',...extraTables].sort()) {
    const text=await db.query(`SHOW CREATE TABLE \`${name}\``);
    result[name]=text.slice(text.indexOf('\t')+1).replace(/ AUTO_INCREMENT=\d+/g,'');
  }
  return result;
}

export function verifyBackup(directory, expected) {
  if (!directory || !/^[a-f0-9]{64}$/i.test(expected ?? '')) throw new Error('VERIFIED_BACKUP_REQUIRED');
  const base=path.resolve('E:/MMJ_MP_STORAGE/backups');
  const dir=path.resolve(directory);
  if (!dir.toLowerCase().startsWith(base.toLowerCase()+path.sep)) throw new Error('BACKUP_PATH_REJECTED');
  const ensure = p => { for(let cursor=p;cursor;cursor=path.dirname(cursor)){if(lstatSync(cursor).isSymbolicLink()) throw new Error('BACKUP_LINK_REJECTED'); if(path.dirname(cursor)===cursor) break;} };
  ensure(dir);
  const manifestBytes=readFileSync(path.join(dir,'备份清单.json'));
  if (hash(manifestBytes) !== expected.toLowerCase()) throw new Error('BACKUP_CHECKSUM_MISMATCH');
  const m=JSON.parse(manifestBytes);
  if(m.状态!=='完成' || m.项目!=='mmj_renovation' || m.数据库!=='mmj_renovation' || m.隔离测试!==false || readdirSync(dir).includes('失败说明.json')) throw new Error('BACKUP_NOT_VALID');
  for(const f of m.文件){
    const p=path.resolve(dir,f.路径);
    if(!p.toLowerCase().startsWith(dir.toLowerCase()+path.sep)) throw new Error('BACKUP_FILE_ESCAPE');
    ensure(p);
    const bytes=readFileSync(p);
    if(bytes.length!==f.字节 || hash(bytes)!==f.SHA256.toLowerCase()) throw new Error('BACKUP_FILE_MISMATCH');
  }
  if(!m.文件.some(f=>f.路径==='数据库.sql') || !m.文件.some(f=>f.路径==='受保护配置/.env')) throw new Error('BACKUP_CONTENT_MISSING');
}

function loadMigration() {
  const directory=path.join(root,'db/migrations');
  const known=migrations.map(entry=>entry.filename);
  const available=readdirSync(directory).filter(n=>n.endsWith('.sql')).sort();
  if(available.length!==known.length || available.some((name,i)=>name!==known[i])) throw new Error('UNKNOWN_MIGRATION_FILES');
  const bytes=readFileSync(path.join(directory,filename));
  const sql=bytes.toString('utf8').replace(/^--[^\n]*$/gm,'');
  const statements=sql.split(';').map(s=>s.trim()).filter(Boolean);
  const names=statements.map(s=>s.match(/^CREATE TABLE ([a-z_]+) \(/)?.[1]);
  if(names.length!==15 || new Set(names).size!==15 || names.some(n=>!businessTables.includes(n)) || /\b(DROP|TRUNCATE|ALTER|INSERT|UPDATE|DELETE|GRANT|REVOKE|USE)\b/i.test(sql.replace(/ON UPDATE CURRENT_TIMESTAMP\(3\)/g,''))) throw new Error('MIGRATION_SQL_NOT_CREATE_ONLY');
  return {checksum:hash(bytes),statements};
}

async function restrictApp(db, database) {
  if(database!=='mmj_renovation') return;
  const user=docker(['exec',db.id,'sh','-c','printf "%s" "$MYSQL_USER"']);
  if(!/^[a-z][a-z0-9_]*$/.test(user) || user==='root') throw new Error('APP_ACCOUNT_INVALID');
  const who=literal(user)+"@'%'";
  // 仅撤销本库旧库级DML，再逐表授予。无API账号DDL、无迁移表权限。
  await db.query(`REVOKE SELECT,INSERT,UPDATE,DELETE ON mmj_renovation.* FROM ${who}`);
  for(const t of [...businessTables,'phase2_probe']) {
    const rights=t==='audit_logs'?'SELECT,INSERT':'SELECT,INSERT,UPDATE,DELETE';
    await db.query(`GRANT ${rights} ON mmj_renovation.\`${t}\` TO ${who}`);
  }
}

export async function migrate({database='mmj_renovation',apply=false,confirm=false,backupDir,backupSha}={}) {
  validateTarget(database);
  const migration=loadMigration();
  const db=openAdmin(database);
  let running=false, locked=false;
  try {
    const server=(await db.query('SELECT VERSION(),@@lower_case_table_names')).split('\t');
    if(!/^8\.4\./.test(server[0]) || server[1]!=='2') throw new Error('MYSQL_VERSION_OR_CASE_MISMATCH');
    await db.query("SET SESSION time_zone='+00:00'; SET SESSION sql_mode='ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'");
    locked=(await db.query(`SELECT GET_LOCK(${literal('mmj_migration:'+database)},0)`))==='1';
    if(!locked) throw new Error('MIGRATION_LOCK_BUSY');
    const names=await tableNames(db);
    if(names.includes('schema_migrations')) {
      const rows=await db.query('SELECT version,filename,checksum,status,COALESCE(schema_hash,\'\') FROM schema_migrations ORDER BY version');
      const entries=rows.split('\n').map(r=>r.split('\t'));
      if(entries.length<1||entries.length>migrations.length||entries.some((e,i)=>e[0]!==migrations[i].version||e[1]!==migrations[i].filename))throw new Error('UNKNOWN_MIGRATION_STATE');
      for(const entry of entries){const checksum=entry[0]==='001'?migration.checksum:hash(readFileSync(path.join(root,'db/migrations',entry[1])));if(entry[2]!==checksum)throw new Error('MIGRATION_CHECKSUM_CHANGED');if(entry[3]!=='applied')throw new Error('MIGRATION_INCOMPLETE_REVIEW_REQUIRED');}
      const fields=entries.at(-1);
      const extras=migrationTables(entries.length);
      const allowed=new Set([...businessTables,'schema_migrations',...extras,...(database==='mmj_renovation'?['phase2_probe']:[])]);
      if(names.length!==allowed.size || names.some(n=>!allowed.has(n))) throw new Error('EXISTING_OBJECT_CONFLICT');
      const structure=await snapshot(db,extras);
      if(hash(JSON.stringify(structure))!==fields[4]) throw new Error('SCHEMA_DRIFT');
      return {database,version:fields[0],status:'applied',skipped:true,checksum:fields[2],schemaHash:fields[4],businessTableCount:15+extras.length};
    }
    const expected=database==='mmj_renovation'?['phase2_probe']:[];
    if(JSON.stringify(names)!==JSON.stringify(expected)) throw new Error('EXISTING_OBJECT_CONFLICT');
    if(!apply) return {database,version,status:'pending',skipped:true};
    if(database==='mmj_renovation') {
      if(!confirm) throw new Error('DEVELOPMENT_CONFIRMATION_REQUIRED');
      if(await db.query('SELECT COUNT(*) FROM phase2_probe')!=='2' || !(await db.query('CHECKSUM TABLE phase2_probe')).endsWith('\t3253803698')) throw new Error('PROBE_BASELINE_CHANGED');
      verifyBackup(backupDir,backupSha);
    }
    await db.query(ledgerDDL);
    await db.query(`INSERT INTO schema_migrations(version,filename,checksum,status) VALUES ('001',${literal(filename)},${literal(migration.checksum)},'running')`);
    running=true;
    for(const sql of migration.statements) await db.query(sql);
    const structure=await snapshot(db);
    const schemaHash=hash(JSON.stringify(structure));
    await restrictApp(db,database);
    await db.query(`UPDATE schema_migrations SET status='applied',applied_at=UTC_TIMESTAMP(3),schema_hash=${literal(schemaHash)} WHERE version='001' AND status='running'`);
    running=false;
    return {database,version,status:'applied',skipped:false,checksum:migration.checksum,schemaHash,businessTableCount:15};
  } catch(error) {
    if(running) {
      // DDL已经隐式提交，不做DROP或回滚假象；失败保留已建对象。
      const code=/^[A-Z0-9_]+$/.test(error.message)?error.message:'MIGRATION_FAILED';
      const recorder=openAdmin(database);
      try { await recorder.query(`UPDATE schema_migrations SET status='failed',error_code=${literal(code)} WHERE version='001' AND status='running'`); }
      catch { /* 断链/强制终止时running同样阻止静默重跑 */ }
      finally { recorder.close(); }
    }
    throw error;
  } finally {
    if(locked) { try { await db.query(`SELECT RELEASE_LOCK(${literal('mmj_migration:'+database)})`); } catch { /* 连接退出释放锁 */ } }
    db.close();
  }
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const args=process.argv.slice(2), options={};
    for(let i=0;i<args.length;i++) {
      const a=args[i];
      if(a==='--apply') options.apply=true;
      else if(a==='--check') options.apply=false;
      else if(a==='--confirm-development') options.confirm=true;
      else if(['--database','--backup-dir','--backup-sha'].includes(a) && args[i+1]) options[{'--database':'database','--backup-dir':'backupDir','--backup-sha':'backupSha'}[a]]=args[++i];
      else throw new Error('UNKNOWN_ARGUMENT');
    }
    console.log(JSON.stringify(await migrate(options)));
  } catch(error) { console.error(JSON.stringify({status:'failed',code:/^[A-Z0-9_]+$/.test(error.message)?error.message:'MIGRATION_FAILED',message:'迁移停止；未自动删除或恢复数据，请检查状态及证据'})); process.exitCode=1; }
}
