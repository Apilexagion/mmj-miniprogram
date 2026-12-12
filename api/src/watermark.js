import {Router} from 'express';
import multer from 'multer';
import {createHash} from 'node:crypto';
import {createContentTools,failure,keys,id,own,text,like,mapped} from './content-common.js';
import {builtinWatermark,defaultWatermarkRule,normalizeWatermarkRule,validateWatermarkTemplate,renderWatermarked,renderWatermarkLayout,watermarkSample,watermarkLimits} from './watermark-renderer.js';

const internalRoles=['employee','admin','super_admin','designer'],granteeRoles=['employee','admin','designer'];
const maxVersion=4294967295;
const iso=value=>value==null?null:new Date(value).toISOString();
const settingsEtag=version=>'"watermark-v'+version+'"';
const grantEtag=(accountId,version)=>'"watermark-grant-'+accountId+'-v'+version+'"';
const unavailable=()=>failure(503,'WATERMARK_UNAVAILABLE','水印配置暂不可用');
function expected(req,etag){
 const value=req.get('if-match');if(!value)throw failure(428,'PRECONDITION_REQUIRED','请先读取当前版本');
 if(value!==etag)throw failure(412,'VERSION_CONFLICT','配置已变化，请重新读取后再保存');
}
function nextVersion(version){if(!Number.isInteger(version)||version<0||version>=maxVersion)throw failure(409,'VERSION_LIMIT','配置版本已达上限');return version+1;}
function timestamp(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value))throw failure(422,'INVALID_GRANT_WINDOW','请提供带时区的有效起止时间');
 const parts=value.slice(0,19).split(/[-T:]/).map(Number),calendar=new Date(Date.UTC(parts[0],parts[1]-1,parts[2],parts[3],parts[4],parts[5]));
 // Date会把2月30日归一到3月；授权时间必须拒绝这种输入。
 if([calendar.getUTCFullYear(),calendar.getUTCMonth()+1,calendar.getUTCDate(),calendar.getUTCHours(),calendar.getUTCMinutes(),calendar.getUTCSeconds()].some((part,index)=>part!==parts[index]))throw failure(422,'INVALID_GRANT_WINDOW','授权时间无效');
 const date=new Date(value);if(!Number.isFinite(date.getTime())||date.getUTCFullYear()<2000||date.getUTCFullYear()>2100)throw failure(422,'INVALID_GRANT_WINDOW','授权时间无效');return date;
}
function grantBody(body){
 keys(body,['enabled','startsAt','endsAt']);if(typeof body.enabled!=='boolean')throw failure(400,'INVALID_INPUT','授权参数无效');
 if(!body.enabled&&body.startsAt==null&&body.endsAt==null)return {enabled:false,startsAt:null,endsAt:null};
 const startsAt=timestamp(body.startsAt),endsAt=timestamp(body.endsAt);if(startsAt>=endsAt)throw failure(422,'INVALID_GRANT_WINDOW','结束时间必须晚于开始时间');
 return {enabled:body.enabled,startsAt,endsAt};
}
function ruleFromRow(row){try{return normalizeWatermarkRule(typeof row.rule==='string'?JSON.parse(row.rule):row.rule);}catch{throw unavailable();}}
function uploadError(error){
 if(error instanceof multer.MulterError)return failure(error.code==='LIMIT_FILE_SIZE'?413:400,error.code==='LIMIT_FILE_SIZE'?'FILE_TOO_LARGE':'INVALID_MULTIPART','上传内容超出限制或格式不正确');return error;
}
export function createWatermark(config,database,auth){
 const router=Router(),{ok,audit,pagination}=createContentTools(config,database,auth),templates=new Map();
 let imageJobs=0;
 const enabled=(req,_res,next)=>config.watermarkEnabled===true||req.path==='/access'?next():next(failure(503,'WATERMARK_DISABLED','水印功能尚未启用'));
 const guard=(write=false,roles=['super_admin'])=>auth.requireIdentity({channel:'web',roles,write});
 router.use('/admin/watermark',enabled,(_req,res,next)=>{res.set({'Cache-Control':'private, no-store','Vary':'Cookie'});next();});
 const imageWork=async work=>{if(imageJobs>=6)throw failure(429,'PREVIEW_BUSY','水印图片处理繁忙，请稍后重试');imageJobs++;try{return await work();}finally{imageJobs--;}};
 const receive=(middleware)=>(req,res,next)=>middleware(req,res,error=>next(uploadError(error)));
 async function now(tx){const [row]=await tx.query('SELECT UTC_TIMESTAMP(3) AS now');const date=new Date(row?.now);if(!Number.isFinite(date.getTime()))throw unavailable();return date;}
 async function settingsRow(tx,lock=false){return (await tx.query('SELECT id,version,rule,template_sha256,updated_at FROM watermark_settings WHERE id=1'+(lock?' FOR UPDATE':' FOR SHARE')))[0];}
 async function snapshot(tx){
  if(config.watermarkEnabled!==true)return null;
  const row=await settingsRow(tx),version=row?Number(row.version):1;
  if(!Number.isInteger(version)||version<1||version>maxVersion)throw unavailable();
  const rule=row?ruleFromRow(row):defaultWatermarkRule;
  let template;
  if(row?.template_sha256){
   if(!/^[a-f0-9]{64}$/.test(row.template_sha256))throw unavailable();
   const key=version+':'+row.template_sha256;template=templates.get(key);
   if(!template){
    const [blob]=await tx.query('SELECT template_png FROM watermark_settings WHERE id=1 AND version=?',[version]);
    if(!Buffer.isBuffer(blob?.template_png)||blob.template_png.length>watermarkLimits.templateBytes||createHash('sha256').update(blob.template_png).digest('hex')!==row.template_sha256)throw unavailable();
    template=blob.template_png;templates.set(key,template);while(templates.size>2)templates.delete(templates.keys().next().value);
   }
  }else template=(await builtinWatermark()).buffer;
  const templateHash=row?.template_sha256??(await builtinWatermark()).hash;
  return {version,rule,templateHash,templateBuffer:template,source:row?.template_sha256?'uploaded':'builtin',updatedAt:iso(row?.updated_at),fingerprint:'watermark-v'+version+'-'+templateHash};
 }
 const settingsDTO=s=>({version:s.version,etag:settingsEtag(s.version),rule:s.rule,template:{source:s.source,hash:s.templateHash,url:'/api/v1/admin/watermark/template'},updatedAt:s.updatedAt});
 async function cleanAccess(tx,actor){
  const denied={allowed:false,endsAt:null,grantVersion:0,serverTime:null};
  if(config.watermarkEnabled!==true||!actor||actor.status!=='active'||!internalRoles.includes(actor.role))return denied;
  if(actor.role==='super_admin')return {...denied,allowed:true,serverTime:(await now(tx)).toISOString()};
  const [grant]=await tx.query('SELECT enabled,starts_at,ends_at,version FROM watermark_grants WHERE account_id=? FOR SHARE',[String(actor.id)]);
  const serverTime=await now(tx);denied.serverTime=serverTime.toISOString();if(!grant)return denied;
  const startsAt=new Date(grant.starts_at),endsAt=new Date(grant.ends_at);
  const valid=Boolean(grant.enabled)&&grant.starts_at!=null&&grant.ends_at!=null&&Number.isFinite(startsAt.getTime())&&Number.isFinite(endsAt.getTime())&&startsAt<=serverTime&&serverTime<endsAt;
  return {...denied,allowed:valid,endsAt:valid?endsAt.toISOString():null,grantVersion:Number(grant.version)};
 }
 async function write(req,work,{onUnknown,publicMutation=false}={}){
  try{const result=await database.transaction(async tx=>{const actor=await auth.recheckWrite(tx,req,['super_admin']);const gate=publicMutation?await auth.esaCache?.beginPublicMutation?.(tx,{all:true}):null;const value=await work(tx,actor),cachePending=await auth.esaCache?.finishPublicMutation?.(tx,gate);return {value,cachePending};});try{auth.esaCache?.notify();}catch{/* 持久队列保留 */}if(result.cachePending?.pending)throw failure(409,'ESA_PUBLIC_CHANGE_PENDING','旧公开水印正在失效，水印设置未改变；请在ESA任务完成后重试保存，任务编号：'+result.cachePending.jobId);return result.value;}
  catch(error){if(error.transactionOutcome==='unknown'){onUnknown?.();throw failure(503,'WATERMARK_WRITE_UNKNOWN','保存结果尚未确认，请重新读取当前设置，不要直接重复提交');}throw mapped(error);}
 }
 async function persistSettings(tx,actor,current,{rule,template}={}){
  const version=nextVersion(current?Number(current.version):1),nextRule=rule??(current?ruleFromRow(current):defaultWatermarkRule);
  if(current){
   const setters=['version=?','rule=?','updated_by=?'],values=[version,JSON.stringify(nextRule),actor.id];
   if(template){setters.push('template_png=?','template_sha256=?');values.push(template.buffer,template.hash);}
   const changed=await tx.query('UPDATE watermark_settings SET '+setters.join(',')+' WHERE id=1 AND version=?',[...values,Number(current.version)]);
   if(changed.affectedRows!==1)throw failure(412,'VERSION_CONFLICT','配置已变化，请重新读取');
  }else await tx.query('INSERT INTO watermark_settings(id,version,rule,template_png,template_sha256,updated_by) VALUES (1,?,?,?,?,?)',[version,JSON.stringify(nextRule),template?.buffer??null,template?.hash??null,actor.id]);
  return snapshot(tx);
 }
 router.get('/admin/watermark/settings',guard(),async(req,res)=>{
  keys(req.query,[]);const result=await database.transaction(async tx=>{await auth.recheckWeb(tx,req,['super_admin']);return settingsDTO(await snapshot(tx));});res.set('ETag',result.etag);ok(res,result);
 });
 router.put('/admin/watermark/settings',guard(true),async(req,res)=>{
  keys(req.query,[]);keys(req.body,['rule']);const rule=normalizeWatermarkRule(req.body.rule);
  // 先验证固定字体能真实生成可见文字，再进入写事务；不可渲染内容不得变成全局配置。
  if(rule.type==='text')await imageWork(async()=>renderWatermarkLayout(await watermarkSample(),{mimeType:'image/jpeg',edge:1280,snapshot:{rule}}));
  const result=await write(req,async(tx,actor)=>{const current=await settingsRow(tx,true);expected(req,settingsEtag(current?Number(current.version):1));const saved=await persistSettings(tx,actor,current,{rule});await audit(tx,req,actor,'watermark.settings.update','watermark_settings','1',{version:saved.version,rule});return settingsDTO(saved);},{publicMutation:true});res.set('ETag',result.etag);ok(res,result);
 });
 const templateUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:watermarkLimits.templateBytes,files:1,fields:0,parts:1,fieldNameSize:32,headerPairs:32}}).single('file');
 router.post('/admin/watermark/template',guard(true),receive(templateUpload),async(req,res)=>{
  keys(req.query,[]);if(!req.file)throw failure(400,'INVALID_INPUT','请选择透明PNG水印文件');
  const template=await imageWork(()=>validateWatermarkTemplate(req.file.buffer));
  const result=await write(req,async(tx,actor)=>{const current=await settingsRow(tx,true);expected(req,settingsEtag(current?Number(current.version):1));const saved=await persistSettings(tx,actor,current,{template});await audit(tx,req,actor,'watermark.template.update','watermark_settings','1',{version:saved.version,templateHash:template.hash,templateBytes:template.buffer.length,width:template.width,height:template.height});return settingsDTO(saved);},{publicMutation:true});res.set('ETag',result.etag);ok(res,result);
 });
 router.get('/admin/watermark/template',guard(),async(req,res)=>{
  keys(req.query,[]);const s=await database.transaction(async tx=>{await auth.recheckWeb(tx,req,['super_admin']);return snapshot(tx);});res.set({'Content-Type':'image/png','Content-Length':String(s.templateBuffer.length),'X-Content-Type-Options':'nosniff'});res.end(s.templateBuffer);
 });
 const previewUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:watermarkLimits.sampleBytes,files:1,fields:2,fieldSize:8192,parts:3,fieldNameSize:32,headerPairs:32}}).single('sample');
 router.post('/admin/watermark/preview',guard(true),receive(previewUpload),async(req,res)=>{
  keys(req.query,[]);keys(req.body??{},['rule','output']);let rule;
  const outputType=own(req.body??{},'output')?req.body.output:'jpeg';
  if(!['jpeg','layout'].includes(outputType))throw failure(400,'INVALID_INPUT','预览输出格式无效');
  if(own(req.body??{},'rule')){try{rule=normalizeWatermarkRule(JSON.parse(req.body.rule));}catch(error){if(error.code)throw error;throw failure(400,'INVALID_INPUT','预览水印参数无效');}}
  const s=await database.transaction(async tx=>{await auth.recheckWrite(tx,req,['super_admin']);return snapshot(tx);});
  if(rule)s.rule=rule;
  const output=await imageWork(async()=>{
   const input=req.file?.buffer??await watermarkSample();let mimeType='image/jpeg';
   if(req.file){const sharp=await import('sharp');let metadata;try{metadata=await sharp.default(input,{limitInputPixels:watermarkLimits.inputPixels,failOn:'error',animated:false}).metadata();}catch{throw failure(422,'INVALID_WATERMARK','请上传有效的JPEG、PNG或WebP样图');}mimeType={jpeg:'image/jpeg',png:'image/png',webp:'image/webp'}[metadata.format];if(!mimeType)throw failure(422,'INVALID_WATERMARK','请上传有效的JPEG、PNG或WebP样图');}
   return (outputType==='layout'?renderWatermarkLayout:renderWatermarked)(input,{mimeType,edge:1280,quality:85,snapshot:s});
  });
  if(outputType==='layout'){ok(res,output);return;}
  res.set({'Content-Type':'image/jpeg','Content-Length':String(output.length),'X-Content-Type-Options':'nosniff'});res.end(output);
 });
 const grantDTO=(account,row)=>({accountId:String(account.id),accountCode:account.account_code,displayName:account.display_name,loginName:account.login_name,role:account.role,status:account.status,account:{id:String(account.id),accountCode:account.account_code,displayName:account.display_name,loginName:account.login_name,role:account.role,status:account.status},enabled:Boolean(row?.enabled),startsAt:iso(row?.starts_at),endsAt:iso(row?.ends_at),version:row?Number(row.version):0,etag:grantEtag(String(account.id),row?Number(row.version):0),updatedAt:iso(row?.updated_at)});
 router.get('/admin/watermark/grants',guard(),async(req,res)=>{
  keys(req.query,['page','pageSize','q']);const {page,pageSize}=pagination(req.query),params=[],where=["a.role IN ('employee','admin','designer')"];
  if(own(req.query,'q')){const query=like(text(req.query.q,100));where.push("(a.account_code LIKE ? ESCAPE '!' OR a.login_name LIKE ? ESCAPE '!' OR a.display_name LIKE ? ESCAPE '!')");params.push(query,query,query);}
  const data=await database.transaction(async tx=>{await auth.recheckWeb(tx,req,['super_admin']);const clause=where.join(' AND '),[count]=await tx.query('SELECT COUNT(*) AS n FROM accounts a WHERE '+clause,params),rows=await tx.query('SELECT a.id,a.account_code,a.display_name,a.login_name,a.role,a.status,g.enabled,g.starts_at,g.ends_at,g.version,g.updated_at FROM accounts a LEFT JOIN watermark_grants g ON g.account_id=a.id WHERE '+clause+' ORDER BY a.id LIMIT ? OFFSET ?',[...params,pageSize,(page-1)*pageSize]);return {items:rows.map(r=>grantDTO(r,r.version==null?null:r)),page,pageSize,total:Number(count.n)};});ok(res,data);
 });
 router.get('/admin/watermark/grants/:accountId',guard(),async(req,res)=>{
  const accountId=id(req.params.accountId);keys(req.query,[]);const data=await database.transaction(async tx=>{await auth.recheckWeb(tx,req,['super_admin']);const [account]=await tx.query('SELECT id,account_code,display_name,login_name,role,status FROM accounts WHERE id=?',[accountId]);if(!account||!granteeRoles.includes(account.role))throw failure(404,'NOT_FOUND','员工不存在');const [row]=await tx.query('SELECT * FROM watermark_grants WHERE account_id=?',[accountId]);return grantDTO(account,row);});res.set('ETag',data.etag);ok(res,data);
 });
 router.put('/admin/watermark/grants/:accountId',guard(true),async(req,res)=>{
  const accountId=id(req.params.accountId);keys(req.query,[]);const input=grantBody(req.body);
  const data=await write(req,async(tx,actor)=>{
   const [account]=await tx.query('SELECT id,account_code,display_name,login_name,role,status FROM accounts WHERE id=? FOR UPDATE',[accountId]);
   if(!account||!granteeRoles.includes(account.role))throw failure(404,'NOT_FOUND','员工不存在');if(input.enabled&&account.status!=='active')throw failure(422,'ACCOUNT_INACTIVE','仅能给有效员工开通权限');
   const [row]=await tx.query('SELECT * FROM watermark_grants WHERE account_id=? FOR UPDATE',[accountId]),version=nextVersion(row?Number(row.version):0);expected(req,grantEtag(accountId,row?Number(row.version):0));
   if(input.enabled&&input.endsAt<=await now(tx))throw failure(422,'INVALID_GRANT_WINDOW','授权结束时间必须晚于当前时间');
   if(row)await tx.query('UPDATE watermark_grants SET enabled=?,starts_at=?,ends_at=?,version=?,updated_by=? WHERE account_id=?',[input.enabled?1:0,input.startsAt,input.endsAt,version,actor.id,accountId]);
   else await tx.query('INSERT INTO watermark_grants(account_id,enabled,starts_at,ends_at,version,created_by,updated_by) VALUES (?,?,?,?,?,?,?)',[accountId,input.enabled?1:0,input.startsAt,input.endsAt,version,actor.id,actor.id]);
   await audit(tx,req,actor,'watermark.grant.update','watermark_grants',accountId,{enabled:input.enabled,startsAt:iso(input.startsAt),endsAt:iso(input.endsAt),version});
   const [saved]=await tx.query('SELECT * FROM watermark_grants WHERE account_id=?',[accountId]);return grantDTO(account,saved);
  },{onUnknown:()=>auth.media?.revokeCleanAccount?.(accountId)});auth.media?.revokeCleanAccount?.(accountId);res.set('ETag',data.etag);ok(res,data);
 });
 router.get('/admin/watermark/access',guard(false,internalRoles),async(req,res)=>{
  keys(req.query,[]);const access=await database.transaction(async tx=>cleanAccess(tx,await auth.recheckWeb(tx,req,internalRoles)));ok(res,access);
 });
 router.use((error,_req,_res,next)=>next(mapped(uploadError(error))));
 return {router,snapshot,cleanAccess,render:(input,options)=>imageWork(()=>renderWatermarked(input,options)),settingsEtag,grantEtag};
}
