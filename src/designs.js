import {loadContentBatch} from './content-batch.js';
import {Router} from 'express';
import {W,M,invalid,conflict,missing,failure,own,keys,id,text,integer,ids,like,stamp,expected,checkVersion,mapped,contentType,createContentTools} from './content-common.js';
import {materialDTO} from './materials.js';
import {contentMediaDTO,parseMediaBody,replaceMedia} from './media.js';
import {requirePlanAccess,publicPlanSQL} from './plan-access.js';
import {labelNames,resolveContentLabels} from './content-labels.js';

 async function linkedMaterials(tx,planId,admin,watermark,parameterService){
  const links=await tx.query('SELECT material_id,sort_order FROM plan_materials WHERE plan_id=? ORDER BY sort_order,material_id',[planId]);
  const rows=links.length?await tx.query('SELECT * FROM materials WHERE id IN (?)',[links.map(link=>String(link.material_id))]):[],byId=new Map(rows.map(row=>[String(row.id),row]));
  const batch=await loadContentBatch(tx,'materials',rows.filter(row=>row.state==='normal'),admin);
  await parameterService?.load(tx,rows.filter(r=>r.state==='normal').map(r=>r.id));
  const items=[];
  for(const link of links){
   const m=byId.get(String(link.material_id));
   if(m?.state==='normal'){
    const material=await materialDTO(tx,m,admin,batch,watermark,parameterService);
    if(admin)for(const media of material.media||[])media.adminPreviewUrl='/api/v1/admin/contents/plans/'+planId+'/materials/'+m.id+'/media/'+media.id+'/preview';
    items.push({materialId:String(link.material_id),sortOrder:link.sort_order,material,...(admin?{available:true}:{})});
   }
   else if(admin)items.push({materialId:String(link.material_id),sortOrder:link.sort_order,available:false,state:m?.state??'unavailable'});
  }
  return items;
 }
export async function designDTO(tx,type,row,admin=false,detail=false,authorized=false,completeView=false,batch,watermark=null,versionedOriginal=false,parameterService=null){
  const {column}=contentType(type);
  const publicFull=type==='plans'&&detail&&!admin&&!authorized&&completeView;
  const tags=batch?(batch.tags.get(String(row.id))??[]):await tx.query('SELECT t.id,t.kind,t.name,t.enabled FROM content_tags ct JOIN tags t ON t.id=ct.tag_id WHERE ct.'+column+'=?'+(admin?'':' AND t.enabled=1')+' ORDER BY t.sort_order,t.id',[row.id]);
  const mediaDTO=await contentMediaDTO(tx,type,row.id,admin||authorized||publicFull,batch?(batch.media.get(String(row.id))??[]):undefined,publicFull,publicFull?Number(row.version):null,watermark);
  // URL 合同只改变表现形式，不参与 publicFull/权限判定；无能力声明的旧包继续使用旧字段。
  if(publicFull)for(const media of mediaDTO.media)if(media.kind==='image'&&media.originalUrl?.includes('&public=1&v=')){
   media.publicOriginalUrl=media.originalUrl;
   if(!versionedOriginal)media.originalUrl=media.url+'&size=original';
  }
  if(admin&&type==='plans')for(const media of mediaDTO.media)media.adminPreviewUrl='/api/v1/admin/contents/plans/'+row.id+'/media/'+media.id+'/preview';
  let mediaComplete;
  if(type==='plans'&&detail&&admin){
   const [count]=await tx.query('SELECT COUNT(*) AS total FROM media_refs WHERE plan_id=?',[row.id]);
   mediaComplete=Number(count.total)===mediaDTO.media.length;
  }
  return {id:String(row.id),type,title:row.title,description:type==='plans'&&!admin&&!authorized&&!publicFull?(row.public_description??''):row.description,state:row.state,sortOrder:row.sort_order,version:row.version,
   ...(type==='plans'?{designerName:row.designer_name??null,area:row.area??null,address:row.address??null,accessMode:publicFull?'public-full':admin||authorized?'full':'public',...(admin?{ownerAccountId:row.owner_account_id==null?null:String(row.owner_account_id),publicDescription:row.public_description??''}:{})}:{}),
   tags:tags.map(t=>({id:String(t.id),kind:t.kind,name:t.name,...(admin?{enabled:Boolean(t.enabled)}:{})})),...mediaDTO,
   ...(type==='plans'&&detail?{materials:await linkedMaterials(tx,row.id,admin,watermark,parameterService)}:{}),
   ...(mediaComplete===undefined?{}:{mediaComplete}),
   ...(admin?{createdBy:String(row.created_by),updatedBy:String(row.updated_by),createdAt:row.created_at,updatedAt:row.updated_at}:{})};
 }

