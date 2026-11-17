import {allocateAccountCode,validAccountCode,defaultCodeRange,codeCollision} from './account-codes.js';
import { Router } from 'express';
import { createHash } from 'node:crypto';
import { hashPassword, validPassword } from './passwords.js';
import { M, failure, invalid, conflict, own, keys, id, text, like, mapped, createContentTools } from './content-common.js';

const roles=['customer','employee','admin','super_admin'],statuses=['active','disabled'];
// 查询与响应只取管理必需字段，不读取微信身份或密码摘要。
const columns='id,account_code,role,status,login_name,display_name,must_change_password,created_at,updated_at';
const forbidden=()=>failure(403,'FORBIDDEN','无权执行此账号操作');
const absent=()=>failure(404,'NOT_FOUND','账号不存在或不可访问');
function dto(row){return {id:String(row.id),accountCode:row.account_code,role:row.role,status:row.status,displayName:row.display_name,loginName:row.login_name,mustChangePassword:Boolean(row.must_change_password),createdAt:new Date(row.created_at).toISOString()};}
// 既定账号表没有version列。可选If-Match比较非敏感管理快照，兼容原A18。
const etag=row=>'"account-'+createHash('sha256').update(JSON.stringify([dto(row),new Date(row.updated_at).toISOString()])).digest('hex')+'"';
const visible=(actor,row)=>actor.role==='super_admin'||['customer','employee'].includes(row.role);
function enumValue(value,allowed){if(!allowed.includes(value))throw invalid();return value;}
function display(value){return text(value,80,true)??'';}

