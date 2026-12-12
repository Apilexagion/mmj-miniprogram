import {randomInt} from 'node:crypto';
import {AuthError} from './auth.js';
export const validAccountCode=value=>typeof value==='string'&&/^\d{6}$/.test(value);
export const defaultCodeRange=(role,code)=>validAccountCode(code)&&(role==='customer'?code>='100000'&&code<='999999':code>='000001'&&code<='009999');
export const codeCollision=e=>e?.code==='ER_DUP_ENTRY'&&/uq_accounts_code/.test(e.sqlMessage||e.message||'');
const unavailable=(code,message)=>new AuthError(503,code,message);
// 最终唯一性由数据库保证；write必须是同一事务中的单条INSERT或UPDATE，不能使用广义upsert。
export async function allocateAccountCode(tx,role,write,{random=randomInt,maxAttempts=32}={}){
 if(!['customer','employee','admin','super_admin','designer'].includes(role))throw unavailable('ACCOUNT_CODE_ROLE_INVALID','编号角色无效');
 for(let attempt=0;attempt<maxAttempts;attempt++){
  let code;
  if(role==='customer')code=String(random(100000,1000000));
  else{const rows=await tx.query("SELECT account_code FROM accounts WHERE account_code BETWEEN '000001' AND '009999' ORDER BY account_code FOR UPDATE");const occupied=new Set(rows.map(r=>r.account_code));let n=1;while(n<=9999&&occupied.has(String(n).padStart(6,'0')))n++;if(n>9999)throw unavailable('ACCOUNT_CODE_EXHAUSTED','内部账号编号区间已用尽，请联系超级管理员');code=String(n).padStart(6,'0');}
  if(!defaultCodeRange(role,code))throw unavailable('ACCOUNT_CODE_GENERATOR_INVALID','编号生成失败');
  // 历史补齐维护通道遇SQL错误会中止，先避开已占用候选；并发竞态仍由UNIQUE及下方有限重试兜底。
  if(role==='customer'&&(await tx.query("SELECT account_code FROM accounts WHERE account_code='"+code+"' LIMIT 1")).length)continue;
  try{return await write(code);}catch(e){if(!codeCollision(e))throw e;}
 }
 const[count]=await tx.query("SELECT COUNT(*) AS n FROM accounts WHERE account_code BETWEEN '100000' AND '999999'");
 if(role==='customer'&&Number(count.n)>=900000)throw unavailable('ACCOUNT_CODE_EXHAUSTED','客户编号区间已用尽，请联系超级管理员');
 throw unavailable('ACCOUNT_CODE_BUSY','编号分配暂未成功，请稍后重试');
}
