import {Router} from 'express';
import {M,keys,id,own,invalid,createContentTools} from './content-common.js';

// MySQL DATETIME(3)：只接受明确时区、合法日历及最多三位小数，拒绝Date自动修正无效日期。
function time(value){
 if(typeof value!=='string')throw invalid();
 const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
 if(!m)throw invalid();
 const [year,month,day,hour,minute,second]=m.slice(1,7).map(Number);
 if(year<1000||month<1||month>12||day<1||day>new Date(Date.UTC(year,month,0)).getUTCDate()||hour>23||minute>59||second>59||Number(m[10]??0)>23||Number(m[11]??0)>59)throw invalid();
 const parsed=new Date(value);
 if(!Number.isFinite(parsed.getTime())||parsed.getUTCFullYear()<1000||parsed.getUTCFullYear()>9999)throw invalid();
 return parsed;
}
function token(value,pattern){if(typeof value!=='string'||!pattern.test(value))throw invalid();return value;}

export function createAuditLogs(config,database,auth){
 const router=Router(),{ok,pagination}=createContentTools(config,database,auth);
 router.get('/admin/audit-logs',auth.requireIdentity({channel:'web',roles:M}),async(req,res)=>{
  keys(req.query,['actorId','action','targetType','targetId','result','startAt','endAt','page','pageSize']);
  const {page,pageSize}=pagination(req.query),offset=(page-1)*pageSize;
  if(!Number.isSafeInteger(offset)||offset<0||offset>1_000_000)throw invalid();
  const params=[],where=[];
  if(own(req.query,'actorId')){where.push('actor_account_id=?');params.push(id(req.query.actorId));}
  if(own(req.query,'targetId')){where.push('target_id=?');params.push(id(req.query.targetId));}
  if(own(req.query,'action')){where.push('action=?');params.push(token(req.query.action,/^[a-z][a-z0-9_.-]{0,63}$/));}
  if(own(req.query,'targetType')){where.push('target_type=?');params.push(token(req.query.targetType,/^[a-z][a-z0-9_]{0,31}$/));}
  if(own(req.query,'result')){if(!['success','failure'].includes(req.query.result))throw invalid();where.push('result=?');params.push(req.query.result);}
  const start=own(req.query,'startAt')?time(req.query.startAt):null,end=own(req.query,'endAt')?time(req.query.endAt):null;
  if(start&&end&&start.getTime()>=end.getTime())throw invalid();
  if(start){where.push('created_at>=?');params.push(start);}
  if(end){where.push('created_at<?');params.push(end);}
  const clause=where.length?' WHERE '+where.join(' AND '):'';
  // 复用无行锁的读取快照，使total与items一致；不调用写入或审计函数。
  const data=await database.transaction(async tx=>{
   const actor=await auth.recheckWeb(tx,req,M);
   const [count]=await tx.query('SELECT COUNT(*) AS total FROM audit_logs'+clause,params);
   const codeFields=actor.role==='super_admin'?",CASE WHEN action='accounts.code.update' AND result='success' THEN JSON_UNQUOTE(JSON_EXTRACT(details,'$.oldCode')) END AS old_code,CASE WHEN action='accounts.code.update' AND result='success' THEN JSON_UNQUOTE(JSON_EXTRACT(details,'$.newCode')) END AS new_code":'';
   // 先分页再关联当前显示名称；保留无账号的系统日志，且只读取名称这一项账号资料。
   const rows=await tx.query('SELECT logs.*,a.display_name AS actor_name FROM (SELECT id,actor_account_id,action,target_type,target_id,result,request_id,created_at'+codeFields+' FROM audit_logs'+clause+' ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?) AS logs LEFT JOIN accounts a ON a.id=logs.actor_account_id ORDER BY logs.created_at DESC,logs.id DESC',[...params,pageSize,offset]);
   return {items:rows.map(row=>({id:String(row.id),actorId:row.actor_account_id===null?null:String(row.actor_account_id),actorName:row.actor_name??null,action:row.action,targetType:row.target_type,targetId:row.target_id===null?null:String(row.target_id),result:row.result,requestId:row.request_id,createdAt:new Date(row.created_at).toISOString(),...(/^\d{6}$/.test(row.old_code||'')&&/^\d{6}$/.test(row.new_code||'')?{codeChange:{oldCode:row.old_code,newCode:row.new_code}}:{})})),page,pageSize,total:Number(count.total)};
  });ok(res,data);
 });
 return router;
}