export function createAccounts(config,database,auth){
 const router=Router(),{ok,pagination,audit}=createContentTools(config,database,auth);
 const guard=(write=false)=>auth.requireIdentity({channel:'web',roles:M,write});
 // 所有账号管理写入遵循同一顺序：超管集合 -> 升序账号 -> 操作者会话。
 // 锁住现有超管集合使“最后一个有效超管”判断与修改不可分离，无需新表或服务。
 async function locks(tx,req,target){
  const supers=await tx.query("SELECT id,role,status FROM accounts WHERE role='super_admin' ORDER BY id FOR UPDATE");
  const ordered=[...new Set([String(req.identity.account.id),...(target?[target]:[])])].sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);
  for(const accountId of ordered)await tx.query('SELECT id FROM accounts WHERE id=? FOR UPDATE',[accountId]);
  const actor=await auth.recheckWrite(tx,req,M);return {actor,supers};
 }
 async function write(req,action,target,work){
  try{
   for(let attempt=0;;attempt++){
    try{return await database.transaction(async tx=>{const context=await locks(tx,req,target);return work(tx,context);});}
    catch(e){if(attempt===0&&['ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT'].includes(e.code))continue;throw e;}
   }
  }catch(raw){
   const e=mapped(raw);
   if([403,409,412,422].includes(e.status))await database.transaction(async tx=>{const {actor}=await locks(tx,req,target);await audit(tx,req,actor,action,'accounts',target,{reason:e.code},'failure');});
   throw e;
  }
 }
 router.get('/admin/accounts',guard(),async(req,res)=>{
  keys(req.query,['role','status','q','accountCode','sort','page','pageSize']);
  const paging=pagination(req.query),params=[],where=[];
  if(own(req.query,'accountCode')){if(!validAccountCode(req.query.accountCode))throw invalid();where.push('account_code=?');params.push(req.query.accountCode);}
  if(own(req.query,'sort')&&!['id_desc','code_asc'].includes(req.query.sort))throw invalid();
  const order=req.query.sort==='code_asc'?'account_code ASC,id ASC':'id DESC';
  if(own(req.query,'role')){where.push('role=?');params.push(enumValue(req.query.role,roles));}
  if(own(req.query,'status')){where.push('status=?');params.push(enumValue(req.query.status,statuses));}
  // login_name为ascii；显式转为utf8mb4，避免中文关键词被迫转换为ascii而报错。
  if(own(req.query,'q')){const q=like(text(req.query.q,100));where.push("(display_name LIKE ? ESCAPE '!' OR CONVERT(login_name USING utf8mb4) LIKE ? ESCAPE '!')");params.push(q,q);}
  const result=await database.transaction(async tx=>{
   const actor=await auth.recheckWeb(tx,req,M);
   if(actor.role==='admin'){
    if(req.query.role&&!['customer','employee'].includes(req.query.role))throw forbidden();
    where.push("role IN ('customer','employee')");
   }
   const condition=where.length?' WHERE '+where.join(' AND '):'';
   const [count]=await tx.query('SELECT COUNT(*) AS total FROM accounts'+condition,params);
   const rows=await tx.query('SELECT '+columns+' FROM accounts'+condition+' ORDER BY '+order+' LIMIT ? OFFSET ?',[...params,paging.pageSize,(paging.page-1)*paging.pageSize]);
   return {items:rows.map(dto),...paging,total:Number(count.total)};
  });ok(res,result);
 });
 router.get('/admin/accounts/:id',guard(),async(req,res)=>{
  const accountId=id(req.params.id);keys(req.query,[]);
  const row=await database.transaction(async tx=>{const actor=await auth.recheckWeb(tx,req,M);const [r]=await tx.query('SELECT '+columns+' FROM accounts WHERE id=?',[accountId]);if(!r||!visible(actor,r))throw absent();return r;});
  res.set('ETag',etag(row));ok(res,dto(row));
 });
 router.post('/admin/accounts',guard(true),async(req,res)=>{
  keys(req.query,[]);keys(req.body,['loginName','displayName','password','role']);
  if(req.body.role==='super_admin')throw forbidden();
  if(typeof req.body.loginName!=='string'||! /^[A-Za-z0-9_.-]{3,64}$/.test(req.body.loginName)||!validPassword(req.body.password))throw invalid();
  const role=enumValue(req.body.role,['employee','admin']),name=req.body.loginName.toLowerCase(),displayName=own(req.body,'displayName')?display(req.body.displayName):'';
  if(req.identity.account.role==='admin'&&role!=='employee')throw forbidden();
  const passwordHash=await hashPassword(req.body.password);
  const row=await write(req,'accounts.create',null,async(tx,{actor})=>{
   if(actor.role==='admin'&&role!=='employee')throw forbidden();
   const result=await allocateAccountCode(tx,role,code=>tx.query('INSERT INTO accounts(role,login_name,password_hash,display_name,must_change_password,account_code) VALUES (?,?,?,?,1,?)',[role,name,passwordHash,displayName,code]));
   const [created]=await tx.query('SELECT '+columns+' FROM accounts WHERE id=?',[String(result.insertId)]);
   await audit(tx,req,actor,'accounts.create','accounts',String(created.id),{role,initialPasswordRequiresChange:true});return created;
  });res.set('ETag',etag(row));ok(res,dto(row),201);
 });
 router.patch('/admin/accounts/:id/code',auth.requireIdentity({channel:'web',roles:['super_admin'],write:true}),async(req,res)=>{
  const accountId=id(req.params.id);keys(req.query,[]);keys(req.body,['accountCode','confirmCrossRange']);if(!validAccountCode(req.body.accountCode)||own(req.body,'confirmCrossRange')&&typeof req.body.confirmCrossRange!=='boolean')throw invalid();
  if(!req.get('if-match'))throw failure(428,'VERSION_REQUIRED','请先读取最新账号编号');
  const row=await write(req,'accounts.code.update',accountId,async(tx,{actor})=>{
   if(actor.role!=='super_admin')throw forbidden();const[current]=await tx.query('SELECT '+columns+' FROM accounts WHERE id=? FOR UPDATE',[accountId]);if(!current)throw absent();
   if(req.get('if-match')!==etag(current))throw failure(412,'VERSION_CONFLICT','账号状态已变化，请重新读取');
   const next=req.body.accountCode;if(next===current.account_code)return current;
   if(!defaultCodeRange(current.role,next)&&req.body.confirmCrossRange!==true)throw failure(422,'CROSS_RANGE_CONFIRM_REQUIRED','该编号不在账号默认区间，请确认跨区间调整');
   try{await tx.query('UPDATE accounts SET account_code=? WHERE id=?',[next,accountId]);}catch(e){if(codeCollision(e))throw failure(409,'ACCOUNT_CODE_CONFLICT','该六位编号已被其他账号占用');throw e;}
   await audit(tx,req,actor,'accounts.code.update','accounts',accountId,{accountId,oldCode:current.account_code,newCode:next});
   const[updated]=await tx.query('SELECT '+columns+' FROM accounts WHERE id=?',[accountId]);return updated;
  });res.set('ETag',etag(row));ok(res,dto(row));
 });
 router.patch('/admin/accounts/:id',guard(true),async(req,res)=>{
  const accountId=id(req.params.id);keys(req.query,[]);keys(req.body,['displayName','status','role','newPassword']);if(!Object.keys(req.body).length)throw invalid();
  if(req.body.role==='super_admin')throw forbidden();
  const patch={};
  if(own(req.body,'displayName'))patch.display_name=display(req.body.displayName);
  if(own(req.body,'status'))patch.status=enumValue(req.body.status,statuses);
  // 超管只能离线初始化，普通API不接受任何提升为super_admin的请求。
  if(own(req.body,'role'))patch.role=enumValue(req.body.role,['employee','admin']);
  if(own(req.body,'newPassword')&&!validPassword(req.body.newPassword))throw invalid();
  const passwordHash=own(req.body,'newPassword')?await hashPassword(req.body.newPassword):null;
  const row=await write(req,'accounts.update',accountId,async(tx,{actor,supers})=>{
   const [current]=await tx.query('SELECT '+columns+' FROM accounts WHERE id=? FOR UPDATE',[accountId]);if(!current)throw absent();
   if(!visible(actor,current))throw forbidden();
   if(current.role==='customer'&&(own(req.body,'displayName')||own(patch,'role')||passwordHash))throw forbidden();
   if(actor.role==='admin'&&own(patch,'role'))throw forbidden();
   const self=String(actor.id)===accountId;
   if(self&&(passwordHash||(own(patch,'role')&&patch.role!==current.role)))throw forbidden();
   const nextRole=patch.role??current.role,nextStatus=patch.status??current.status;
   if(current.role==='super_admin'&&current.status==='active'&&(nextRole!=='super_admin'||nextStatus!=='active')&&supers.filter(a=>a.status==='active').length<=1)throw conflict('必须保留至少一个启用的超级管理员');
   if(self&&nextStatus==='disabled')throw forbidden();
   if(req.get('if-match')&&req.get('if-match')!==etag(current))throw failure(412,'VERSION_CONFLICT','账号状态已变化，请重新读取');
   const changes=Object.entries(patch).filter(([key,value])=>current[key]!==value);
   if(!changes.length&&!passwordHash)return current;
   const setters=changes.map(([key])=>key+'=?'),values=changes.map(([,value])=>value);
   if(passwordHash){setters.push('password_hash=?','must_change_password=1','failed_login_count=0','locked_until=NULL');values.push(passwordHash);}
   await tx.query('UPDATE accounts SET '+setters.join(',')+' WHERE id=?',[...values,accountId]);
   const revoke=Boolean(passwordHash)||changes.some(([key])=>key==='role'||(key==='status'&&nextStatus==='disabled'));
   if(revoke)await tx.query('DELETE FROM auth_sessions WHERE account_id=?',[accountId]);
   const details={fields:[...changes.map(([key])=>({display_name:'displayName',status:'status',role:'role'}[key])),...(passwordHash?['passwordReset']:[])],sessionsRevoked:revoke};
   if(own(patch,'role'))details.role={from:current.role,to:nextRole};if(own(patch,'status'))details.status={from:current.status,to:nextStatus};
   await audit(tx,req,actor,'accounts.update','accounts',accountId,details);
   const [updated]=await tx.query('SELECT '+columns+' FROM accounts WHERE id=?',[accountId]);return updated;
  });res.set('ETag',etag(row));ok(res,dto(row));
 });
 return router;
}
