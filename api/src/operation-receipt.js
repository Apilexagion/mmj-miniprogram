// 使用既有只追加审计表保存回执；调用方必须先锁定并复核操作者。
import {createHash} from 'node:crypto';
import {AuthError} from './auth.js';
const hash=value=>createHash('sha256').update(value).digest('hex');
export async function withOperationReceipt(tx,req,actor,action,type,work){
 const key=req.get('idempotency-key');
 if(!key)return work(); // 兼容既有受控导入及旧客户端；新版后台始终发送操作编号。
 if(!/^[a-f0-9-]{36}$/.test(key))throw new AuthError(400,'INVALID_OPERATION_KEY','操作编号无效');
 const fingerprint=req.operationDigest??hash(JSON.stringify(req.body??{}));
 // 调用方先以锁定读复核操作者，同账号的回执查询与写入已串行；此处是事务首个一致性读。
 // 审计表仅允许SELECT/INSERT，不能用FOR UPDATE要求额外修改权限。
 const [receipt]=await tx.query("SELECT details FROM audit_logs WHERE actor_account_id=? AND action='operation.receipt' AND target_type=? AND JSON_UNQUOTE(JSON_EXTRACT(details,'$.key'))=? ORDER BY id DESC LIMIT 1",[actor.id,type,key]);
 if(receipt){const value=typeof receipt.details==='string'?JSON.parse(receipt.details):receipt.details;if(value.action!==action||value.fingerprint!==fingerprint)throw new AuthError(409,'OPERATION_CONFLICT','操作编号已用于其他内容，请重新读取');return value.result;}
 const result=await work();
 await tx.query("INSERT INTO audit_logs(actor_account_id,action,target_type,target_id,result,request_id,ip,details) VALUES (?,'operation.receipt',?,?,'success',?,INET6_ATON(?),?)",[actor.id,type,result.data?.id??result.id??result.mediaId??null,req.res.locals.requestId,req.ip,JSON.stringify({key,action,fingerprint,result})]);
 return result;
}
