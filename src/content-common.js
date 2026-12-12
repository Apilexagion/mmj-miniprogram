import { AuthError } from './auth.js';
import {withOperationReceipt} from './operation-receipt.js';

const W=['employee','admin','super_admin'],M=['admin','super_admin'];
const failure=(status,code,message)=>new AuthError(status,code,message);
const invalid=()=>failure(400,'INVALID_INPUT','请求参数无效');
const conflict=message=>failure(409,'REFERENCE_CONFLICT',message);
const missing=()=>failure(404,'NOT_FOUND','内容不存在或不可用');
const own=(obj,key)=>Object.hasOwn(obj,key);
function keys(obj,allowed){if(!obj||typeof obj!=='object'||Array.isArray(obj)||Object.keys(obj).some(k=>!allowed.includes(k)))throw invalid();}
function id(value){if(typeof value!=='string'||! /^[1-9]\d{0,19}$/.test(value)||BigInt(value)>18446744073709551615n)throw invalid();return value;}
function text(value,max,nullable=false){
 if(nullable&&value===null)return null;
 if(typeof value!=='string'||[...value].length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))throw invalid();
 value=value.trim();if(!value&&!nullable)throw invalid();return value||null;
}
function integer(value,min=-2147483648,max=2147483647){if(!Number.isInteger(value)||value<min||value>max)throw invalid();return value;}
function positive(value,max=1000000){if(typeof value!=='string'||! /^[1-9]\d*$/.test(value)||Number(value)>max)throw invalid();return Number(value);}
function ids(value){if(!Array.isArray(value)||value.length>100)throw invalid();return [...new Set(value.map(id))].sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);}
const like=value=>'%'+value.replace(/[!%_]/g,c=>'!'+c)+'%';
const stamp=(row,type="materials")=>`"${type}-${row.id}-v${row.version}"`;
function expected(req,materialId,type="materials"){
 const header=req.get('if-match');if(!header)throw failure(428,'PRECONDITION_REQUIRED','需要If-Match版本');
 const match=/^"(materials|plans|cases)-([1-9]\d{0,19})-v([1-9]\d*)"$/.exec(header);
 if(!match||match[1]!==type||match[2]!==materialId||!Number.isSafeInteger(Number(match[3]))||Number(match[3])>4294967295)throw failure(412,'VERSION_CONFLICT','内容版本不匹配');
 return Number(match[3]);
}
function checkVersion(row,version){if(Number(row.version)!==version)throw failure(412,'VERSION_CONFLICT','内容版本已变化，请重新读取');}
function mapped(e){
 if(e instanceof AuthError)return e;
 if(e.code==='ER_DUP_ENTRY')return conflict('名称或关联已存在');
 if(['ER_ROW_IS_REFERENCED_2','ER_NO_REFERENCED_ROW_2'].includes(e.code))return conflict('引用关系冲突');
 if(['ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT'].includes(e.code))return failure(409,'WRITE_CONFLICT','并发操作冲突，请重新读取后重试');
 if(['ER_CHECK_CONSTRAINT_VIOLATED','ER_DATA_TOO_LONG','WARN_DATA_TRUNCATED','ER_BAD_NULL_ERROR','ER_TRUNCATED_WRONG_VALUE_FOR_FIELD'].includes(e.code))return failure(422,'INVALID_VALUE','业务字段值无效');
 return e;
}

export const contentTypes=Object.freeze({materials:Object.freeze({table:'materials',column:'material_id'}),plans:Object.freeze({table:'design_plans',column:'plan_id'}),cases:Object.freeze({table:'renovation_cases',column:'case_id'})});
export function contentType(type){if(!own(contentTypes,type))throw missing();return contentTypes[type];}

