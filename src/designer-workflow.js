import {Router} from 'express';
import {withOperationReceipt} from './operation-receipt.js';
import {createHash} from 'node:crypto';
import {M,failure,invalid,conflict,missing,own,keys,id,text,integer,ids,like,mapped,stamp,expected,checkVersion,createContentTools} from './content-common.js';
import {replaceMedia} from './media.js';
import {assertDesignerMediaAccess} from './designer-media-access.js';
import {mediaWatermarkEnabled} from './media-watermark-policy.js';

export const DESIGNER_ROLES=Object.freeze(['designer',...M]);
const editable=new Set(['draft','returned']),maxVersion=4294967295;
const blank=()=>({title:'',description:null,publicDescription:null,designerName:null,area:null,address:null,sortOrder:0,tagIds:[],media:[],coverMediaId:null,materials:[]});
const numeric=(a,b)=>BigInt(a)<BigInt(b)?-1:BigInt(a)>BigInt(b)?1:0;
const sameOwner=(a,b)=>a===null?b===null:b!==null&&String(a)===String(b);
const etag=(row,type)=>`"${type}-${row.id}-v${row.version}"`;
function version(req,target,type){const value=req.get('if-match');if(!value)throw failure(428,'PRECONDITION_REQUIRED','请先读取当前版本');const m=new RegExp('^"'+type+'-'+target+'-v([1-9][0-9]*)"$').exec(value);if(!m||!Number.isSafeInteger(Number(m[1]))||Number(m[1])>maxVersion)throw failure(412,'VERSION_CONFLICT','版本条件不匹配');return Number(m[1]);}
function check(row,value){if(Number(row.version)!==value)throw failure(412,'VERSION_CONFLICT','内容已变化，请重新读取核对');}
function increment(row){if(Number(row.version)>=maxVersion)throw conflict('版本已达上限');}
function belongs(actor,row){if(actor.role==='designer'&&(row.owner_account_id===null||String(row.owner_account_id)!==String(actor.id)))throw missing();}
const parseJSON=value=>typeof value==='string'?JSON.parse(value):value;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest();
function name(value){if(value===null)return null;if(typeof value!=='string'||/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value)||[...value.trim()].length>40)throw failure(422,'INVALID_DESIGNER_NAME','设计师署名须为最多40字符的单行文字');return value.trim()||null;}
// 私稿可不完整，但字段类型、边界和引用集合始终校验；不能写owner/审核/公开状态。
export function normalizeDesignPayload(input,{complete=false}={}){
 keys(input,Object.keys(blank()));const value=blank();
 if(own(input,'title'))value.title=text(input.title,160,true)??'';
 for(const [field,limit]of [['description',12000],['publicDescription',1000],['area',80],['address',200]])if(own(input,field))value[field]=text(input[field],limit,true);
 if(own(input,'designerName'))value.designerName=name(input.designerName);
 if(own(input,'sortOrder'))value.sortOrder=integer(input.sortOrder);
 if(own(input,'tagIds')){if(!Array.isArray(input.tagIds)||new Set(input.tagIds).size!==input.tagIds.length)throw invalid();value.tagIds=ids(input.tagIds);}
 for(const [field,key]of [['media','id'],['materials','materialId']])if(own(input,field)){
  if(!Array.isArray(input[field])||input[field].length>100)throw invalid();const seen=new Set();
  value[field]=input[field].map(item=>{keys(item,field==='media'?[key,'sortOrder','areaTagId']:[key,'sortOrder']);const target=id(item[key]);if(seen.has(target))throw invalid();seen.add(target);const areaTagId=field==='media'&&own(item,'areaTagId')&&item.areaTagId!==null&&item.areaTagId!==''?id(item.areaTagId):null;return {[key]:target,sortOrder:integer(item.sortOrder),...(field==='media'&&areaTagId?{areaTagId}:{})};}).sort((a,b)=>a.sortOrder-b.sortOrder||numeric(a[key],b[key]));
 }
 if(own(input,'coverMediaId'))value.coverMediaId=input.coverMediaId===null?null:id(input.coverMediaId);
 if(value.coverMediaId&&!value.media.some(item=>item.id===value.coverMediaId))throw failure(422,'INVALID_COVER','封面必须是当前图片集合中的一项');
 if(complete&&(!value.title||!value.coverMediaId))throw failure(422,'INCOMPLETE_DESIGN','发布前请填写标题并设置图片封面');
 return value;
}