// 仅两个已确认类型；表名、关联列来自服务器固定映射，路由不接收任意SQL标识符。
export function createDesigns(config,database,auth){
 const router=Router(),tools=createContentTools(config,database,auth);
 const miniGuard=auth.requireMini||auth.requireIdentity({channel:'mini',roles:['customer']});
 const {guard,ok,audit,write,pagination}=tools;
 const kinds=['label','scene','style'];
 async function locked(tx,type,target){const {table}=contentType(type);const [row]=await tx.query('SELECT * FROM '+table+' WHERE id=? FOR UPDATE',[target]);if(!row)throw missing();return row;}
 const dto=(tx,type,row,admin=false,detail=false,authorized=false,completeView=false,batch,versionedOriginal=false)=>designDTO(tx,type,row,admin,detail,authorized,completeView,batch,auth.watermark,versionedOriginal,auth.materialParameters);
 router.get('/contents/plans/:id/full',miniGuard,async(req,res)=>{
  keys(req.query,[]);const target=id(req.params.id);
  const data=await database.transaction(async tx=>{await requirePlanAccess(tx,auth,req,target);const [row]=await tx.query("SELECT * FROM design_plans WHERE id=? AND state='normal' FOR SHARE",[target]);if(!row)throw missing();return dto(tx,'plans',row,false,true,true);});res.set({'Cache-Control':'private, no-store','Vary':'Authorization, Cookie'});ok(res,data);
 });
 router.get('/me/plans/:id/access',miniGuard,async(req,res)=>{
  keys(req.query,[]);const target=id(req.params.id);
  const data=await database.transaction(async tx=>{const actor=await auth.recheckCustomer(tx,req);const [p]=await tx.query("SELECT title FROM design_plans WHERE id=? AND state='normal'",[target]);if(!p)throw missing();const [grant]=actor.role==='customer'?await tx.query('SELECT account_id FROM customer_design_access WHERE account_id=? AND enabled=1',[actor.id]):[];return {scope:'all_plans',planId:target,title:p.title,accountCode:actor.account_code,authorized:actor.role!=='customer'||!!grant};});res.set({'Cache-Control':'private, no-store','Vary':'Authorization'});ok(res,data);
 });
 // 客户级授权覆盖全部正常方案（包括今后新增方案），与方案内容版本互不干扰。
 const accessStamp=(a,g)=>'"design-access-'+a.id+'-v'+(g?.version??0)+'"';
 router.get('/admin/design-access',guard(M),async(req,res)=>{
  keys(req.query,['accountCode','page','pageSize']);const {page,pageSize}=pagination(req.query);
  const data=await database.transaction(async tx=>{await auth.recheckWeb(tx,req,M);
   if(own(req.query,'accountCode')){if(!/^\d{6}$/.test(req.query.accountCode))throw invalid();const [a]=await tx.query("SELECT id,account_code,status FROM accounts WHERE account_code=? AND role='customer' FOR SHARE",[req.query.accountCode]);if(!a)throw missing();const [g]=await tx.query('SELECT enabled,version FROM customer_design_access WHERE account_id=? FOR SHARE',[a.id]);res.set('ETag',accessStamp(a,g));return {scope:'all_plans',customer:{accountCode:a.account_code,status:a.status},authorized:!!g?.enabled};}
   const [count]=await tx.query('SELECT COUNT(*) n FROM customer_design_access WHERE enabled=1');const rows=await tx.query('SELECT a.account_code,g.granted_at FROM customer_design_access g JOIN accounts a ON a.id=g.account_id WHERE g.enabled=1 ORDER BY a.account_code LIMIT ? OFFSET ?',[pageSize,(page-1)*pageSize]);return {scope:'all_plans',items:rows.map(r=>({accountCode:r.account_code,grantedAt:r.granted_at})),total:Number(count.n),page,pageSize};});res.set('Cache-Control','private, no-store');ok(res,data);
 });
 router.put('/admin/design-access',guard(M,true),async(req,res)=>{
  keys(req.body,['accountCode','authorized']);if(!/^\d{6}$/.test(req.body.accountCode)||typeof req.body.authorized!=='boolean')throw invalid();if(!req.get('if-match'))throw failure(428,'PRECONDITION_REQUIRED','请先读取客户授权状态');
  const result=await write(req,M,'designs.access.change','accounts',null,async(tx,actor)=>{
   const [a]=await tx.query("SELECT id,status FROM accounts WHERE account_code=? AND role='customer' FOR UPDATE",[req.body.accountCode]);if(!a||a.status!=='active')throw missing();const [g]=await tx.query('SELECT enabled,version FROM customer_design_access WHERE account_id=? FOR UPDATE',[a.id]);
   if(req.get('if-match')!==accessStamp(a,g))throw failure(412,'VERSION_CONFLICT','客户授权状态已变化，请重新查找');
   let version=Number(g?.version??0);if(Boolean(g?.enabled)!==req.body.authorized){if(version===4294967295)throw conflict('授权版本已达上限');version++;
    await tx.query('INSERT INTO customer_design_access(account_id,enabled,version,granted_by) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE enabled=VALUES(enabled),version=VALUES(version),granted_by=VALUES(granted_by),granted_at=UTC_TIMESTAMP(3)',[a.id,req.body.authorized?1:0,version,actor.id]);
    await tx.query('UPDATE accounts SET can_view_designs=? WHERE id=?',[req.body.authorized?1:0,a.id]);
    await audit(tx,req,actor,'designs.access.change','accounts',String(a.id),{scope:'all_plans',authorized:req.body.authorized});
   }return {accountId:String(a.id),data:{scope:'all_plans',accountCode:req.body.accountCode,authorized:req.body.authorized},etag:accessStamp(a,{version})};
  });auth.media?.revokeCustomer(result.accountId);res.set({'ETag':result.etag,'Cache-Control':'private, no-store'});ok(res,result.data);
 });
 function designerName(value){if(value===null)return null;if(typeof value!=='string'||/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value)||[...value.trim()].length>40)throw failure(422,'INVALID_DESIGNER_NAME','设计师署名须为最多40字符的单行文字');return value.trim()||null;}
 function body(input,creating,type){
  keys(input,['title','description','sortOrder','tagIds','tagNames','sceneNames','styleNames','media','coverMediaId',...(type==='plans'?['publicDescription','materials','area','address','designerName']:[])]);if(!Object.keys(input).length)throw invalid();
  const value={};if(own(input,'title'))value.title=text(input.title,160);
  if(own(input,'description'))value.description=text(input.description,12000,true);
  if(type==='plans'){if(own(input,'area'))value.area=text(input.area,80,true);if(own(input,'address'))value.address=text(input.address,200,true);if(own(input,'designerName'))value.designerName=designerName(input.designerName);}
  if(own(input,'sortOrder'))value.sortOrder=integer(input.sortOrder);
  if(own(input,'tagIds'))value.tagIds=ids(input.tagIds);
  if(own(input,'tagNames'))value.tagNames=labelNames(input.tagNames);
  for(const field of ['sceneNames','styleNames'])if(own(input,field))value[field]=labelNames(input[field]);
  parseMediaBody(input,value);
  if(type!=='plans'&&value.media)value.media=value.media.map(({id:mediaId,sortOrder})=>({id:mediaId,sortOrder}));
  if(own(input,'publicDescription'))value.publicDescription=text(input.publicDescription,1000,true);
  if(own(input,'materials'))value.materials=parseMaterials(input.materials);
  if(creating&&!value.title)throw invalid();return value;
 }
 function parseMaterials(items){
  if(!Array.isArray(items)||items.length>100)throw invalid();
  const desired=new Map();for(const item of items){keys(item,['materialId','sortOrder']);const materialId=id(item.materialId),order=integer(item.sortOrder);if(desired.has(materialId))throw invalid();desired.set(materialId,order);}return desired;
 }
 async function changeMaterials(tx,target,desired){
  const old=await tx.query('SELECT material_id,sort_order FROM plan_materials WHERE plan_id=? ORDER BY material_id FOR UPDATE',[target]),previous=new Map(old.map(r=>[String(r.material_id),r.sort_order]));
  const sorted=[...desired].sort((a,b)=>BigInt(a[0])<BigInt(b[0])?-1:1);
  for(const [materialId] of sorted){const [m]=await tx.query('SELECT id,state FROM materials WHERE id=? FOR UPDATE',[materialId]);if(!m)throw failure(422,'INVALID_MATERIAL','关联材料不存在');if(!previous.has(materialId)&&m.state!=='normal')throw conflict('新增关联仅允许正常材料');}
  const removed=[...previous.keys()].filter(k=>!desired.has(k)),added=sorted.filter(([k])=>!previous.has(k)),changed=sorted.filter(([k,v])=>previous.has(k)&&previous.get(k)!==v);
  for(const materialId of removed)await tx.query('DELETE FROM plan_materials WHERE plan_id=? AND material_id=?',[target,materialId]);
  for(const [materialId,order] of changed)await tx.query('UPDATE plan_materials SET sort_order=? WHERE plan_id=? AND material_id=?',[order,target,materialId]);
  for(const [materialId,order] of added)await tx.query('INSERT INTO plan_materials(plan_id,material_id,sort_order) VALUES (?,?,?)',[target,materialId,order]);
  return !!(removed.length||added.length||changed.length);
 }
 async function tagChange(tx,type,target,input,old=null){
  const {column}=contentType(type);
  if(!own(input,'tagIds'))return false;
  const previous=old?(await tx.query('SELECT tag_id FROM content_tags WHERE '+column+'=? ORDER BY tag_id',[target])).map(t=>String(t.tag_id)):[];
  for(const tagId of input.tagIds){const [tag]=await tx.query('SELECT * FROM tags WHERE id=? FOR UPDATE',[tagId]);if(!tag||!kinds.includes(tag.kind)||(!tag.enabled&&!previous.includes(tagId)))throw failure(422,'INVALID_TAG','只能新增有效的普通、场景或风格标签');}
  if(JSON.stringify(previous)===JSON.stringify(input.tagIds))return false;
  for(const oldId of previous)if(!input.tagIds.includes(oldId))await tx.query('DELETE FROM content_tags WHERE '+column+'=? AND tag_id=?',[target,oldId]);
  for(const newId of input.tagIds)if(!previous.includes(newId))await tx.query('INSERT INTO content_tags('+column+',tag_id) VALUES (?,?)',[target,newId]);
  return true;
 }
 router.get('/catalog',async(req,res)=>{
  keys(req.query,['scope']);if(!['plans','cases'].includes(req.query.scope))throw missing();
  const rows=await database.query('SELECT id,kind,name FROM tags WHERE enabled=1 ORDER BY sort_order,id LIMIT 1001');
  if(rows.length>1000)throw failure(413,'CATALOG_TOO_LARGE','标签数量超出单次目录上限');
  const select=kind=>rows.filter(r=>r.kind===kind).map(r=>({id:String(r.id),kind:r.kind,name:r.name}));
  // 区域词条同步全部启用的区域标签，便于灵感页始终展示筛选入口；无图片使用时筛选结果为空。
  const areas=req.query.scope==='plans'?select('area'):[];
  ok(res,{tags:select('label'),scenes:select('scene'),styles:select('style'),areas});
 });
 // 灵感页图片流：按效果图输出公开方案图片，可按图片区域标签筛选；排序与方案总览一致。
 router.get('/contents/plan-images',async(req,res)=>{
  keys(req.query,['q','areaId','page','pageSize']);const {page,pageSize}=pagination(req.query);
  const where=["f.kind='image'","f.state='ready'","f.purpose='business'",publicPlanSQL('p')],params=[];
  if(own(req.query,'areaId')){
   where.push("r.area_tag_id=? AND EXISTS(SELECT 1 FROM tags at WHERE at.id=r.area_tag_id AND at.kind='area' AND at.enabled=1)");params.push(id(req.query.areaId));
  }
  if(own(req.query,'q')){
   const q=like(text(req.query.q,100)),parts=['p.title','p.public_description','p.address','p.area','p.designer_name'].map(field=>field+" LIKE ? ESCAPE '!'");for(let i=0;i<5;i++)params.push(q);
   parts.push("EXISTS(SELECT 1 FROM content_tags sq JOIN tags st ON st.id=sq.tag_id WHERE sq.plan_id=p.id AND st.name LIKE ? ESCAPE '!' AND st.enabled=1)");
   parts.push("EXISTS(SELECT 1 FROM plan_materials spm JOIN materials sm ON sm.id=spm.material_id WHERE spm.plan_id=p.id AND sm.title LIKE ? ESCAPE '!' AND sm.state='normal')");
   parts.push("EXISTS(SELECT 1 FROM media_refs sr JOIN tags sat ON sat.id=sr.area_tag_id WHERE sr.plan_id=p.id AND sat.name LIKE ? ESCAPE '!' AND sat.enabled=1)");
   params.push(q,q,q);where.push('('+parts.join(' OR ')+')');
  }
  const clause=where.join(' AND ');
  const data=await database.transaction(async tx=>{
   const [count]=await tx.query('SELECT COUNT(*) AS n FROM media_refs r JOIN design_plans p ON p.id=r.plan_id JOIN media_files f ON f.id=r.media_id WHERE '+clause,params);
   const rows=await tx.query("SELECT p.id AS plan_id,p.title,p.area,p.address,p.designer_name,p.version,r.media_id,r.sort_order,r.area_tag_id,t.name AS area_name FROM media_refs r JOIN design_plans p ON p.id=r.plan_id JOIN media_files f ON f.id=r.media_id LEFT JOIN tags t ON t.id=r.area_tag_id AND t.kind='area' AND t.enabled=1 WHERE "+clause+' ORDER BY p.sort_order,p.id,r.sort_order,r.id LIMIT ? OFFSET ?',[...params,pageSize,(page-1)*pageSize]);
   const planIds=[...new Set(rows.map(r=>String(r.plan_id)))],styles=new Map();
   if(planIds.length){
    const styleRows=await tx.query("SELECT ct.plan_id,t.id,t.kind,t.name FROM content_tags ct JOIN tags t ON t.id=ct.tag_id WHERE ct.plan_id IN (?) AND t.kind='style' AND t.enabled=1 ORDER BY t.sort_order,t.id",[planIds]);
    for(const s of styleRows){const key=String(s.plan_id);if(!styles.has(key))styles.set(key,[]);styles.get(key).push({id:String(s.id),kind:s.kind,name:s.name});}
   }
   const items=rows.map(r=>{const planId=String(r.plan_id),mediaId=String(r.media_id);return {mediaId,planId,planVersion:Number(r.version),version:Number(r.version),title:r.title,area:r.area??null,address:r.address??null,designerName:r.designer_name??null,sortOrder:r.sort_order,areaTag:r.area_tag_id!=null&&r.area_name?{id:String(r.area_tag_id),kind:'area',name:r.area_name}:null,styles:styles.get(planId)||[],url:'/api/v1/media/'+mediaId+'/content?ownerType=plan&ownerId='+planId};});
   return {items,page,pageSize,total:Number(count.n)};
  });
  ok(res,data);
 });
 for(const type of ['plans','cases']){
  const {table,column}=contentType(type),publicPath='/contents/'+type,adminPath='/admin/contents/'+type;
  async function list(req,res,admin){
   keys(req.query,['q','page','pageSize','tagIds','sceneId','styleId',...(admin?['state']:[]),...(type==='plans'&&!admin?['areaId']:[])]);
   const {page,pageSize}=pagination(req.query),where=[],params=[];
   if(admin){if(own(req.query,'state')){if(!['normal','archived',...(type==='plans'?['deleted']:[])].includes(req.query.state))throw invalid();where.push('c.state=?');params.push(req.query.state);}else where.push("c.state IN ('normal','archived')");}else where.push(type==='plans'?publicPlanSQL('c'):"c.state='normal'");
   if(own(req.query,'q')){
    const q=like(text(req.query.q,100)),fields=['c.title'];
    if(type==='plans')fields.push(admin?'c.description':'c.public_description','c.address','c.area','c.designer_name');
    else fields.push('c.description');
    const parts=fields.map(field=>field+" LIKE ? ESCAPE '!'");for(let i=0;i<fields.length;i++)params.push(q);
    parts.push("EXISTS(SELECT 1 FROM content_tags sq JOIN tags st ON st.id=sq.tag_id WHERE sq."+column+"=c.id AND st.name LIKE ? ESCAPE '!'"+(!admin?' AND st.enabled=1':'')+')');params.push(q);
    if(type==='plans'){parts.push("EXISTS(SELECT 1 FROM plan_materials spm JOIN materials sm ON sm.id=spm.material_id WHERE spm.plan_id=c.id AND sm.title LIKE ? ESCAPE '!'"+(!admin?" AND sm.state='normal'":"")+')');params.push(q);}
    where.push('('+parts.join(' OR ')+')');
   }
   const filter=(tagId,kind)=>{where.push('EXISTS(SELECT 1 FROM content_tags ct JOIN tags t ON t.id=ct.tag_id WHERE ct.'+column+"=c.id AND t.id=? AND t.kind=? AND t.enabled=1)");params.push(tagId,kind);};
   if(own(req.query,'tagIds')){if(typeof req.query.tagIds!=='string')throw invalid();const chosen=ids(req.query.tagIds.split(','));if(!chosen.length)throw invalid();for(const tagId of chosen)filter(tagId,'label');}
   for(const [key,kind] of [['sceneId','scene'],['styleId','style']])if(own(req.query,key))filter(id(req.query[key]),kind);
   // 灵感页按区域筛方案：方案下任一有效效果图标注了所选启用区域即命中（每张图仍可单独标注区域）。
   if(type==='plans'&&!admin&&own(req.query,'areaId')){
    where.push("EXISTS(SELECT 1 FROM media_refs mr JOIN media_files mf ON mf.id=mr.media_id JOIN tags ar ON ar.id=mr.area_tag_id WHERE mr.plan_id=c.id AND mr.area_tag_id=? AND mf.kind='image' AND mf.state='ready' AND mf.purpose='business' AND ar.kind='area' AND ar.enabled=1)");
    params.push(id(req.query.areaId));
   }
   const data=await database.transaction(async tx=>{if(admin){const actor=await auth.recheckWeb(tx,req,type==='plans'?[...W,'designer']:W);if(actor.role==='designer'&&config.designerWorkflowEnabled!==true)throw failure(503,'DESIGNER_WORKFLOW_DISABLED','设计师工作台暂未开放');if(req.query.state==='deleted'&&!M.includes(actor.role))throw failure(403,'FORBIDDEN','无权查看留档');}
    // 公开方案与后台统一按手动 sort_order 排序：后台「移到最前」调整后公开端即时跟随。
    // 新建方案默认 sort_order 最小置顶；历史数据已按原公开顺序对齐。
    const source=table+' c';
    const order='c.sort_order,c.id';
    const clause=where.join(' AND '),[count]=await tx.query('SELECT COUNT(*) AS n FROM '+source+' WHERE '+clause,params),rows=await tx.query('SELECT c.* FROM '+source+' WHERE '+clause+' ORDER BY '+order+' LIMIT ? OFFSET ?',[...params,pageSize,(page-1)*pageSize]);const batch=await loadContentBatch(tx,type,rows,admin);const items=[];for(const row of rows)items.push(await dto(tx,type,row,admin,false,false,false,batch));return {items,page,pageSize,total:Number(count.n)};});if(admin)res.set('Cache-Control','private, no-store');ok(res,data);
  }
  async function detail(req,res,admin){
   keys(req.query,!admin&&type==='plans'?['view']:[]);const target=id(req.params.id);
   const completeView=own(req.query,'view');if(completeView&&req.query.view!=='complete')throw invalid();
   const versionedOriginal=!admin&&type==='plans'&&completeView&&req.get('X-MMJ-Media-Contract')==='versioned-original-v1';
   const data=await database.transaction(async tx=>{let actor;if(admin){actor=await auth.recheckWeb(tx,req,type==='plans'?[...W,'designer']:W);if(actor.role==='designer'&&config.designerWorkflowEnabled!==true)throw failure(503,'DESIGNER_WORKFLOW_DISABLED','设计师工作台暂未开放');}const [row]=await tx.query('SELECT c.* FROM '+table+' c WHERE c.id=? AND '+(admin?type==='plans'&&M.includes(actor.role)?"c.state IN ('normal','archived','deleted')":"c.state IN ('normal','archived')":type==='plans'?publicPlanSQL('c'):"c.state='normal'"),[target]);if(!row)throw missing();if(admin)res.set('ETag',stamp(row,type));return dto(tx,type,row,admin,true,false,completeView,undefined,versionedOriginal);});if(admin||completeView)res.set('Cache-Control','private, no-store');ok(res,data);
  }
  router.get(publicPath,(req,res)=>list(req,res,false));
  router.get(publicPath+'/:id',(req,res)=>detail(req,res,false));
  router.get(adminPath,guard(type==='plans'?[...W,'designer']:W),(req,res)=>list(req,res,true));
  router.get(adminPath+'/:id',guard(type==='plans'?[...W,'designer']:W),(req,res)=>detail(req,res,true));
  async function createRecord(tx,actor,input,req){
    await resolveContentLabels(tx,input,req,actor,audit);
    // 新建方案默认置顶：取当前展示范围内最小排序值再减1，后续可在后台手动调整。
    let sortOrder=input.sortOrder??0;
    if(type==='plans'){const [row]=await tx.query("SELECT MIN(sort_order) AS min_order FROM "+table+" WHERE state<>'deleted'");sortOrder=Number(row?.min_order??0)-1;}
    await tx.query('INSERT INTO '+table+'(title,description,sort_order,created_by,updated_by) VALUES (?,?,?,?,?)',[input.title,input.description??null,sortOrder,actor.id,actor.id]);
    const [inserted]=await tx.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');const target=inserted.id;
    await tagChange(tx,type,target,input);await replaceMedia(tx,type,target,input,actor);if(type==='plans'){await tx.query('UPDATE design_plans SET public_description=?,area=?,address=?,designer_name=? WHERE id=?',[input.publicDescription??null,input.area??null,input.address??null,input.designerName??null,target]);if(input.materials)await changeMaterials(tx,target,input.materials);}await audit(tx,req,actor,type+'.create',table,target,{fields:Object.keys(input)});
    const row=await locked(tx,type,target);return {data:await dto(tx,type,row,true,true),etag:stamp(row,type)};
  }
  if(type==='plans')router.createRecord=(tx,actor,input,req)=>createRecord(tx,actor,body(input,true,'plans'),req);
  router.post(adminPath,guard(W,true),async(req,res)=>{
   const input=body(req.body,true,type);
   const result=await write(req,W,type+'.create',table,null,(tx,actor)=>createRecord(tx,actor,input,req));
   res.set('ETag',result.etag);ok(res,result.data,201);
  });
  router.patch(adminPath+'/:id',guard(W,true),async(req,res)=>{
   const target=id(req.params.id),version=expected(req,target,type),input=body(req.body,false,type);
   const result=await write(req,W,type+'.update',table,target,async(tx,actor)=>{
    const row=await locked(tx,type,target);checkVersion(row,version);if(row.state==='deleted')throw conflict('已删除内容不能普通编辑');
    if(type==='plans'&&row.owner_account_id!=null)throw conflict('设计师作品必须通过工作台修改并直接发布');
    if(['tagNames','sceneNames','styleNames'].some(field=>own(input,field))&&!own(input,'tagIds'))input.tagIds=(await tx.query('SELECT tag_id FROM content_tags WHERE '+column+'=? ORDER BY tag_id',[target])).map(r=>String(r.tag_id));
    await resolveContentLabels(tx,input,req,actor,audit);
    const columns={title:'title',description:'description',sortOrder:'sort_order',...(type==='plans'?{publicDescription:'public_description',area:'area',address:'address',designerName:'designer_name'}:{})},changed=Object.keys(columns).filter(k=>own(input,k)&&(input[k]===null?row[columns[k]]!==null:String(input[k])!==String(row[columns[k]])));
    const tagsChanged=await tagChange(tx,type,target,input,row);
    const mediaChanged=await replaceMedia(tx,type,target,input,actor);
    const materialsChanged=type==='plans'&&input.materials?await changeMaterials(tx,target,input.materials):false;
    if(changed.length||tagsChanged||mediaChanged||materialsChanged){
     if(Number(row.version)===4294967295)throw conflict('内容版本已达上限');
     await tx.query('UPDATE '+table+' SET '+[...changed.map(k=>columns[k]+'=?'),'version=version+1','updated_by=?'].join(',')+' WHERE id=?',[...changed.map(k=>input[k]),actor.id,target]);
     await audit(tx,req,actor,type+'.update',table,target,{fields:[...changed,...(tagsChanged?['tagIds']:[]),...(mediaChanged?['media']:[]),...(materialsChanged?['materials']:[])]});
    }
    const current=await locked(tx,type,target);return {data:await dto(tx,type,current,true,true),etag:stamp(current,type)};
   });res.set('ETag',result.etag);ok(res,result.data);
  });
  router.delete(adminPath+'/:id',guard(type==='plans'?[...M,'designer']:M,true),async(req,res)=>{keys(req.body??{},[]);const target=id(req.params.id),r=await tools.changeState(req,type,target,expected(req,target,type),'delete');res.set('ETag',r.etag).status(204).end();});
  router.patch(adminPath+'/:id/state',guard(M,true),async(req,res)=>{keys(req.body,['action']);if(!['archive','restore'].includes(req.body.action))throw invalid();const target=id(req.params.id),r=await tools.changeState(req,type,target,expected(req,target,type),req.body.action);res.set('ETag',r.etag);ok(res,{id:r.id,state:r.state,version:r.version});});
  router.post(adminPath+'/batch-state',guard(M,true),async(req,res)=>ok(res,await tools.batchState(req,type)));
 }
 router.put('/admin/plans/:id/materials',guard(W,true),async(req,res)=>{
  const target=id(req.params.id),version=expected(req,target,'plans');keys(req.body,['items']);
  if(!Array.isArray(req.body.items)||req.body.items.length>100)throw invalid();
  const desired=new Map();for(const item of req.body.items){keys(item,['materialId','sortOrder']);const materialId=id(item.materialId),sortOrder=integer(item.sortOrder);if(desired.has(materialId))throw invalid();desired.set(materialId,sortOrder);}
  const result=await write(req,W,'plans.materials.replace','design_plans',target,async(tx,actor)=>{
   const row=await locked(tx,'plans',target);checkVersion(row,version);if(row.state==='deleted')throw conflict('已删除方案不能维护关联');
   if(row.owner_account_id!=null)throw conflict('设计师作品关联材料必须通过工作台直接发布');
   const old=await tx.query('SELECT material_id,sort_order FROM plan_materials WHERE plan_id=? ORDER BY material_id FOR UPDATE',[target]),previous=new Map(old.map(r=>[String(r.material_id),r.sort_order]));
   const sorted=[...desired].sort((a,b)=>BigInt(a[0])<BigInt(b[0])?-1:1);
   for(const [materialId] of sorted){const [m]=await tx.query('SELECT id,state FROM materials WHERE id=? FOR UPDATE',[materialId]);if(!m)throw failure(422,'INVALID_MATERIAL','关联材料不存在');if(!previous.has(materialId)&&m.state!=='normal')throw conflict('新增关联仅允许正常材料');}
   const removed=[...previous.keys()].filter(k=>!desired.has(k)),added=sorted.filter(([k])=>!previous.has(k)),changed=sorted.filter(([k,v])=>previous.has(k)&&previous.get(k)!==v);
   if(removed.length||added.length||changed.length){
    if(Number(row.version)===4294967295)throw conflict('方案版本已达上限');
    for(const materialId of removed)await tx.query('DELETE FROM plan_materials WHERE plan_id=? AND material_id=?',[target,materialId]);
    for(const [materialId,order] of changed)await tx.query('UPDATE plan_materials SET sort_order=? WHERE plan_id=? AND material_id=?',[order,target,materialId]);
    for(const [materialId,order] of added)await tx.query('INSERT INTO plan_materials(plan_id,material_id,sort_order) VALUES (?,?,?)',[target,materialId,order]);
    await tx.query('UPDATE design_plans SET version=version+1,updated_by=? WHERE id=?',[actor.id,target]);
    await audit(tx,req,actor,'plans.materials.replace','design_plans',target,{added:added.map(([k])=>k),removed,reordered:changed.map(([k])=>k)});row.version=Number(row.version)+1;
   }
   return {data:{id:target,version:row.version,items:await linkedMaterials(tx,target,true,auth.watermark,auth.materialParameters)},etag:stamp(row,'plans')};
  });res.set('ETag',result.etag);ok(res,result.data);
 });
 router.use((e,_req,_res,next)=>next(mapped(e)));
 return router;
}