export function createContentTools(config,database,auth){
 const pageMax=config.materials?.pageMaxSize??100,batchMax=config.materials?.batchMaxItems??100;
 if(!Number.isInteger(pageMax)||pageMax<1||pageMax>100||!Number.isInteger(batchMax)||batchMax<1||batchMax>100)throw new Error('材料配置超出范围');
 const guard=(roles=W,write=false)=>auth.requireIdentity({channel:'web',roles,write});
 const ok=(res,data,status=200)=>res.status(status).json({data,requestId:res.locals.requestId});
 async function audit(tx,req,actor,action,targetType,targetId,details,result='success'){
  await tx.query('INSERT INTO audit_logs(actor_account_id,action,target_type,target_id,result,request_id,ip,details) VALUES (?,?,?,?,?,?,INET6_ATON(?),?)',
   [actor.id,action,targetType,targetId,result,req.res.locals.requestId,req.ip,JSON.stringify(details)]);
 }
 async function write(req,roles,action,type,target,work){
  try{
   const result=await database.transaction(async tx=>{
    const actor=await auth.recheckWrite(tx,req,roles);
    const cacheScope=target&&type==='design_plans'?{planId:target}:target&&type==='media_files'?{mediaId:target}:null;
    const cacheGate=cacheScope?await auth.esaCache?.beginPublicMutation?.(tx,cacheScope):null;
    const value=target===null&&['materials.create','plans.create','cases.create','media.upload','dictionary.create'].includes(action)?await withOperationReceipt(tx,req,actor,action,type,()=>work(tx,actor)):await work(tx,actor);
    const planId=type==='design_plans'?(target||value.data?.id):null;
    // 后置撤流依赖在提交前收集，读取失败则整笔回滚。
    const rows=planId&&auth.media?await tx.query('SELECT media_id FROM media_refs WHERE plan_id=?',[planId]):[];
    // 仍持公开表示排他门：取消旧流、确认旧URL失效后才允许提交撤权/版本变化。
    const cachePending=await auth.esaCache?.finishPublicMutation?.(tx,cacheGate);
    if(cachePending?.pending)return {cachePending};
    return {value,mediaIds:rows.map(r=>String(r.media_id))};
   },{retries:2});
   if(result.cachePending){auth.esaCache?.notify();throw failure(409,'ESA_PUBLIC_CHANGE_PENDING','旧公开图片正在失效，原内容未改变；请在ESA任务完成后重试保存，任务编号：'+result.cachePending.jobId);}
   // 对象行锁下注册流；写事务提交后撤销该owner的在途流，其他共享owner不受影响。
   const ownerType={materials:'materials',design_plans:'plans',renovation_cases:'cases'}[type];
   if(ownerType&&target)auth.media?.revokeOwner(ownerType,String(target));
   // 方案完整媒体可被其他业务owner复用：权限、预览或引用改变后同时终止这些文件的在途流。
   if(result.mediaIds.length)auth.media?.revokeMedia(result.mediaIds);
   // 已提交业务不等待ESA；持久化版本扫描补偿进程退出或通知失败，不把云故障传回发布。
   try{auth.esaCache?.notify();}catch{/* 独立缓存模块失败不改变业务提交结果 */}
   return result.value;
  }
  catch(raw){
   const e=mapped(raw);
   // 冲突/版本失败在原事务回滚后另记必要审计，不保存输入值或SQL。
   if(e instanceof AuthError&&[409,412,422].includes(e.status)){
    await database.transaction(async tx=>{const actor=await auth.recheckWrite(tx,req,roles);await audit(tx,req,actor,action,type,target,{reason:e.code},'failure');});
   }
   throw e;
  }
 }
 function pagination(query){return {page:own(query,'page')?positive(query.page):1,pageSize:own(query,'pageSize')?positive(query.pageSize,pageMax):Math.min(20,pageMax)};}
 async function changeState(req,type,materialId,version,action){
  const {table}=contentType(type);
  const roles=type==='plans'&&action==='delete'?[...M,'designer']:M;
  return write(req,roles,type+'.'+action,table,materialId,async(tx,actor)=>{
   const [row]=await tx.query("SELECT * FROM "+table+" WHERE id=? FOR UPDATE",[materialId]);if(!row)throw missing();
   if(actor.role==='designer'){
    if(config.designerWorkflowEnabled!==true)throw failure(503,'DESIGNER_WORKFLOW_DISABLED','设计师工作台暂未开放');
    if(row.owner_account_id==null||String(row.owner_account_id)!==String(actor.id))throw missing();
   }
   checkVersion(row,version);
   const next=action==='archive'?'archived':action==='restore'?'normal':'deleted';
   if(type==='materials'&&action==='delete'){
    // B10：已获明确同意的逻辑删除门禁；不删除材料、历史引用或媒体。
    const [current]=await tx.query("SELECT p.id FROM plan_materials r JOIN design_plans p ON p.id=r.plan_id WHERE r.material_id=? AND p.state<>'deleted' LIMIT 1 FOR SHARE",[materialId]);
    const [draft]=await tx.query("SELECT d.id FROM design_plan_work_refs r JOIN design_plan_drafts d ON d.id=r.draft_id WHERE r.material_id=? AND d.state IN ('draft','returned') LIMIT 1 FOR SHARE",[materialId]);
    if(current||draft)throw conflict('材料仍被当前方案或可编辑草稿引用，请先移除当前引用');
   }
   if(row.state==='deleted'&&action!=='delete')throw conflict('已删除内容不允许恢复或归档');
   if(row.state!==next){
    if(Number(row.version)===4294967295)throw conflict('内容版本已达上限');
    await tx.query('UPDATE '+table+' SET state=?,version=version+1,updated_by=? WHERE id=?',[next,actor.id,materialId]);
    await audit(tx,req,actor,type+'.'+action,table,materialId,{from:row.state,to:next});
    row.state=next;row.version=Number(row.version)+1;
   }
   return {id:materialId,state:row.state,version:row.version,etag:stamp(row,type)};
  });
 }
 async function batchState(req,type){
  keys(req.body,['action','items']);if(!['archive','restore'].includes(req.body.action)||!Array.isArray(req.body.items)||!req.body.items.length||req.body.items.length>batchMax)throw invalid();
  const unique=new Map();for(const item of req.body.items){keys(item,['id','version']);const itemId=id(item.id),version=integer(item.version,1,4294967295);if(unique.has(itemId)&&unique.get(itemId)!==version)throw invalid();unique.set(itemId,version);}
  const results=[];
  for(const [itemId,version] of [...unique].sort((a,b)=>BigInt(a[0])<BigInt(b[0])?-1:1)){
   try{const r=await changeState(req,type,itemId,version,req.body.action);results.push({id:itemId,success:true,state:r.state,version:r.version,etag:r.etag});}
   catch(raw){const e=mapped(raw);if(!(e instanceof AuthError)||[401,403].includes(e.status))throw e;results.push({id:itemId,success:false,status:e.status,error:{code:e.code,message:e.message}});}
  }
  return {items:results,summary:{total:results.length,succeeded:results.filter(r=>r.success).length,failed:results.filter(r=>!r.success).length}};
 }
 return {guard,ok,audit,write,pagination,pageMax,batchMax,changeState,batchState};
}
export {W,M,failure,invalid,conflict,missing,own,keys,id,text,integer,positive,ids,like,stamp,expected,checkVersion,mapped};
