import {Router} from 'express';
import multer from 'multer';
import path from 'node:path';
import sharp from 'sharp';
import {createDerivedCache} from './derived-cache.js';
import {randomUUID,createHash} from 'node:crypto';
import {constants,createReadStream,createWriteStream} from 'node:fs';
import {open,lstat,realpath,statfs,mkdir,unlink,rename,appendFile} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import {validateMedia} from './media-validation.js';
import {protectedMediaSQL,requirePlanAccess,publicPlanSQL} from './plan-access.js';
import {MEDIA_ROLES,requireDesignerMediaEnabled,designerMediaScopeSQL,assertDesignerMediaAccess,assertWorkResourceUnused} from './designer-media-access.js';
import {W,M,createContentTools,contentType,own,keys,id,integer,text,like,invalid,missing,conflict,failure,mapped} from './content-common.js';

const owners=Object.freeze({material:{table:'materials',column:'material_id'},plan:{table:'design_plans',column:'plan_id'},case:{table:'renovation_cases',column:'case_id'},home:{table:'home_items',column:'home_item_id'}});
const ownerFor={materials:'material',plans:'plan',cases:'case',home:'home'};
const publicImageFormat=Object.freeze({'image/jpeg':'jpeg','image/png':'png','image/webp':'webp'});
const numeric=(a,b)=>BigInt(a)<BigInt(b)?-1:BigInt(a)>BigInt(b)?1:0;
const privateAccess=actor=>actor&&M.includes(actor.role);
const mediaUnavailable=()=>failure(422,'INVALID_MEDIA','媒体不存在、不可使用或文件无效');
function uploadName(value){
 let name=String(value);
 // multipart默认以Latin-1读取文件名；仅在字节组成合法UTF-8时还原，其他输入保留。
 if(/^[\u0000-\u00ff]*$/.test(name)){try{name=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(name,'latin1'));}catch{/* 非UTF-8文件名沿用原值 */}}
 return name.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,255)||'上传文件';
}
export function parseMediaBody(body,value){
 if(own(body,'media')){
  if(!Array.isArray(body.media)||body.media.length>100)throw invalid();const found=new Set();
  value.media=body.media.map(v=>{keys(v,['id','sortOrder']);const target=id(v.id);if(found.has(target))throw invalid();found.add(target);return {id:target,sortOrder:integer(v.sortOrder)};}).sort((a,b)=>numeric(a.id,b.id));
 }
 if(own(body,'coverMediaId'))value.coverMediaId=body.coverMediaId===null?null:id(body.coverMediaId);
}
export async function contentMediaDTO(tx,type,target,full=false,preloaded){
 const {column}=type==='home'?owners.home:contentType(type),owner=ownerFor[type];
 const rows=preloaded??await tx.query('SELECT f.id,f.kind,f.mime_type,f.size_bytes,f.video_codec,f.audio_codec,r.sort_order,r.is_cover FROM media_refs r JOIN media_files f ON f.id=r.media_id WHERE r.'+column+"=? AND f.state='ready' AND f.purpose='business'"+(type==='plans'&&!full?" AND r.is_cover=1 AND f.kind='image'":full?'':' AND NOT '+protectedMediaSQL())+' ORDER BY r.sort_order,r.id',[target]);
 const media=rows.map(r=>({id:String(r.id),kind:r.kind,mimeType:type==='plans'&&!full?'image/jpeg':r.mime_type,...(type==='plans'&&!full?{thumbnail:true}:{sizeBytes:Number(r.size_bytes)}),sortOrder:r.sort_order,url:'/api/v1/media/'+r.id+'/content?ownerType='+owner+'&ownerId='+target,...(r.kind==='video'?{videoCodec:r.video_codec,audioCodec:r.audio_codec}:{})}));
 if(type==='plans'&&full)for(const item of media)if(item.kind==='image'){
  item.previewUrl=item.url+'&size=screen';item.originalUrl=item.url+'&size=original';
 }
 const coverIndex=type==='plans'&&!full?rows.findIndex(r=>r.kind==='image'):rows.findIndex(r=>r.is_cover&&r.kind==='image');return {media,cover:coverIndex<0?null:media[coverIndex]};
}
export async function replaceMedia(tx,type,target,input,actor,options={}){
 if(!own(input,'media')&&!own(input,'coverMediaId'))return false;
 if(type==='plans'){
  const [plan]=await tx.query('SELECT owner_account_id FROM design_plans WHERE id=? FOR UPDATE',[target]);
  if(plan?.owner_account_id!=null&&options.approvedWorkflow!==true)throw failure(409,'DESIGNER_WORKFLOW_REQUIRED','设计师方案请从设计方案工作台发布');
 }
 const {column}=type==='home'?owners.home:contentType(type);
 const old=await tx.query('SELECT media_id,sort_order,is_cover FROM media_refs WHERE '+column+'=? ORDER BY media_id',[target]);
 const desired=own(input,'media')?input.media:old.map(r=>({id:String(r.media_id),sortOrder:r.sort_order}));
 // 显式完整集合省略封面表示清空封面；仅改文字则完全不碰引用；仅传封面保留集合。
 const cover=own(input,'coverMediaId')?input.coverMediaId:own(input,'media')?null:String(old.find(r=>r.is_cover)?.media_id??'')||null;
 if(cover&&!desired.some(r=>r.id===cover))throw mediaUnavailable();
 const all=[...new Set([...old.map(r=>String(r.media_id)),...desired.map(r=>r.id)])].sort(numeric);
 const previous=new Map(old.map(r=>[String(r.media_id),r]));
 for(const mediaId of all){
  const [f]=await tx.query('SELECT id,kind,mime_type,state,uploaded_by,purpose FROM media_files WHERE id=? FOR UPDATE',[mediaId]);
  if(desired.some(r=>r.id===mediaId)){
   if(!f||f.purpose!=='business'||f.state!=='ready'||!(f.kind==='image'?['image/jpeg','image/png','image/webp'].includes(f.mime_type):f.kind==='video'&&f.mime_type==='video/mp4'))throw mediaUnavailable();
   if(cover===mediaId&&f.kind!=='image')throw mediaUnavailable();
   await assertDesignerMediaAccess(tx,actor,mediaId);
   if(actor.role!=='designer'&&!previous.has(mediaId)&&String(f.uploaded_by)!==String(actor.id)&&!privateAccess(actor)){
    const [used]=await tx.query('SELECT id FROM media_refs WHERE media_id=? LIMIT 1 FOR SHARE',[mediaId]);if(!used)throw mediaUnavailable();
   }
  }
 }
 const same=old.length===desired.length&&desired.every(r=>{const p=previous.get(r.id);return p&&p.sort_order===r.sortOrder&&Boolean(p.is_cover)===(r.id===cover);});
 if(same)return false;
 for(const r of old)if(!desired.some(n=>n.id===String(r.media_id)))await tx.query('DELETE FROM media_refs WHERE '+column+'=? AND media_id=?',[target,r.media_id]);
 for(const r of desired){if(previous.has(r.id))await tx.query('UPDATE media_refs SET sort_order=?,is_cover=? WHERE '+column+'=? AND media_id=?',[r.sortOrder,r.id===cover?1:0,target,r.id]);else await tx.query('INSERT INTO media_refs(media_id,'+column+',sort_order,is_cover) VALUES (?,?,?,?)',[r.id,target,r.sortOrder,r.id===cover?1:0]);}
 return true;
}
async function safeRoot(root){
 if(typeof root!=='string'||!path.isAbsolute(root))throw failure(503,'MEDIA_STORAGE_UNAVAILABLE','媒体存储不可用');
 const resolved=path.resolve(root),s=await lstat(resolved);
 if(!s.isDirectory()||s.isSymbolicLink()||await realpath(resolved)!==resolved)throw failure(503,'MEDIA_STORAGE_UNAVAILABLE','媒体存储不可用');return resolved;
}
async function mediaPath(root,key,exists=true){
 const base=await safeRoot(root);
 if(typeof key!=='string'||! /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.(jpg|png|webp|mp4)$/.test(key))throw missing();
 const file=path.join(base,key);
 if(exists){const s=await lstat(file);if(!s.isFile()||s.isSymbolicLink()||await realpath(file)!==file)throw missing();}return file;
}
function rangeFor(header,size){
 if(!header||header.includes(','))return null;
 const m=/^bytes=(\d*)-(\d*)$/.exec(header);if(!m||(!m[1]&&!m[2]))return false;
 const limit=BigInt(size);let start,end;
 if(!m[1]){const n=BigInt(m[2]);if(n===0n)return false;start=n>=limit?0n:limit-n;end=limit-1n;}
 else{start=BigInt(m[1]);end=m[2]?BigInt(m[2]):limit-1n;if(start>=limit||end<start)return false;if(end>=limit)end=limit-1n;}
 return {start:Number(start),end:Number(end)};
}
export function createMedia(config,database,auth){
 const router=Router(),tools=createContentTools(config,database,auth),{guard,ok,write,audit,pagination}=tools;
 const cfg=config.media??{dir:'/srv/mmj/media',uploadDir:'/srv/mmj/uploads',imageMaxBytes:15000000,videoMaxBytes:200000000,maxConcurrent:2,timeoutSeconds:600};
 const streams=new Map(),derivedCache=createDerivedCache();let active=0;
 const revoke=predicate=>{for(const entry of streams.values())if(predicate(entry)){entry.cancelled=true;entry.res.destroy();entry.source?.destroy();}};
 const revokeOwner=(type,target)=>{const owner=ownerFor[type];if(owner)revoke(e=>e.owners.includes(owner+':'+target));};
 const revokeCustomer=accountId=>revoke(e=>e.customerId===String(accountId));
 const revokeAccount=accountId=>revoke(e=>e.accountId===String(accountId));
 const revokeMedia=ids=>{const targets=new Set(ids.map(String));revoke(e=>targets.has(e.mediaId));};
 async function businessAvailable(row){
  if(!row||row.purpose!=='business'||row.state!=='ready'||!(row.kind==='image'?['image/jpeg','image/png','image/webp'].includes(row.mime_type):row.kind==='video'&&row.mime_type==='video/mp4'))return false;
  let handle;
  try{const file=await mediaPath(cfg.dir,row.storage_key);handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);const s=await handle.stat();return s.isFile()&&s.size===Number(row.size_bytes);}
  catch(e){if(['ENOENT','ELOOP','EACCES','ENOTDIR'].includes(e.code)||e.code==='NOT_FOUND'||e.code==='MEDIA_STORAGE_UNAVAILABLE')return false;throw e;}
  finally{if(handle)await handle.close();}
 }
 const imageAvailable=row=>row?.kind==='image'?businessAvailable(row):Promise.resolve(false);

 async function note(req,event,code){const item=JSON.stringify({time:new Date().toISOString(),event,code,requestId:req.res.locals.requestId});console.error(item);try{await appendFile(path.join(config.logDir,'媒体操作.jsonl'),item+'\n',{mode:0o600});}catch{/* 标准错误仍保留无敏感信息的失败证据 */}}
 async function removeOwn(req,file){if(!file)return;try{await unlink(file);}catch(e){if(e.code!=='ENOENT')await note(req,'本请求文件清理失败',e.code??'IO_ERROR');}}
 function dto(row,refs){return {id:String(row.id),purpose:row.purpose,kind:row.kind,originalName:row.original_name,mimeType:row.mime_type,sizeBytes:Number(row.size_bytes),state:row.state,videoCodec:row.video_codec,audioCodec:row.audio_codec,createdAt:row.created_at,...(refs?{references:refs}:{})};}
 const mediaGuard=(write=false)=>guard(MEDIA_ROLES,write);
 const workMediaRoles=['designer',...M];
 router.get(['/admin/media','/admin/designer/media'],(req,res,next)=>guard(req.path==='/admin/designer/media'?workMediaRoles:MEDIA_ROLES)(req,res,next),async(req,res)=>{
  if(req.path==='/admin/designer/media'&&config.designerWorkflowEnabled!==true)throw failure(503,'DESIGNER_WORKFLOW_DISABLED','设计师工作台暂未开放');
  keys(req.query,['kind','q','page','pageSize']);const {page,pageSize}=pagination(req.query);
  const data=await database.transaction(async tx=>{
   const actor=await auth.recheckWeb(tx,req,MEDIA_ROLES),params=[],where=["f.purpose='business'"];requireDesignerMediaEnabled(config,actor);
   if(actor.role==='designer'){const scope=designerMediaScopeSQL('f',actor.id);where.push(scope.sql);params.push(...scope.params);}
   else if(!privateAccess(actor)){where.push('(f.uploaded_by=? OR EXISTS(SELECT 1 FROM media_refs r WHERE r.media_id=f.id))');params.push(actor.id);}
   if(own(req.query,'kind')){if(!['image','video'].includes(req.query.kind))throw invalid();where.push('f.kind=?');params.push(req.query.kind);}
   if(own(req.query,'q')){where.push("f.original_name LIKE ? ESCAPE '!'");params.push(like(text(req.query.q,100)));}
   const clause=where.length?' WHERE '+where.join(' AND '):'',[count]=await tx.query('SELECT COUNT(*) AS n FROM media_files f'+clause,params),rows=await tx.query('SELECT f.* FROM media_files f'+clause+' ORDER BY f.id DESC LIMIT ? OFFSET ?',[...params,pageSize,(page-1)*pageSize]);
   const items=[];for(const row of rows){const [r]=await tx.query('SELECT COUNT(*) AS total,SUM(material_id IS NOT NULL) AS materials,SUM(plan_id IS NOT NULL) AS plans,SUM(case_id IS NOT NULL) AS cases,SUM(home_item_id IS NOT NULL) AS home FROM media_refs WHERE media_id=?',[row.id]);items.push(dto(row,Object.fromEntries(Object.entries(r).map(([k,v])=>[k,Number(v??0)]))));}
   return {items,page,pageSize,total:Number(count.n)};
  });ok(res,data);
 });
 router.post(['/admin/media','/admin/designer/media'],(req,res,next)=>guard(req.path==='/admin/designer/media'?workMediaRoles:MEDIA_ROLES,true)(req,res,next),async(req,res)=>{
  if(req.path==='/admin/designer/media'&&config.designerWorkflowEnabled!==true)throw failure(503,'DESIGNER_WORKFLOW_DISABLED','设计师工作台暂未开放');
  await database.transaction(async tx=>requireDesignerMediaEnabled(config,await auth.recheckWrite(tx,req,MEDIA_ROLES)));
  keys(req.query,[]);if(!req.is('multipart/form-data'))throw invalid();
  if(active>=cfg.maxConcurrent)throw failure(429,'UPLOAD_BUSY','上传并发已满');
  if(Number(req.get('content-length')||0)>cfg.videoMaxBytes+65536)throw failure(413,'FILE_TOO_LARGE','文件超出大小限制');
  // 先鉴权再创建临时文件。单次最多消耗两个文件副本并保留64MB余量。
  active++;let requestDir,temp,final,pending,finalOwned=false,pendingOwned=false,registered=false,ownMediaId,transactionStarted=false,rollbackConfirmed=false,timer,abort,timedOut=false;
  try{
   const root=await safeRoot(cfg.dir),upload=await safeRoot(cfg.uploadDir);
   for(const dir of [root,upload]){const fs=await statfs(dir);if(Number(fs.bavail)*Number(fs.bsize)<cfg.videoMaxBytes*2+64_000_000)throw failure(507,'INSUFFICIENT_STORAGE','可用存储空间不足');}
   const tmp=path.join(upload,'temp');await mkdir(tmp,{recursive:true,mode:0o700});await safeRoot(tmp);
   requestDir=await import('node:fs/promises').then(fs=>fs.mkdtemp(path.join(tmp,'请求-')));await safeRoot(requestDir);temp=path.join(requestDir,randomUUID());
   const storage=multer.diskStorage({destination:(_r,_f,cb)=>cb(null,requestDir),filename:(_r,_f,cb)=>cb(null,path.basename(temp)),flush:true});
   const receive=multer({storage,limits:{fileSize:cfg.videoMaxBytes+1,files:1,fields:0,parts:1,fieldNameSize:32,headerPairs:32}}).single('file');
   abort=()=>req.destroy();timer=setTimeout(()=>{timedOut=true;abort();},cfg.timeoutSeconds*1000);
   await new Promise((resolve,reject)=>receive(req,res,e=>e?reject(e):resolve()));
   if(!req.file||req.aborted||timedOut)throw invalid();
   let info;try{info=await validateMedia(temp,cfg);}catch(e){if(e.message==='FILE_TOO_LARGE')throw failure(413,'FILE_TOO_LARGE','文件超出大小限制');throw mediaUnavailable();}
   const storageKey=randomUUID()+'.'+info.ext;final=await mediaPath(root,storageKey,false);
   // 独占预留最终名字；即使UUID冲突也不能覆盖或在失败清理中删除历史文件。
   const reservation=await open(final,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);finalOwned=true;await reservation.close();
   pending=path.join(root,'.'+randomUUID()+'.pending');
   const destination=createWriteStream(pending,{flags:constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,mode:0o600});destination.once('open',()=>{pendingOwned=true;});
   await pipeline(createReadStream(temp),destination);
   const handle=await open(pending,constants.O_RDWR|constants.O_NOFOLLOW);try{await handle.sync();}finally{await handle.close();}
   await rename(pending,final);pending=null;
   if(req.aborted||timedOut)throw invalid();
   const fingerprint=createHash('sha256');for await(const chunk of createReadStream(final))fingerprint.update(chunk);fingerprint.update(uploadName(req.file.originalname));req.operationDigest=fingerprint.digest('hex');
   transactionStarted=true;
   const output=await write(req,MEDIA_ROLES,'media.upload','media_files',null,async(tx,actor)=>{
    requireDesignerMediaEnabled(config,actor);
    await tx.query("INSERT INTO media_files(storage_key,original_name,kind,mime_type,size_bytes,video_codec,audio_codec,uploaded_by,purpose) VALUES (?,?,?,?,?,?,?,?,'business')",[storageKey,uploadName(req.file.originalname),info.kind,info.mime,info.sizeBytes,info.videoCodec??null,info.audioCodec??null,actor.id]);
    const [row]=await tx.query('SELECT * FROM media_files WHERE id=LAST_INSERT_ID()');ownMediaId=String(row.id);await audit(tx,req,actor,'media.upload','media_files',row.id,{kind:info.kind,sizeBytes:info.sizeBytes});return {mediaId:String(row.id),...dto(row),...(info.compatibility?{compatibility:info.compatibility}:{}),...(info.width?{width:info.width,height:info.height}:{})};
   });registered=true;
   // 回执重放没有执行本次INSERT；安全清理本次明确未登记的文件副本。
   if(!ownMediaId)await removeOwn(req,final);
   ok(res,output,201);
  }catch(e){
   rollbackConfirmed=e.transactionOutcome==='rolled_back';
   if(transactionStarted&&!rollbackConfirmed&&finalOwned){
    try{
     const [row]=await database.query("SELECT * FROM media_files WHERE storage_key=? AND purpose='business'",[path.basename(final)]);
     if(row){registered=true;ok(res,{mediaId:String(row.id),...dto(row)},201);return;}
    }catch{/* 回查失败保留文件，禁止以未知结果触发删除。 */}
    await note(req,'上传提交结果未知，保留文件待核对','COMMIT_UNKNOWN');
   }
   if(e instanceof multer.MulterError)throw failure(e.code==='LIMIT_FILE_SIZE'?413:400,e.code==='LIMIT_FILE_SIZE'?'FILE_TOO_LARGE':'INVALID_MULTIPART','上传内容不符合限制');
   throw e;
  }finally{
   clearTimeout(timer);if(!registered&&finalOwned&&(!transactionStarted||rollbackConfirmed))await removeOwn(req,final);if(pendingOwned)await removeOwn(req,pending);await removeOwn(req,temp);
   if(requestDir){try{await import('node:fs/promises').then(fs=>fs.rmdir(requestDir));}catch(e){if(e.code!=='ENOENT')await note(req,'本请求临时目录清理失败',e.code??'IO_ERROR');}}
   active--;
  }
 });
 router.delete('/admin/media/:id',guard(M,true),async(req,res)=>{
  const target=id(req.params.id);keys(req.query,[]);keys(req.body??{},[]);
  const row=await write(req,M,'media.delete','media_files',target,async(tx,actor)=>{
   const [f]=await tx.query('SELECT * FROM media_files WHERE id=? FOR UPDATE',[target]);if(!f||f.purpose!=='business')throw missing();
   const [r]=await tx.query('SELECT id FROM media_refs WHERE media_id=? LIMIT 1',[target]);if(r)throw conflict('媒体仍被业务内容引用');
   await assertWorkResourceUnused(tx,'media',target);
   if(f.state!=='deleted'){await tx.query("UPDATE media_files SET state='deleted' WHERE id=?",[target]);await audit(tx,req,actor,'media.delete','media_files',target,{});}return f;
  });
  revoke(e=>e.mediaId===target);
  try{const file=await mediaPath(cfg.dir,row.storage_key,false);try{const s=await lstat(file);if(!s.isFile()||s.isSymbolicLink())throw new Error('UNSAFE_FILE');await mediaPath(cfg.dir,row.storage_key);await unlink(file);}catch(e){if(e.code!=='ENOENT')throw e;}}
  catch(e){await note(req,'媒体文件删除失败',/^[A-Z_]+$/.test(e.code??'')?e.code:'IO_ERROR');throw failure(503,'FILE_DELETE_RETRY','文件删除未完成，可重试同一操作');}
  res.status(204).end();
 });
 async function content(req,res,options={}){
  const adminPreview=options.adminPreview===true;
  const workPreview=options.workPreview===true;
  const planPreview=options.planPreview===true;
  const planMaterialPreview=options.planMaterialPreview===true;
  const target=id(req.params.id);keys(req.query,workPreview?['draftId','submissionId']:planPreview?['size']:adminPreview?[]:['ownerType','ownerId','size']);let owner=null,ownerId=null;
  if(planPreview){owner=planMaterialPreview?'material':'plan';ownerId=id(planMaterialPreview?req.params.materialId:req.params.planId);}
  let workTarget,workColumn,workTable;
  if(workPreview&&(own(req.query,'draftId')||own(req.query,'submissionId'))){
   if(own(req.query,'draftId')===own(req.query,'submissionId'))throw invalid();
   workColumn=own(req.query,'draftId')?'draft_id':'submission_id';workTable=workColumn==='draft_id'?'design_plan_drafts':'design_plan_submissions';workTarget=id(req.query[workColumn==='draft_id'?'draftId':'submissionId']);
  }
  const screen=req.query.size==='screen',original=req.query.size==='original';if(own(req.query,'size')&&!screen&&!original)throw invalid();
  if(own(req.query,'ownerType')||own(req.query,'ownerId')){if(typeof req.query.ownerType!=='string'||!own(owners,req.query.ownerType))throw missing();owner=req.query.ownerType;ownerId=id(req.query.ownerId);}
  if(original&&owner!=='plan')throw invalid();
  let handle,entry;
  try{
   const legacyBearer=owner==='plan'&&!original&&Boolean(req.get('authorization'));
   let legacyIdentityError;
   // 旧版会话检查单独借用池连接，必须先于事务；事务仍复核账号、会话与授权。
   if(legacyBearer){
    try{await new Promise((resolve,reject)=>auth.requireIdentity({channel:'mini',roles:['customer']})(req,res,e=>e?reject(e):resolve()));}
    catch(e){legacyIdentityError=e;}
   }
   const output=await database.transaction(async tx=>{
    let actor=adminPreview?await auth.recheckWeb(tx,req,MEDIA_ROLES):null;
    if(!adminPreview&&req.get('cookie')){try{actor=await auth.recheckWeb(tx,req,MEDIA_ROLES);}catch{actor=null;}}
    requireDesignerMediaEnabled(config,actor);
    if(workPreview){
     if(config.designerWorkflowEnabled!==true)throw failure(503,'DESIGNER_WORKFLOW_DISABLED','设计师工作台暂未开放');
     if(workTarget){
      const [work]=await tx.query('SELECT id,owner_account_id FROM '+workTable+' WHERE id=? FOR SHARE',[workTarget]);
      if(!work||(actor.role==='designer'&&(work.owner_account_id===null||String(work.owner_account_id)!==String(actor.id))))throw missing();
      const [reference]=await tx.query('SELECT id FROM design_plan_work_refs WHERE '+workColumn+'=? AND media_id=? FOR SHARE',[workTarget,target]);if(!reference)throw missing();
     }
    }
    const streamOwners=[];let coverPreview=false,publicPlanImage=false,customerId=null;
    if(planMaterialPreview){
     const planId=id(req.params.planId),[plan]=await tx.query('SELECT state FROM design_plans WHERE id=? FOR UPDATE',[planId]);
     if(!plan||(plan.state==='deleted'&&!privateAccess(actor)))throw missing();
     const [link]=await tx.query('SELECT material_id FROM plan_materials WHERE plan_id=? AND material_id=?',[planId,ownerId]);if(!link)throw missing();
     streamOwners.push('plan:'+planId);
    }
    if(owner){
     const mapping=owners[owner], [o]=await tx.query('SELECT * FROM '+mapping.table+' WHERE id=? FOR UPDATE',[ownerId]);if(!o)throw missing();streamOwners.push(owner+':'+ownerId);
     if(planMaterialPreview&&o.state!=='normal')throw missing();
     if(owner==='home'){
      if(!o.enabled||!(o.kind==='banner'&&o.banner_type==='custom'||o.kind==='module'&&o.cover_source==='custom'))throw missing();const type=o.material_id!==null?'materials':o.plan_id!==null?'plans':o.case_id!==null?'cases':null;if(type){const m=contentType(type),[linked]=await tx.query('SELECT state FROM '+m.table+' WHERE id=? FOR UPDATE',[o[m.column]]);if(!linked||linked.state!=='normal')throw missing();streamOwners.push(ownerFor[type]+':'+o[m.column]);}
     }else if((o.state==='deleted'&&!(planPreview&&owner==='plan'&&privateAccess(actor)))||(o.state!=='normal'&&!actor))throw missing();
    }
    const [f]=await tx.query('SELECT * FROM media_files WHERE id=? FOR UPDATE',[target]);if(!f||f.purpose!=='business'||f.state!=='ready'||(original&&f.kind!=='image'))throw missing();
    // 正式方案阅读必须绑定精确owner与引用；不扩大媒体库、私稿或素材复用范围。
    if(!planPreview)await assertDesignerMediaAccess(tx,actor,target);
    if(actor?.role==='designer'&&owner){
     if(owner!=='plan'&&!planMaterialPreview)throw missing();
     if(!planPreview){const [ownPlan]=await tx.query("SELECT id FROM design_plans WHERE id=? AND owner_account_id=? AND state<>'deleted' FOR SHARE",[ownerId,actor.id]);if(!ownPlan)throw missing();}
    }
    if(adminPreview&&!(f.kind==='image'?['image/jpeg','image/png','image/webp'].includes(f.mime_type):f.kind==='video'&&f.mime_type==='video/mp4'))throw mediaUnavailable();
    if(owner==='home'&&!(f.kind==='image'?['image/jpeg','image/png','image/webp'].includes(f.mime_type):f.kind==='video'&&f.mime_type==='video/mp4'))throw missing();
    if(owner){const [ref]=await tx.query('SELECT id FROM media_refs WHERE media_id=? AND '+owners[owner].column+'=?',[target,ownerId]);if(!ref)throw missing();}
    else{const [ref]=await tx.query('SELECT id FROM media_refs WHERE media_id=? LIMIT 1',[target]);if(actor?.role==='designer'){/* 本人可信范围已按独立scope复核，不以任意ref放宽。 */}else if(adminPreview){if(!privateAccess(actor)&&String(actor.id)!==String(f.uploaded_by)&&!ref)throw missing();}else if(ref||!actor||(!privateAccess(actor)&&String(actor.id)!==String(f.uploaded_by)))throw missing();}
    if(!actor){
     const [protectedFile]=await tx.query('SELECT f.id FROM media_files f WHERE f.id=? AND '+protectedMediaSQL(),[target]);
     if(protectedFile){
      if(owner!=='plan')throw missing();
      // 仅现有公开方案与自身引用可无身份读取；跨材料、案例、首页引用仍需走各自的可见性约束。
      const [plan]=await tx.query('SELECT p.id,r.is_cover FROM design_plans p JOIN media_refs r ON r.plan_id=p.id WHERE p.id=? AND r.media_id=? AND '+publicPlanSQL('p'),[ownerId,target]);
      if(!plan||(!screen&&legacyBearer)){
       // 兼容旧客户端已授权的原文件读取；没有封面的方案也不因兼容分支向游客公开。
       if(!plan&&!legacyBearer)throw missing();
       try{
        if(legacyIdentityError)throw legacyIdentityError;
        customerId=String((await requirePlanAccess(tx,auth,req,ownerId)).id);
       }catch(e){if(!plan||![401,403].includes(e.status))throw e;}
      }
      if(!customerId){
       // 旧目录的无参封面仍为 480px，公开方案图片只发送处理后的像素。
       if(f.kind==='image'?!own(publicImageFormat,f.mime_type):f.kind!=='video'||f.mime_type!=='video/mp4')throw missing();
       coverPreview=!!plan.is_cover&&!screen&&!original;
       publicPlanImage=f.kind==='image';
      }
     }
    }
    const file=await mediaPath(cfg.dir,f.storage_key);handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);const s=await handle.stat();if(!s.isFile()||s.size!==Number(f.size_bytes))throw adminPreview?failure(404,'MEDIA_FILE_INVALID','媒体文件与记录不一致，请联系管理员核对'):missing();
    entry={key:randomUUID(),mediaId:target,customerId,accountId:actor?String(actor.id):null,owners:streamOwners,res,cancelled:false};streams.set(entry.key,entry);return {f,s,coverPreview,publicPlanImage};
   });
   if(entry.cancelled||res.destroyed)return;
   const {f,s,coverPreview,publicPlanImage}=output;
   const small=coverPreview||screen,fullImage=publicPlanImage&&!small;
   let derived;
   const variant=coverPreview?'plan-cover-480-v2-':screen?'screen-1280-v2-':fullImage?'plan-full-clean-v2-':'media-';
   const cacheKey=f.storage_key+':'+s.size+':'+s.mtimeMs+':'+s.ctimeMs+':'+variant;
   const derivedEtag='"'+variant+target+'-'+s.size+'-'+Math.trunc(s.mtimeMs)+'"';
   if((small||fullImage)&&req.method==='HEAD'&&!derivedCache.peek(cacheKey)){
    // 冷HEAD只返回可确定的表示元数据；不伪造衍生长度，不触发解码。
    res.set({'Cache-Control':'private, no-store','Vary':'Authorization, Cookie','Content-Type':small?'image/jpeg':f.mime_type,'ETag':derivedEtag,'Last-Modified':s.mtime.toUTCString(),'X-MMJ-Media-Variant':coverPreview?'cover-thumbnail':screen?'screen-thumbnail':'full-resolution'}).status(200).end();return;
   }
   if(small||fullImage){
    if(s.size>cfg.imageMaxBytes||f.kind!=='image')throw missing();
    try{derived=await derivedCache.get(cacheKey,async()=>{
     let bitmap=sharp(await handle.readFile(),{limitInputPixels:64000000,failOn:'error',animated:false}).autoOrient();
     if(small){const edge=coverPreview?480:1280;bitmap=bitmap.resize({width:edge,height:edge,fit:'inside',withoutEnlargement:true}).jpeg({quality:coverPreview?65:80});}
     else bitmap=f.mime_type==='image/png'?bitmap.png():bitmap.toFormat(publicImageFormat[f.mime_type],{quality:94});
     // 不调用 keepMetadata/withMetadata，避免将 EXIF、XMP 或 IPTC 附带到公开响应。
     return bitmap.timeout({seconds:5}).toBuffer();
    });}
    catch(e){if(e.code==='PREVIEW_BUSY')throw failure(429,'PREVIEW_BUSY','图片预览繁忙，请稍后重试');throw missing();}
    if(entry.cancelled||res.destroyed)return;
   }
   const size=derived?.length??s.size,etag=derivedEtag;
   res.set({'Cache-Control':'private, no-store','Vary':'Authorization, Cookie','X-Content-Type-Options':'nosniff','Content-Type':small?'image/jpeg':f.mime_type,'Content-Disposition':'inline','Accept-Ranges':'bytes','ETag':etag,'Last-Modified':s.mtime.toUTCString()});
   let range=req.get('range');if(req.get('if-range')&&req.get('if-range')!==etag&&req.get('if-range')!==s.mtime.toUTCString())range=null;
   if(range?.length>256)range='invalid';const selected=rangeFor(range,size);
   if(selected===false){res.set('Content-Range','bytes */'+size).status(416).end();return;}
   const start=selected?.start??0,end=selected?.end??size-1;res.status(selected?206:200).set('Content-Length',String(end-start+1));if(selected)res.set('Content-Range',`bytes ${start}-${end}/${size}`);
   if(coverPreview)res.set('X-MMJ-Media-Variant','cover-thumbnail');
   else if(screen)res.set('X-MMJ-Media-Variant','screen-thumbnail');
   else if(fullImage)res.set('X-MMJ-Media-Variant','full-resolution');
   if(req.method==='HEAD'){res.end();return;}
   if(derived){res.end(derived.subarray(start,end+1));return;}
   entry.source=handle.createReadStream({start,end,autoClose:true});handle=null;const cancel=()=>entry.source.destroy();res.once('close',cancel);
   try{await pipeline(entry.source,res);}finally{res.off('close',cancel);}
  }catch(e){if(res.headersSent||res.destroyed){res.destroy();return;}if(adminPreview&&['ENOENT','ELOOP','EACCES','MEDIA_FILE_INVALID'].includes(e.code)){const reason=e.code==='ENOENT'?'FILE_MISSING':e.code==='EACCES'?'FILE_ACCESS_DENIED':'FILE_INVALID';res.set('X-MMJ-Media-Error',reason);await note(req,'后台媒体文件读取失败',reason);throw failure(404,'MEDIA_'+reason,reason==='FILE_MISSING'?'业务媒体文件缺失，请联系管理员核对存储':reason==='FILE_ACCESS_DENIED'?'服务器无法读取媒体文件，请联系管理员核对存储权限':'媒体文件无效，请联系管理员核对');}if(e.code==='ENOENT'||e.code==='ELOOP'||e.code==='EACCES')throw missing();throw e;}
  finally{if(entry)streams.delete(entry.key);if(handle)await handle.close().catch(()=>{});}
 }
 router.route('/media/:id/content').head(content).get(content);
 // 同一安全流读取能力；只接受后台Cookie身份，业务用途强制校验，不要求伪造owner或携带URL令牌。
 router.route('/admin/media/:id/preview').head(mediaGuard(),(req,res)=>content(req,res,{adminPreview:true})).get(mediaGuard(),(req,res)=>content(req,res,{adminPreview:true}));
 const planMediaGuard=()=>guard([...W,'designer']);
 router.route('/admin/contents/plans/:planId/media/:id/preview').head(planMediaGuard(),(req,res)=>content(req,res,{adminPreview:true,planPreview:true})).get(planMediaGuard(),(req,res)=>content(req,res,{adminPreview:true,planPreview:true}));
 router.route('/admin/contents/plans/:planId/materials/:materialId/media/:id/preview').head(planMediaGuard(),(req,res)=>content(req,res,{adminPreview:true,planPreview:true,planMaterialPreview:true})).get(planMediaGuard(),(req,res)=>content(req,res,{adminPreview:true,planPreview:true,planMaterialPreview:true}));
 // 指定私稿/快照时同时绑定目标及其精确引用；无目标的暂存上传仍逐文件检查本人可信scope。
 const workMediaGuard=()=>guard(['designer',...M]);
 router.route('/admin/designer/media/:id/preview').head(workMediaGuard(),(req,res)=>content(req,res,{adminPreview:true,workPreview:true})).get(workMediaGuard(),(req,res)=>content(req,res,{adminPreview:true,workPreview:true}));
 router.use((e,_req,_res,next)=>next(mapped(e)));
 return {router,revokeOwner,revokeMedia,revokeCustomer,revokeAccount,imageAvailable,businessAvailable};
}
