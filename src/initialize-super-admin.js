import {allocateAccountCode} from './account-codes.js';
// 仅MMJ-2080TI受控离线初始化。密码只从标准输入读取，不使用命令参数、配置文件或日志。
import path from 'node:path';import {fileURLToPath} from 'node:url';import {randomUUID} from 'node:crypto';
import {openAdmin,migrate,verifyBackup} from './migrate.js';
import {hashPassword,validPassword} from './passwords.js';
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
export async function inspectSuperAdmin(db){
 const text=await db.query("SELECT id,status,must_change_password FROM accounts WHERE role='super_admin' ORDER BY id");
 const rows=text?text.split('\n').map(s=>s.split('\t')):[];
 if(rows.length>1)throw Error('MULTIPLE_SUPER_ADMINS_STOP');
 if(rows.length)return {status:'already_exists',id:rows[0][0],active:rows[0][1]==='active',mustChangePassword:rows[0][2]==='1',passwordUnchanged:true};
 if(await db.query("SELECT COUNT(*) FROM accounts WHERE login_name='admin'")!=='0')throw Error('ADMIN_NAME_CONFLICT_STOP');
 return {status:'not_initialized'};
}
export async function initializeSuperAdmin(db,password){
 let locked=false,transaction=false;
 try{
  locked=await db.query("SELECT GET_LOCK('mmj_unique_super_admin_initialize',0)")==='1';if(!locked)throw Error('INITIALIZE_BUSY');
  await db.query('START TRANSACTION');transaction=true;
  // 锁住已有超管与同名记录；接口从不允许创建/提升super_admin，离线入口再以专属锁串行。
  await db.query("SELECT id FROM accounts WHERE role='super_admin' OR login_name='admin' ORDER BY id FOR UPDATE");
  const previous=await inspectSuperAdmin(db);if(previous.status==='already_exists'){await db.query('ROLLBACK');transaction=false;return previous;}
  if(!validPassword(password))throw Error('INVALID_INITIAL_PASSWORD');
  const encoded=await hashPassword(password);
  const codeTx={query:async q=>{const rows=await db.query(q);return rows?rows.split('\n').map(account_code=>({account_code})):[];}};
  await allocateAccountCode(codeTx,'super_admin',code=>db.query("INSERT INTO accounts(role,status,login_name,password_hash,display_name,must_change_password,account_code) VALUES ('super_admin','active','admin',"+quote(encoded)+",'美美佳超级管理员',1,"+quote(code)+")"));
  const id=await db.query('SELECT CAST(LAST_INSERT_ID() AS CHAR)');if(!/^[1-9][0-9]{0,19}$/.test(id))throw Error('INITIALIZE_ID_INVALID');
  const requestId=randomUUID();
  await db.query("INSERT INTO audit_logs(actor_account_id,action,target_type,target_id,result,request_id,details) VALUES ("+id+",'accounts.super_admin.initialize','accounts',"+id+",'success',"+quote(requestId)+",'{\"firstLoginRequiresChange\":true,\"offlineInitialize\":true}')");
  if(await db.query("SELECT COUNT(*) FROM accounts WHERE role='super_admin'")!=='1')throw Error('SUPER_ADMIN_COUNT_CHANGED');
  await db.query('COMMIT');transaction=false;return {status:'created',id,loginName:'admin',role:'super_admin',mustChangePassword:true,hashAlgorithm:'scrypt',passwordStoredInPlaintext:false};
 }finally{if(transaction){try{await db.query('ROLLBACK');}catch{}}if(locked){try{await db.query("SELECT RELEASE_LOCK('mmj_unique_super_admin_initialize')");}catch{}}}
}
export async function inputPassword(){
 let data='',length=0;
 if(process.stdin.isTTY){
  // 已获授权的本机标准输入通道：关闭终端回显，凭据不进入命令参数或文件。
  data=await new Promise((resolve,reject)=>{
   const end=(e)=>{process.stdin.off('data',receive);process.stdin.setRawMode(false);process.stdin.pause();e?reject(e):resolve(data);};
   const receive=b=>{const s=b.toString('utf8');if(s.includes('\u0003'))return end(Error('INPUT_CANCELLED'));length+=b.length;if(length>2048)return end(Error('INPUT_TOO_LARGE'));data+=s;if(/[\r\n]/.test(data)){data=data.split(/[\r\n]/,1)[0];end();}};
   process.stdin.setRawMode(true);process.stdin.resume();process.stdin.on('data',receive);console.log(JSON.stringify({status:'secure_input_ready',echo:false}));
  });
 }else for await(const b of process.stdin){length+=b.length;if(length>2048)throw Error('INPUT_TOO_LARGE');data+=b.toString('utf8');}
 let parsed;try{parsed=JSON.parse(data);}catch{throw Error('INVALID_SECURE_INPUT');}finally{data='';}if(!parsed||Object.keys(parsed).join()!=='password'||typeof parsed.password!=='string')throw Error('INVALID_SECURE_INPUT');return parsed.password;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 let db;try{const args=process.argv.slice(2),opts={};for(let i=0;i<args.length;i++){if(args[i]==='--apply')opts.apply=true;else if(args[i]==='--check'){}else if(['--backup-dir','--backup-sha'].includes(args[i])&&args[i+1])opts[args[i]==='--backup-dir'?'backupDir':'backupSha']=args[++i];else throw Error('UNKNOWN_ARGUMENT');}
  await migrate();db=openAdmin('mmj_renovation');const state=await inspectSuperAdmin(db);
  if(!opts.apply||state.status==='already_exists')console.log(JSON.stringify(state));
  else{verifyBackup(opts.backupDir,opts.backupSha);let password=await inputPassword();try{console.log(JSON.stringify(await initializeSuperAdmin(db,password)));}finally{password='';}}
 }catch(e){console.error(JSON.stringify({status:'failed',code:/^[A-Z0-9_]+$/.test(e.message)?e.message:'INITIALIZE_FAILED',secretsLogged:false}));process.exitCode=1;}
 finally{if(db)db.close();}
}