export function createDesignerWorkflow(config,database,auth){
 const router=Router(),{ok,audit,pagination}=createContentTools(config,database,auth);
 const enabled=(_req,_res,next)=>config.designerWorkflowEnabled===true?next():next(failure(503,'DESIGNER_WORKFLOW_DISABLED','设计师工作台暂未开放'));
 const guard=(roles=DESIGNER_ROLES,write=false)=>[enabled,auth.requireIdentity({channel:'web',roles,write})];
 async function actorRead(tx,req,roles=DESIGNER_ROLES){return auth.recheckWeb(tx,req,roles);}
 async function change(req,roles,work){try{const result=await database.transaction(async tx=>{const actor=await auth.recheckWrite(tx,req,roles);if(/\/(?:submit|publish|approve)$/.test(req.path))await auth.esaCache?.beginPublicMutation?.(tx,{});const value=await (req.method==='POST'&&req.path==='/admin/designer/plans'?withOperationReceipt(tx,req,actor,'design.draft.create','design_plan_drafts',()=>work(tx,actor)):work(tx,actor)),cachePending=await auth.esaCache?.finishPublicMutation?.(tx);return {value,cachePending};},{retries:2});if(result.cachePending?.pending){auth.esaCache?.notify();throw failure(409,'ESA_PUBLIC_CHANGE_PENDING','旧公开方案正在失效，发布内容未改变；请在ESA任务完成后重试发布，任务编号：'+result.cachePending.jobId);}return result.value;}catch(e){throw mapped(e);}}
 async function draftLocked(tx,target,actor){const [row]=await tx.query('SELECT * FROM design_plan_drafts WHERE id=? FOR UPDATE',[target]);if(!row)throw missing();belongs(actor,row);return row;}
 async function reviewLocked(tx,target,actor){
  // 先确定draft，再按所有动作一致的 draft -> submission -> plan -> media/material/tag 顺序加锁。
  const [hint]=await tx.query('SELECT draft_id FROM design_plan_submissions WHERE id=?',[target]);if(!hint)throw missing();
  const draft=await draftLocked(tx,String(hint.draft_id),actor);
  const [review]=await tx.query('SELECT * FROM design_plan_submissions WHERE id=? AND draft_id=? FOR UPDATE',[target,draft.id]);if(!review)throw missing();belongs(actor,review);return {draft,review};
 }
 async function planLocked(tx,draft){if(draft.plan_id===null)return null;const [plan]=await tx.query('SELECT * FROM design_plans WHERE id=? FOR UPDATE',[draft.plan_id]);if(!plan)throw missing();if(!sameOwner(draft.owner_account_id,plan.owner_account_id))throw conflict('作品归属已变化，停止发布');return plan;}
 async function validOwner(tx,owner){if(owner===null)return;const [account]=await tx.query('SELECT id,role,status FROM accounts WHERE id=? FOR SHARE',[owner]);if(!account||account.role!=='designer'||account.status!=='active')throw conflict('设计师账号当前不可用，停止提交或发布');}
 async function resources(tx,payload,actor,previous=null,{complete=false}={}){
  // 校验及删除/引用写入都持相同资源行锁；旧引用也锁住，避免释放窗口。
  const before=previous??blank();
  for(const target of [...new Set([...before.media.map(x=>x.id),...payload.media.map(x=>x.id)])].sort(numeric)){
   const [file]=await tx.query('SELECT * FROM media_files WHERE id=? FOR UPDATE',[target]);
   if(!payload.media.some(x=>x.id===target))continue;
   if(!file||file.purpose!=='business'||file.state!=='ready'||!(file.kind==='image'?['image/jpeg','image/png','image/webp'].includes(file.mime_type):file.kind==='video'&&file.mime_type==='video/mp4'))throw failure(422,'INVALID_MEDIA','素材不存在或当前不可用');
   await assertDesignerMediaAccess(tx,actor,target);
   if(target===payload.coverMediaId&&file.kind!=='image')throw failure(422,'INVALID_COVER','封面必须为图片');
   if(payload.media.find(x=>x.id===target)?.areaTagId&&file.kind!=='image')throw failure(422,'INVALID_AREA_TAG','仅图片可设置区域标签');
   if(complete&&(!auth.media?.businessAvailable||!await auth.media.businessAvailable(file)))throw failure(422,'INVALID_MEDIA_FILE','素材文件未通过可用性检查');
  }
  for(const target of [...new Set(payload.media.map(x=>x.areaTagId).filter(Boolean))].sort(numeric)){
   const [row]=await tx.query('SELECT id,kind,enabled FROM tags WHERE id=? FOR UPDATE',[target]);
   if(!row||row.kind!=='area'||!row.enabled&&(complete||!before.media.some(x=>x.areaTagId===target)))throw failure(422,'INVALID_AREA_TAG','只能选择当前有效的区域标签');
  }
  for(const target of [...new Set([...before.materials.map(x=>x.materialId),...payload.materials.map(x=>x.materialId)])].sort(numeric)){
   const [row]=await tx.query('SELECT id,state FROM materials WHERE id=? FOR UPDATE',[target]);if(payload.materials.some(x=>x.materialId===target)&&(!row||row.state!=='normal'&&(complete||!before.materials.some(x=>x.materialId===target))))throw failure(422,'INVALID_MATERIAL','只能选择当前正常材料');
  }
  for(const target of [...new Set([...before.tagIds,...payload.tagIds])].sort(numeric)){
   const [row]=await tx.query('SELECT id,kind,enabled FROM tags WHERE id=? FOR UPDATE',[target]);if(payload.tagIds.includes(target)&&(!row||!['label','scene','style'].includes(row.kind)||!row.enabled&&(complete||!before.tagIds.includes(target))))throw failure(422,'INVALID_TAG','只能选择当前有效标签、场景和风格');
  }
 }
 async function workRefs(tx,kind,target,payload){
  const column=kind==='draft'?'draft_id':'submission_id';
  await tx.query('DELETE FROM design_plan_work_refs WHERE '+column+'=?',[target]);
  for(const item of payload.media)await tx.query('INSERT INTO design_plan_work_refs('+column+',media_id,sort_order,is_cover) VALUES (?,?,?,?)',[target,item.id,item.sortOrder,item.id===payload.coverMediaId?1:0]);
  for(const item of payload.materials)await tx.query('INSERT INTO design_plan_work_refs('+column+',material_id,sort_order) VALUES (?,?,?)',[target,item.materialId,item.sortOrder]);
  for(const targetId of payload.tagIds)await tx.query('INSERT INTO design_plan_work_refs('+column+',tag_id) VALUES (?,?)',[target,targetId]);
 }
 async function ownerName(tx,row){if(row.owner_account_id===null)return null;const [account]=await tx.query('SELECT display_name FROM accounts WHERE id=?',[row.owner_account_id]);return account?.display_name||null;}
 async function assets(tx,payload,kind,target){
  const items=[];for(const item of payload.media){const [file]=await tx.query('SELECT id,purpose,kind,mime_type,size_bytes,watermark_enabled,state,original_name FROM media_files WHERE id=?',[item.id]);if(file)items.push({id:String(file.id),purpose:file.purpose,kind:file.kind,mimeType:file.mime_type,sizeBytes:Number(file.size_bytes),...(file.kind==='image'?{watermarkEnabled:mediaWatermarkEnabled(file)}:{}),state:file.state,originalName:file.original_name,url:'/api/v1/admin/designer/media/'+file.id+'/preview'+(kind==='plan'?'':'?'+(kind==='draft'?'draftId':'submissionId')+'='+target)});}return items;
 }
 async function planPayload(tx,plan){
  const media=await tx.query('SELECT media_id AS id,sort_order AS sortOrder,is_cover,area_tag_id AS areaTagId FROM media_refs WHERE plan_id=? ORDER BY sort_order,media_id',[plan.id]),materials=await tx.query('SELECT material_id AS materialId,sort_order AS sortOrder FROM plan_materials WHERE plan_id=? ORDER BY sort_order,material_id',[plan.id]),tags=await tx.query('SELECT tag_id FROM content_tags WHERE plan_id=? ORDER BY tag_id',[plan.id]);
  return normalizeDesignPayload({title:plan.title,description:plan.description,publicDescription:plan.public_description,designerName:plan.designer_name,area:plan.area,address:plan.address,sortOrder:plan.sort_order,tagIds:tags.map(x=>String(x.tag_id)),media:media.map(x=>({id:String(x.id),sortOrder:x.sortOrder,...(x.areaTagId!=null?{areaTagId:String(x.areaTagId)}:{})})),coverMediaId:media.find(x=>x.is_cover)?String(media.find(x=>x.is_cover).id):null,materials:materials.map(x=>({materialId:String(x.materialId),sortOrder:x.sortOrder}))});
 }
 async function draftDTO(tx,row,actor,detail=true){const payload=normalizeDesignPayload(parseJSON(row.payload));const [latest]=await tx.query('SELECT id FROM design_plan_submissions WHERE draft_id=? ORDER BY id DESC LIMIT 1',[row.id]);let currentPlan=null;
  if(detail&&row.plan_id!==null){const [plan]=await tx.query('SELECT * FROM design_plans WHERE id=?',[row.plan_id]);if(plan&&sameOwner(row.owner_account_id,plan.owner_account_id)){const current=await planPayload(tx,plan);currentPlan={id:String(plan.id),title:plan.title,state:plan.state,version:Number(plan.version),payload:current,mediaAssets:await assets(tx,current,'plan',String(plan.id))};}}
  return {id:String(row.id),ownerAccountId:row.owner_account_id===null?null:String(row.owner_account_id),ownerName:await ownerName(tx,row),planId:row.plan_id===null?null:String(row.plan_id),state:row.state,version:Number(row.version),basePlanVersion:row.base_plan_version===null?null:Number(row.base_plan_version),title:payload.title,designerName:payload.designerName,canEdit:editable.has(row.state)&&(!currentPlan||currentPlan.state==='normal'),latestReviewId:latest?String(latest.id):null,createdAt:row.created_at,updatedAt:row.updated_at,...(detail?{payload,currentPlan,mediaAssets:await assets(tx,payload,'draft',String(row.id))}:{})};}
 async function reviewDTO(tx,row,detail=true){const payload=normalizeDesignPayload(parseJSON(row.snapshot));return {id:String(row.id),draftId:String(row.draft_id),ownerAccountId:row.owner_account_id===null?null:String(row.owner_account_id),ownerName:await ownerName(tx,row),title:payload.title,designerName:payload.designerName,state:row.state,version:Number(row.version),draftVersion:Number(row.draft_version),basePlanVersion:row.base_plan_version===null?null:Number(row.base_plan_version),snapshotHash:Buffer.from(row.snapshot_hash).toString('hex'),submittedAt:row.created_at,reviewedAt:row.reviewed_at,returnReason:row.return_reason,publishedPlanId:row.published_plan_id===null?null:String(row.published_plan_id),publishedPlanVersion:row.published_plan_version===null?null:Number(row.published_plan_version),...(detail?{payload,mediaAssets:await assets(tx,payload,'submission',String(row.id))}:{})};}
 router.get('/admin/designer/catalog',...guard(),async(req,res)=>{
  keys(req.query,[]);const data=await database.transaction(async tx=>{await actorRead(tx,req);const tags=await tx.query('SELECT id,kind,name FROM tags WHERE enabled=1 ORDER BY sort_order,id LIMIT 1001');if(tags.length>1000)throw failure(413,'CATALOG_TOO_LARGE','字典超过1000项，请联系管理员处理');const materials=await tx.query("SELECT id,title FROM materials WHERE state='normal' ORDER BY sort_order,id LIMIT 1001");const designers=await tx.query("SELECT id,display_name FROM accounts WHERE role='designer' AND status='active' ORDER BY display_name,id LIMIT 1001");if(designers.length>1000)throw failure(413,'CATALOG_TOO_LARGE','设计师数量超过1000项，请联系管理员处理');return {tags:tags.map(row=>({id:String(row.id),kind:row.kind,name:row.name})),materials:materials.slice(0,1000).map(row=>({id:String(row.id),title:row.title})),materialsTruncated:materials.length>1000,designers:designers.map(row=>({id:String(row.id),name:row.display_name}))};});ok(res,data);
 });
 // 设计师逐图标注区域时可直接输入自定义区域名称；同名启用的区域标签复用，不重复建档。
 router.post('/admin/designer/area-tags',...guard(DESIGNER_ROLES,true),async(req,res)=>{
  keys(req.query,[]);keys(req.body,['name']);const raw=req.body.name;
  if(typeof raw!=='string')throw invalid();
  const cleaned=raw.trim();
  if(!cleaned||[...cleaned].length>20||/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(cleaned))throw failure(422,'INVALID_AREA_TAG','区域名称须为1～20个字符');
  const data=await change(req,DESIGNER_ROLES,async(tx,actor)=>{
   const [existing]=await tx.query("SELECT id,kind,name,enabled FROM tags WHERE kind='area' AND name=? FOR UPDATE",[cleaned]);
   if(existing){if(!existing.enabled)throw failure(409,'AREA_TAG_DISABLED','同名区域标签已停用，请联系管理员启用');return {id:String(existing.id),kind:'area',name:existing.name,created:false};}
   const [order]=await tx.query("SELECT COALESCE(MAX(sort_order),0) AS max_order FROM tags WHERE kind='area'");
   const sortOrder=Math.max(0,Number(order?.max_order||0))+10;
   await tx.query("INSERT INTO tags(kind,name,enabled,sort_order) VALUES ('area',?,1,?)",[cleaned,sortOrder]);
   const [inserted]=await tx.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
   await audit(tx,req,actor,'design.area_tag.create','tags',inserted.id,{kind:'area',name:cleaned});
   return {id:String(inserted.id),kind:'area',name:cleaned,created:true};
  });
  ok(res,data,data.created?201:200);
 });
 router.get('/admin/designer/materials',...guard(),async(req,res)=>{
  keys(req.query,['q','page','pageSize']);const {page,pageSize}=pagination(req.query),q=own(req.query,'q')?like(text(req.query.q,100)):null;
  const data=await database.transaction(async tx=>{await actorRead(tx,req);const clause="state='normal'"+(q?' AND title LIKE ? ESCAPE \'!\'':''),params=q?[q]:[];const [count]=await tx.query('SELECT COUNT(*) AS total FROM materials WHERE '+clause,params),rows=await tx.query('SELECT id,title FROM materials WHERE '+clause+' ORDER BY sort_order,id LIMIT ? OFFSET ?',[...params,pageSize,(page-1)*pageSize]);return {items:rows.map(row=>({id:String(row.id),title:row.title})),total:Number(count.total),page,pageSize};});ok(res,data);
 });
 router.get('/admin/designer/plans',...guard(),async(req,res)=>{
  keys(req.query,['q','state','page','pageSize']);const {page,pageSize}=pagination(req.query);
  const data=await database.transaction(async tx=>{const actor=await actorRead(tx,req),where=[],params=[];if(actor.role==='designer'){where.push('owner_account_id=?');params.push(actor.id);}if(own(req.query,'state')){if(!['draft','submitted','returned','published'].includes(req.query.state))throw invalid();where.push('state=?');params.push(req.query.state);}if(own(req.query,'q')){where.push("JSON_UNQUOTE(JSON_EXTRACT(payload,'$.title')) LIKE ? ESCAPE '!'");params.push(like(text(req.query.q,100)));}const clause=where.length?' WHERE '+where.join(' AND '):'',[count]=await tx.query('SELECT COUNT(*) AS total FROM design_plan_drafts'+clause,params),rows=await tx.query('SELECT * FROM design_plan_drafts'+clause+' ORDER BY updated_at DESC,id DESC LIMIT ? OFFSET ?',[...params,pageSize,(page-1)*pageSize]),items=[];for(const row of rows)items.push(await draftDTO(tx,row,actor,false));return {items,total:Number(count.total),page,pageSize};});ok(res,data);
 });
 router.post('/admin/designer/plans',...guard(DESIGNER_ROLES,true),async(req,res)=>{
  keys(req.query,[]);keys(req.body,['payload']);const payload=normalizeDesignPayload(own(req.body,'payload')?req.body.payload:{});
  const data=await change(req,DESIGNER_ROLES,async(tx,actor)=>{if(actor.role==='designer'&&payload.sortOrder!==0)throw failure(403,'FORBIDDEN','无权调整方案排序');await resources(tx,payload,actor);await tx.query('INSERT INTO design_plan_drafts(owner_account_id,payload,created_by,updated_by) VALUES (?,?,?,?)',[actor.role==='designer'?actor.id:null,JSON.stringify(payload),actor.id,actor.id]);const [row]=await tx.query('SELECT * FROM design_plan_drafts WHERE id=LAST_INSERT_ID()');await workRefs(tx,'draft',String(row.id),payload);await audit(tx,req,actor,'design.draft.create','design_plan_drafts',row.id,{state:'draft'});return draftDTO(tx,row,actor);});res.set('ETag',etag(data,'drafts'));ok(res,data,201);
 });
 router.post('/admin/designer/plans/from-plan/:id',...guard(DESIGNER_ROLES,true),async(req,res)=>{
  keys(req.body,[]);keys(req.query,[]);const target=id(req.params.id),wanted=expected(req,target,'plans');
  const data=await change(req,DESIGNER_ROLES,async(tx,actor)=>{
   // 快照读只查现有稿件ID；若并发创建，UNIQUE(plan_id)使后者冲突而非第二稿。
   const [hint]=await tx.query('SELECT id FROM design_plan_drafts WHERE plan_id=?',[target]);
   if(hint){const draft=await draftLocked(tx,String(hint.id),actor),plan=await planLocked(tx,draft);if(!plan||plan.state!=='normal')throw conflict('正式方案当前不可编辑');checkVersion(plan,wanted);return draftDTO(tx,draft,actor);}
   const [plan]=await tx.query("SELECT * FROM design_plans WHERE id=? AND state='normal' FOR UPDATE",[target]);if(!plan)throw missing();belongs(actor,plan);checkVersion(plan,wanted);
   const media=await tx.query('SELECT media_id AS id,sort_order AS sortOrder,is_cover,area_tag_id AS areaTagId FROM media_refs WHERE plan_id=? ORDER BY sort_order,media_id',[target]),materials=await tx.query('SELECT material_id AS materialId,sort_order AS sortOrder FROM plan_materials WHERE plan_id=? ORDER BY sort_order,material_id',[target]),tags=await tx.query('SELECT tag_id FROM content_tags WHERE plan_id=? ORDER BY tag_id',[target]);
   const payload=normalizeDesignPayload({title:plan.title,description:plan.description,publicDescription:plan.public_description,designerName:plan.designer_name,area:plan.area,address:plan.address,sortOrder:plan.sort_order,tagIds:tags.map(x=>String(x.tag_id)),media:media.map(x=>({id:String(x.id),sortOrder:x.sortOrder,...(x.areaTagId!=null?{areaTagId:String(x.areaTagId)}:{})})),coverMediaId:media.find(x=>x.is_cover)?String(media.find(x=>x.is_cover).id):null,materials:materials.map(x=>({materialId:String(x.materialId),sortOrder:x.sortOrder}))});
   await resources(tx,payload,actor,payload);await tx.query('INSERT INTO design_plan_drafts(owner_account_id,plan_id,payload,base_plan_version,created_by,updated_by) VALUES (?,?,?,?,?,?)',[plan.owner_account_id,target,JSON.stringify(payload),plan.version,actor.id,actor.id]);const [draft]=await tx.query('SELECT * FROM design_plan_drafts WHERE id=LAST_INSERT_ID()');await workRefs(tx,'draft',String(draft.id),payload);await audit(tx,req,actor,'design.draft.from_plan','design_plan_drafts',draft.id,{planId:target});return draftDTO(tx,draft,actor);
  });res.set('ETag',etag(data,'drafts'));ok(res,data,201);
 });
 router.get('/admin/designer/plans/:id',...guard(),async(req,res)=>{
  keys(req.query,[]);const target=id(req.params.id);const data=await database.transaction(async tx=>{const actor=await actorRead(tx,req),[row]=await tx.query('SELECT * FROM design_plan_drafts WHERE id=?',[target]);if(!row)throw missing();belongs(actor,row);return draftDTO(tx,row,actor);});res.set('ETag',etag(data,'drafts'));ok(res,data);
 });
 router.patch('/admin/designer/plans/:id',...guard(DESIGNER_ROLES,true),async(req,res)=>{
  keys(req.query,[]);keys(req.body,['payload']);if(!req.body.payload||Object.keys(blank()).some(key=>!own(req.body.payload,key)))throw invalid();const target=id(req.params.id),wanted=version(req,target,'drafts'),payload=normalizeDesignPayload(req.body.payload);
  const data=await change(req,DESIGNER_ROLES,async(tx,actor)=>{const row=await draftLocked(tx,target,actor);check(row,wanted);if(!editable.has(row.state))throw conflict('历史待发布或已发布方案不能直接修改，请先发布或开始新修改');if(row.plan_id!==null){const plan=await planLocked(tx,row);if(!plan||plan.state!=='normal')throw conflict('正式方案当前不可编辑');}const previous=normalizeDesignPayload(parseJSON(row.payload));if(actor.role==='designer'&&payload.sortOrder!==previous.sortOrder)throw failure(403,'FORBIDDEN','无权调整方案排序');await resources(tx,payload,actor,previous);if(JSON.stringify(previous)!==JSON.stringify(payload)){increment(row);await workRefs(tx,'draft',target,payload);await tx.query('UPDATE design_plan_drafts SET payload=?,version=version+1,updated_by=? WHERE id=?',[JSON.stringify(payload),actor.id,target]);await audit(tx,req,actor,'design.draft.update','design_plan_drafts',target,{fields:Object.keys(payload)});}const [fresh]=await tx.query('SELECT * FROM design_plan_drafts WHERE id=?',[target]);return draftDTO(tx,fresh,actor);});res.set('ETag',etag(data,'drafts'));ok(res,data);
 });
 router.post('/admin/designer/plans/:id/edit',...guard(DESIGNER_ROLES,true),async(req,res)=>{
  keys(req.body,[]);keys(req.query,[]);const target=id(req.params.id),wanted=version(req,target,'drafts');
  const data=await change(req,DESIGNER_ROLES,async(tx,actor)=>{const row=await draftLocked(tx,target,actor);check(row,wanted);if(row.state!=='published')throw conflict('仅已发布稿需要开始新的修改');const plan=await planLocked(tx,row);if(!plan||plan.state!=='normal')throw conflict('正式方案当前不可编辑，请联系管理员');increment(row);const payload=await planPayload(tx,plan);await workRefs(tx,'draft',target,payload);await tx.query("UPDATE design_plan_drafts SET state='draft',payload=?,base_plan_version=?,version=version+1,updated_by=? WHERE id=?",[JSON.stringify(payload),plan.version,actor.id,target]);await audit(tx,req,actor,'design.draft.begin_edit','design_plan_drafts',target,{planId:String(plan.id),baseVersion:Number(plan.version)});const [fresh]=await tx.query('SELECT * FROM design_plan_drafts WHERE id=?',[target]);return draftDTO(tx,fresh,actor);});res.set('ETag',etag(data,'drafts'));ok(res,data);
 });
 router.post('/admin/designer/plans/:id/rebase',...guard(DESIGNER_ROLES,true),async(req,res)=>{
  keys(req.query,[]);keys(req.body,['planVersion']);const planVersion=integer(req.body.planVersion,1,maxVersion),target=id(req.params.id),wanted=version(req,target,'drafts');
  const data=await change(req,DESIGNER_ROLES,async(tx,actor)=>{const row=await draftLocked(tx,target,actor);check(row,wanted);if(!editable.has(row.state))throw conflict('仅可编辑稿件可以更新基线');const plan=await planLocked(tx,row);if(!plan||plan.state!=='normal')throw conflict('正式方案当前不可用');checkVersion(plan,planVersion);if(Number(row.base_plan_version)!==planVersion){increment(row);await tx.query('UPDATE design_plan_drafts SET base_plan_version=?,version=version+1,updated_by=? WHERE id=?',[planVersion,actor.id,target]);await audit(tx,req,actor,'design.draft.rebase','design_plan_drafts',target,{planId:String(plan.id),fromVersion:Number(row.base_plan_version),toVersion:planVersion});}const [fresh]=await tx.query('SELECT * FROM design_plan_drafts WHERE id=?',[target]);return draftDTO(tx,fresh,actor);});res.set('ETag',etag(data,'drafts'));ok(res,data);
 });
 // 显式发布一份已保存的本人作品；旧submit客户端也不再产生新的待审稿。
 router.post(['/admin/designer/plans/:id/publish','/admin/designer/plans/:id/submit'],...guard(DESIGNER_ROLES,true),async(req,res)=>{
  keys(req.body,[]);keys(req.query,[]);const target=id(req.params.id),wanted=version(req,target,'drafts'),affected={};
  const data=await change(req,DESIGNER_ROLES,async(tx,actor)=>{
   let draft=await draftLocked(tx,target,actor);
   // 只复用本轮已发布的收据；过往发布版本不能覆盖新修改，也不能重复建立正式方案。
   const [latest]=await tx.query('SELECT * FROM design_plan_submissions WHERE draft_id=? ORDER BY id DESC LIMIT 1 FOR UPDATE',[target]);
   if(draft.state==='published'&&latest?.state==='approved'&&Number(draft.version)===Number(latest.draft_version)+2&&[Number(draft.version),Number(latest.draft_version),Number(latest.draft_version)+1].includes(wanted)){
    const plan=await planLocked(tx,draft);if(!plan||plan.state!=='normal')throw conflict('正式方案当前不可发布');
    return {draft:await draftDTO(tx,draft,actor),submissionId:String(latest.id)};
   }
   check(draft,wanted);let review;
   if(draft.state==='submitted'){
    if(!latest||latest.state!=='pending')throw conflict('历史提交状态未确认，请重新读取');review=latest;
   }else{
    if(!editable.has(draft.state))throw conflict('当前方案不能发布，请先开始修改');
    // 原子内经过提交状态，保留不可变发布快照，不需要管理员决定。
    if(Number(draft.version)>maxVersion-2)throw conflict('版本已达上限');
    const payload=normalizeDesignPayload(parseJSON(draft.payload),{complete:true});
    await tx.query('INSERT INTO design_plan_submissions(draft_id,draft_version,base_plan_version,owner_account_id,submitted_by,snapshot,snapshot_hash) VALUES (?,?,?,?,?,?,?)',[target,draft.version,draft.base_plan_version,draft.owner_account_id,actor.id,JSON.stringify(payload),digest(payload)]);
    [review]=await tx.query('SELECT * FROM design_plan_submissions WHERE id=LAST_INSERT_ID()');
    await tx.query("UPDATE design_plan_drafts SET state='submitted',version=version+1,updated_by=? WHERE id=?",[actor.id,target]);
    [draft]=await tx.query('SELECT * FROM design_plan_drafts WHERE id=?',[target]);
   }
   // 同一顺序锁定正式内容/资源；只在所有校验成功后建立快照引用及公开引用。
   await applyPublication(tx,req,actor,draft,review,Number(review.version),affected,'design.work.publish');
   await workRefs(tx,'submission',String(review.id),normalizeDesignPayload(parseJSON(review.snapshot)));
   const [fresh]=await tx.query('SELECT * FROM design_plan_drafts WHERE id=?',[target]);
   return {draft:await draftDTO(tx,fresh,actor),submissionId:String(review.id)};
  });
  if(affected.plan){auth.media?.revokeOwner('plans',affected.plan);auth.media?.revokeMedia(affected.media);try{auth.esaCache?.notify();}catch{/* 扫描补偿，不影响已提交发布 */}}
  res.set('ETag',etag(data.draft,'drafts'));
  ok(res,req.path.endsWith('/submit')?{draftId:target,submissionId:data.submissionId,state:data.draft.state,version:data.draft.version}:data.draft);
 });
 router.get('/admin/design-reviews',...guard(M),async(req,res)=>{
  keys(req.query,['q','state','page','pageSize']);const {page,pageSize}=pagination(req.query);
  const data=await database.transaction(async tx=>{await actorRead(tx,req,M);const where=[],params=[];if(own(req.query,'state')){if(!['pending','returned','approved'].includes(req.query.state))throw invalid();where.push('state=?');params.push(req.query.state);}if(own(req.query,'q')){where.push("JSON_UNQUOTE(JSON_EXTRACT(snapshot,'$.title')) LIKE ? ESCAPE '!'");params.push(like(text(req.query.q,100)));}const clause=where.length?' WHERE '+where.join(' AND '):'',[count]=await tx.query('SELECT COUNT(*) AS total FROM design_plan_submissions'+clause,params),rows=await tx.query('SELECT * FROM design_plan_submissions'+clause+' ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?',[...params,pageSize,(page-1)*pageSize]),items=[];for(const row of rows)items.push(await reviewDTO(tx,row,false));return {items,total:Number(count.total),page,pageSize};});ok(res,data);
 });
 router.get('/admin/design-reviews/:id',...guard(),async(req,res)=>{
  keys(req.query,[]);const target=id(req.params.id);const data=await database.transaction(async tx=>{const actor=await actorRead(tx,req),[row]=await tx.query('SELECT * FROM design_plan_submissions WHERE id=?',[target]);if(!row)throw missing();belongs(actor,row);return reviewDTO(tx,row);});res.set('ETag',etag(data,'reviews'));ok(res,data);
 });
 router.post('/admin/design-reviews/:id/return',...guard(M,true),async(req,res)=>{
  keys(req.query,[]);keys(req.body,['reason']);const reason=text(req.body.reason,1000);if(/[\p{Cc}\p{Cf}]/u.test(reason))throw invalid();const target=id(req.params.id),wanted=version(req,target,'reviews');
  const data=await change(req,M,async(tx,actor)=>{const {draft,review}=await reviewLocked(tx,target,actor);check(review,wanted);if(review.state!=='pending'||draft.state!=='submitted')throw conflict('当前提交已处理，不能再次退回');increment(review);increment(draft);await tx.query("UPDATE design_plan_submissions SET state='returned',version=version+1,reviewed_by=?,reviewed_at=UTC_TIMESTAMP(3),return_reason=? WHERE id=?",[actor.id,reason,target]);await tx.query("UPDATE design_plan_drafts SET state='returned',version=version+1,updated_by=? WHERE id=?",[actor.id,draft.id]);await audit(tx,req,actor,'design.review.return','design_plan_submissions',target,{draftId:String(draft.id)});const [fresh]=await tx.query('SELECT * FROM design_plan_submissions WHERE id=?',[target]);return reviewDTO(tx,fresh);});res.set('ETag',etag(data,'reviews'));ok(res,data);
 });
 async function applyPublication(tx,req,actor,draft,review,wanted,affected,action='design.review.approve'){
   const target=String(review.id);
   if(review.state==='approved'&&[Number(review.version),Number(review.version)-1].includes(wanted))return reviewDTO(tx,review);
   check(review,wanted);if(review.state!=='pending'||draft.state!=='submitted'||Number(draft.version)!==Number(review.draft_version)+1||!sameOwner(draft.owner_account_id,review.owner_account_id))throw conflict('稿件状态或提交版本不一致，停止发布');
   increment(review);increment(draft);await validOwner(tx,review.owner_account_id);
   const payload=normalizeDesignPayload(parseJSON(review.snapshot),{complete:true});if(!digest(payload).equals(Buffer.from(review.snapshot_hash)))throw conflict('提交快照校验失败，停止发布');
   let plan=await planLocked(tx,draft);if(plan&&(plan.state!=='normal'||Number(plan.version)!==Number(review.base_plan_version)))throw failure(412,'VERSION_CONFLICT','正式方案已变化，未覆盖当前内容');if(plan)increment(plan);
   if(plan)await auth.esaCache?.beginPublicMutation?.(tx,{planId:String(plan.id)});
   // 旧公开集合也锁住，和替换/删除资源保持同一顺序。
   let previous=null;
   if(plan){const oldMedia=await tx.query('SELECT media_id,sort_order FROM media_refs WHERE plan_id=?',[plan.id]),oldMaterials=await tx.query('SELECT material_id,sort_order FROM plan_materials WHERE plan_id=?',[plan.id]),oldTags=await tx.query('SELECT tag_id FROM content_tags WHERE plan_id=?',[plan.id]);previous={...blank(),media:oldMedia.map(x=>({id:String(x.media_id),sortOrder:x.sort_order})),materials:oldMaterials.map(x=>({materialId:String(x.material_id),sortOrder:x.sort_order})),tagIds:oldTags.map(x=>String(x.tag_id))};}
   await resources(tx,payload,actor,previous,{complete:true});
   if(!plan){const [order]=await tx.query("SELECT MIN(sort_order) AS min_order FROM design_plans WHERE state<>'deleted'"),topOrder=Number(order?.min_order??0)-1;await tx.query('INSERT INTO design_plans(title,description,public_description,area,address,sort_order,owner_account_id,designer_name,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?,?,?)',[payload.title,payload.description,payload.publicDescription,payload.area,payload.address,topOrder,review.owner_account_id,payload.designerName,actor.id,actor.id]);[plan]=await tx.query('SELECT * FROM design_plans WHERE id=LAST_INSERT_ID()');}
   else await tx.query('UPDATE design_plans SET title=?,description=?,public_description=?,area=?,address=?,sort_order=?,designer_name=?,version=version+1,updated_by=? WHERE id=?',[payload.title,payload.description,payload.publicDescription,payload.area,payload.address,payload.sortOrder,payload.designerName,actor.id,plan.id]);
   await replaceMedia(tx,'plans',String(plan.id),payload,actor,{approvedWorkflow:true});
   await tx.query('DELETE FROM plan_materials WHERE plan_id=?',[plan.id]);for(const item of payload.materials)await tx.query('INSERT INTO plan_materials(plan_id,material_id,sort_order) VALUES (?,?,?)',[plan.id,item.materialId,item.sortOrder]);
   await tx.query('DELETE FROM content_tags WHERE plan_id=?',[plan.id]);for(const tagId of payload.tagIds)await tx.query('INSERT INTO content_tags(plan_id,tag_id) VALUES (?,?)',[plan.id,tagId]);
   const [published]=await tx.query('SELECT id,version FROM design_plans WHERE id=?',[plan.id]);
   await tx.query("UPDATE design_plan_drafts SET state='published',plan_id=?,base_plan_version=?,version=version+1,updated_by=? WHERE id=?",[published.id,published.version,actor.id,draft.id]);
   await tx.query("UPDATE design_plan_submissions SET state='approved',version=version+1,reviewed_by=?,reviewed_at=UTC_TIMESTAMP(3),published_plan_id=?,published_plan_version=? WHERE id=?",[actor.id,published.id,published.version,target]);
   await audit(tx,req,actor,action,'design_plan_submissions',target,{draftId:String(draft.id),planId:String(published.id),publishedVersion:Number(published.version),snapshotHash:digest(payload).toString('hex')});
   affected.plan=String(published.id);affected.media=[...new Set([...payload.media.map(x=>x.id),...(previous?.media.map(x=>x.id)||[])])];
   const [fresh]=await tx.query('SELECT * FROM design_plan_submissions WHERE id=?',[target]);return reviewDTO(tx,fresh);
 }
 router.post('/admin/design-reviews/:id/approve',...guard(M,true),async(req,res)=>{
  keys(req.query,[]);keys(req.body,[]);const target=id(req.params.id),wanted=version(req,target,'reviews');let affectedMedia=[],affectedPlan;
  const data=await change(req,M,async(tx,actor)=>{
   const {draft,review}=await reviewLocked(tx,target,actor);const affected={};const result=await applyPublication(tx,req,actor,draft,review,wanted,affected);affectedPlan=affected.plan;affectedMedia=affected.media||[];return result;
  });if(affectedPlan){auth.media?.revokeOwner('plans',affectedPlan);auth.media?.revokeMedia(affectedMedia);try{auth.esaCache?.notify();}catch{/* 已提交审核发布不依赖云任务，周期扫描补偿 */}}res.set('ETag',etag(data,'reviews'));ok(res,data);
 });
 router.use((error,_req,_res,next)=>next(mapped(error)));
 return router;
}
