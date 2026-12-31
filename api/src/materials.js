import {loadContentBatch} from './content-batch.js';
import {assertWorkResourceUnused} from './designer-media-access.js';
import { Router } from 'express';
import {W,M,failure,invalid,conflict,missing,own,keys,id,text,integer,ids,like,stamp,expected,checkVersion,mapped,createContentTools} from './content-common.js';
import {contentMediaDTO,parseMediaBody,replaceMedia} from './media.js';
import {createMaterialOptions,validateMaterialOption} from './material-options.js';
import {labelNames,resolveContentLabels} from './content-labels.js';

export async function materialDTO(tx,row,admin=false,batch,watermark=null,parameterService=null){
  const tags=batch?(batch.tags.get(String(row.id))??[]):await tx.query('SELECT t.id,t.name,t.enabled FROM content_tags ct JOIN tags t ON t.id=ct.tag_id WHERE ct.material_id=? AND t.kind=\'label\''+(admin?'':' AND t.enabled=1')+' ORDER BY t.sort_order,t.id',[row.id]);
  const [category]=batch?[batch.categories.get(String(row.category_id))]:await tx.query('SELECT id,name FROM material_categories WHERE id=?',[row.category_id]);
  const [brand]=batch?[batch.brands.get(String(row.brand_id))]:row.brand_id===null?[]:await tx.query('SELECT id,name FROM brands WHERE id=?',[row.brand_id]);
  const mediaDTO=await contentMediaDTO(tx,'materials',row.id,admin,batch?(batch.media.get(String(row.id))??[]):undefined,false,null,watermark);
  const parameterDTO=parameterService?await parameterService.dto(tx,row.id,admin):admin?{parameters:{}}:{publicParameters:[]};
  return {...parameterDTO,id:String(row.id),type:'materials',title:row.title,description:row.description,state:row.state,sortOrder:row.sort_order,version:row.version,
   categoryId:String(row.category_id),brandId:row.brand_id===null?null:String(row.brand_id),category:category?{id:String(category.id),name:category.name}:null,brand:brand?{id:String(brand.id),name:brand.name}:null,
   filter1Value:row.filter_1_value,filter2Value:row.filter_2_value,filter3Value:row.filter_3_value??null,tags:tags.map(t=>({id:String(t.id),name:t.name,...(admin?{enabled:Boolean(t.enabled)}:{})})),...mediaDTO,
   ...(admin?{createdBy:String(row.created_by),updatedBy:String(row.updated_by),createdAt:row.created_at,updatedAt:row.updated_at}:{})};
 }


const dictDTO=r=>({id:String(r.id),etag:`"dictionary-${r.id}-r${r.revision??0}"`,name:r.name,enabled:Boolean(r.enabled),sortOrder:r.sort_order,...(own(r,'kind')?{kind:r.kind}:{}),...(own(r,'parent_id')?{parentId:r.parent_id===null?null:String(r.parent_id),filter1Label:r.filter_1_label,filter2Label:r.filter_2_label,filter3Label:r.filter_3_label??null}:{}),...(own(r,'filter1_controlled')?{filter1Controlled:Number(r.filter1_controlled)>0,filter2Controlled:Number(r.filter2_controlled)>0,filter3Controlled:Number(r.filter3_controlled)>0}:{}),...(own(r,'product_count')?{count:Number(r.product_count)}:{})});
const fields=['title','description','categoryId','brandId','filter1Value','filter2Value','filter3Value','sortOrder','tagIds','tagNames','media','coverMediaId','parameters'];

export function createMaterials(config,database,auth){
 const router=Router(),tools=createContentTools(config,database,auth);
 const {guard,ok,audit,write,pagination}=tools;
 router.use(createMaterialOptions(config,database,auth));
 function dictionaryKind(req){if(!['categories','brands','tags'].includes(req.params.kind))throw missing();return req.params.kind;}
 async function dictionaryRevision(tx,table,rows){
  if(!rows.length)return rows;
  const revisions=await tx.query("SELECT target_id,MAX(id) AS revision FROM audit_logs WHERE target_type=? AND target_id IN (?) AND action IN ('dictionary.create','dictionary.update') AND result='success' GROUP BY target_id",[table,rows.map(r=>String(r.id))]);
  const byId=new Map(revisions.map(r=>[String(r.target_id),String(r.revision)]));return rows.map(r=>({...r,revision:byId.get(String(r.id))??'0'}));
 }
 function checkDictionary(req,row){if(!req.get('if-match'))throw failure(428,'PRECONDITION_REQUIRED','请重新读取字典版本');if(req.get('if-match')!==dictDTO(row).etag)throw failure(412,'VERSION_CONFLICT','字典已变化，请重新读取');}
 const tableFor=kind=>({categories:'material_categories',brands:'brands',tags:'tags'})[kind]; // 调用前只允许上述三种字典。
 async function categories(tx,lock=false){return tx.query('SELECT * FROM material_categories ORDER BY id'+(lock?' FOR UPDATE':''));}
 async function categoryScope(tx,categoryId,filter1,filter2,filter3){
  if(!categoryId){if(filter1!==undefined||filter2!==undefined||filter3!==undefined)throw failure(422,'CATEGORY_REQUIRED','行业筛选需要指定分类');return null;}
  const rows=await categories(tx),root=rows.find(r=>String(r.id)===categoryId);if(!root)throw failure(422,'INVALID_CATEGORY','分类不存在');
  const selected=root.parent_id===null?[root,...rows.filter(r=>String(r.parent_id)===categoryId)]:[root];
  for(const [value,column] of [[filter1,'filter_1_label'],[filter2,'filter_2_label'],[filter3,'filter_3_label']])if(value!==undefined){
   if(!root[column]||selected.some(r=>r[column]!==root[column]))throw failure(422,'AMBIGUOUS_FILTER','分类筛选标签不一致，请选择具体分类');
  }
  return selected.map(r=>String(r.id));
 }
 const dto=(tx,row,admin=false,batch)=>materialDTO(tx,row,admin,batch,auth.watermark,auth.materialParameters);
 function materialBody(body,creating){
  keys(body,fields);if(!Object.keys(body).length)throw invalid();
  const value={};
  for(const key of ['title','description','filter1Value','filter2Value','filter3Value'])if(own(body,key))value[key]=text(body[key],key==='title'?160:key==='description'?12000:100,key!=='title');
  for(const key of ['categoryId','brandId'])if(own(body,key))value[key]=key==='brandId'&&body[key]===null?null:id(body[key]);
  if(own(body,'sortOrder'))value.sortOrder=integer(body.sortOrder);
  if(own(body,'tagIds'))value.tagIds=ids(body.tagIds);
  if(own(body,'tagNames'))value.tagNames=labelNames(body.tagNames);
  parseMediaBody(body,value);
  if(own(body,'parameters')){if(!auth.materialParameters){if(Object.keys(body.parameters??{}).length)throw failure(503,'MATERIAL_PARAMETERS_DISABLED','材料参数尚未启用');value.parameters={};}else value.parameters=auth.materialParameters.normalize(body.parameters);}
  if(creating&&(!value.title||!value.categoryId))throw invalid();return value;
 }
 async function references(tx,input,old){
  const categoryId=input.categoryId??old?.category_id;
  const [cat]=await tx.query('SELECT * FROM material_categories WHERE id=? FOR UPDATE',[categoryId]);
  if(!cat)throw failure(422,'INVALID_CATEGORY','分类不存在');
  const categoryChanged=!old||String(old.category_id)!==String(categoryId);
  if(categoryChanged){
   if(!cat.enabled)throw conflict('不能新选择停用分类');
   if(cat.parent_id!==null){const [parent]=await tx.query('SELECT enabled FROM material_categories WHERE id=? FOR UPDATE',[cat.parent_id]);if(!parent?.enabled)throw conflict('不能新选择停用分类下的子分类');}
  }
  const brandId=own(input,'brandId')?input.brandId:old?.brand_id??null;
  if(brandId!==null){const [brand]=await tx.query('SELECT * FROM brands WHERE id=? FOR UPDATE',[brandId]);if(!brand)throw failure(422,'INVALID_BRAND','品牌不存在');if((!old||String(old.brand_id)!==String(brandId))&&!brand.enabled)throw conflict('不能新选择停用品牌');}
  for(const [key,label,column] of [['filter1Value','filter_1_label','filter_1_value'],['filter2Value','filter_2_label','filter_2_value'],['filter3Value','filter_3_label','filter_3_value']]){
   const value=own(input,key)?input[key]:old?.[column]??null;
   if(value&&!cat[label])throw failure(422,'INVALID_FILTER','所属分类未配置该筛选标签');
   await validateMaterialOption(tx,cat,key,value,old,input);
   if(categoryChanged&&old&&value&&(!own(input,key))){const [previous]=await tx.query('SELECT '+label+' AS label FROM material_categories WHERE id=? FOR UPDATE',[old.category_id]);if(previous?.label!==cat[label])throw conflict('更换分类后请明确重新填写或清空行业属性');}
  }
  if(own(input,'tagIds')){
   const oldIds=old?(await tx.query('SELECT tag_id FROM content_tags WHERE material_id=?',[old.id])).map(r=>String(r.tag_id)):[];
   for(const tagId of input.tagIds){const [tag]=await tx.query('SELECT * FROM tags WHERE id=? FOR UPDATE',[tagId]);if(!tag||tag.kind!=='label'||(!tag.enabled&&!oldIds.includes(tagId)))throw failure(422,'INVALID_TAG','只能新选择有效的材料label标签');}
  }
 }
 async function replaceTags(tx,materialId,tagIds){
  if(tagIds===undefined)return;
  await tx.query('DELETE FROM content_tags WHERE material_id=?',[materialId]);
  for(const tagId of tagIds)await tx.query('INSERT INTO content_tags(material_id,tag_id) VALUES (?,?)',[materialId,tagId]);
 }
 async function rowLocked(tx,materialId){const [row]=await tx.query('SELECT * FROM materials WHERE id=? FOR UPDATE',[materialId]);if(!row)throw missing();return row;}
 const columns={title:'title',description:'description',categoryId:'category_id',brandId:'brand_id',filter1Value:'filter_1_value',filter2Value:'filter_2_value',filter3Value:'filter_3_value',sortOrder:'sort_order'};

 router.get('/catalog',async(req,res,next)=>{
  if(['plans','cases'].includes(req.query.scope))return next('route');
  keys(req.query,['scope','categoryId']);if(req.query.scope!=='materials')throw missing();
  const categoryId=own(req.query,'categoryId')?id(req.query.categoryId):null;
  const data=await database.transaction(async tx=>{
   const rows=await categories(tx);
   if(rows.length>1000)throw failure(413,'CATALOG_TOO_LARGE','分类数量超出单次目录上限');
   const enabled=rows.filter(r=>r.enabled&&(r.parent_id===null||rows.some(p=>String(p.id)===String(r.parent_id)&&p.enabled)));
   const tree=enabled.filter(r=>r.parent_id===null).sort((a,b)=>a.sort_order-b.sort_order||(BigInt(a.id)<BigInt(b.id)?-1:1)).map(r=>({...dictDTO(r),children:enabled.filter(c=>String(c.parent_id)===String(r.id)).sort((a,b)=>a.sort_order-b.sort_order||(BigInt(a.id)<BigInt(b.id)?-1:1)).map(dictDTO)}));
   const counts=await tx.query("SELECT category_id,COUNT(*) AS n FROM materials WHERE state='normal' GROUP BY category_id");
   for(const parent of tree){parent.count=counts.filter(c=>[parent.id,...parent.children.map(x=>x.id)].includes(String(c.category_id))).reduce((n,c)=>n+Number(c.n),0);for(const child of parent.children)child.count=Number(counts.find(c=>String(c.category_id)===child.id)?.n||0);}
   const selected=await categoryScope(tx,categoryId);
   if(categoryId&&!enabled.some(r=>String(r.id)===categoryId))throw failure(422,'INVALID_CATEGORY','分类不可选择');
   const brands=await tx.query('SELECT b.* FROM brands b WHERE b.enabled=1'+(selected?' AND EXISTS(SELECT 1 FROM materials m WHERE m.brand_id=b.id AND m.state=\'normal\' AND m.category_id IN (?))':'')+' ORDER BY b.sort_order,b.id LIMIT 1001',selected?[selected]:[]);
   const brandCounts=await tx.query("SELECT brand_id,COUNT(*) AS n FROM materials WHERE state='normal' AND brand_id IS NOT NULL"+(selected?' AND category_id IN (?)':'')+' GROUP BY brand_id',selected?[selected]:[]);
   const brandCountMap=new Map(brandCounts.map(r=>[String(r.brand_id),Number(r.n)]));
   const tags=await tx.query("SELECT id,name FROM tags WHERE enabled=1 AND kind='label' ORDER BY sort_order,id LIMIT 1001");
   if(brands.length>1000||tags.length>1000)throw failure(413,'CATALOG_TOO_LARGE','目录数量超出单次上限');
   const filters=[];
   for(const r of enabled.filter(r=>!selected||selected.includes(String(r.id)))){
    const item={categoryId:String(r.id),filter1Label:r.filter_1_label,filter2Label:r.filter_2_label,filter3Label:r.filter_3_label??null,filter1Values:[],filter2Values:[],filter3Values:[]};
    for(const [column,key] of [['filter_1_value','filter1Values'],['filter_2_value','filter2Values'],['filter_3_value','filter3Values']]){
     const values=await tx.query(`SELECT ${column} AS value,COUNT(*) AS n FROM materials WHERE state='normal' AND category_id=? AND ${column} IS NOT NULL GROUP BY ${column} ORDER BY n DESC,value LIMIT 101`,[r.id]);
     item[key]=values.slice(0,100).map(v=>v.value);
     item[key+'Counts']=Object.fromEntries(values.slice(0,100).map(v=>[v.value,Number(v.n)]));
     if(values.length>100)item.valuesTruncated=true;
    }
    filters.push(item);
   }
   return {categories:tree,brands:brands.map(r=>dictDTO({...r,product_count:brandCountMap.get(String(r.id))||0})),tags:tags.map(r=>({id:String(r.id),name:r.name})),filters};
  });ok(res,data);
 });
 async function list(req,res,admin){
  keys(req.query,['page','pageSize','q','categoryId','brandId','brandIds','filter1','filter2','filter3','filter1Values','filter2Values','filter3Values','sort','tagIds',...(admin?['state']:[])]);
  const {page,pageSize}=pagination(req.query),params=[],where=[];
  if(admin){if(own(req.query,'state')){if(!['normal','archived'].includes(req.query.state))throw invalid();where.push('m.state=?');params.push(req.query.state);}else where.push("m.state IN ('normal','archived')");}else where.push("m.state='normal'");
  if(own(req.query,'q')){const q=text(req.query.q,100);where.push("(m.title LIKE ? ESCAPE '!' OR m.description LIKE ? ESCAPE '!' OR m.filter_1_value LIKE ? ESCAPE '!' OR m.filter_2_value LIKE ? ESCAPE '!' OR m.filter_3_value LIKE ? ESCAPE '!' OR EXISTS(SELECT 1 FROM brands b WHERE b.id=m.brand_id AND b.name LIKE ? ESCAPE '!') OR EXISTS(SELECT 1 FROM material_categories c WHERE c.id=m.category_id AND c.name LIKE ? ESCAPE '!'))");params.push(...Array(7).fill(like(q)));}
  const categoryId=own(req.query,'categoryId')?id(req.query.categoryId):null;
  const vector=key=>{if(!own(req.query,key))return [];let a;try{a=JSON.parse(req.query[key]);}catch{throw invalid();}if(!Array.isArray(a)||!a.length||a.length>10)throw invalid();return [...new Set(a.map(v=>text(v,100)))];};
  const v1=vector('filter1Values'),v2=vector('filter2Values'),v3=vector('filter3Values');
  const filter1=own(req.query,'filter1')?text(req.query.filter1,100):v1[0],filter2=own(req.query,'filter2')?text(req.query.filter2,100):v2[0],filter3=own(req.query,'filter3')?text(req.query.filter3,100):v3[0];
  if(own(req.query,'sort')&&!['default','latest'].includes(req.query.sort))throw invalid();
  const data=await database.transaction(async tx=>{
   const selected=await categoryScope(tx,categoryId,filter1,filter2,filter3);
   if(selected){where.push('m.category_id IN (?)');params.push(selected);}
   let brandIds=[];
  if(own(req.query,'brandIds')){let raw;try{raw=JSON.parse(req.query.brandIds);}catch{throw invalid();}if(!Array.isArray(raw)||!raw.length||raw.length>10)throw invalid();brandIds=ids(raw);}
  if(brandIds.length){where.push('m.brand_id IN (?)');params.push(brandIds);}else if(own(req.query,'brandId')){where.push('m.brand_id=?');params.push(id(req.query.brandId));}
   for(const [value,vector,column] of [[filter1,v1,'filter_1_value'],[filter2,v2,'filter_2_value'],[filter3,v3,'filter_3_value']])if(value!==undefined){where.push('m.'+column+(vector.length?' IN (?)':'=?'));params.push(vector.length?vector:value);}
   if(own(req.query,'tagIds')){
    if(typeof req.query.tagIds!=='string')throw invalid();const tagIds=ids(req.query.tagIds.split(','));if(!tagIds.length)throw invalid();
    for(const tagId of tagIds){where.push("EXISTS(SELECT 1 FROM content_tags ct JOIN tags t ON t.id=ct.tag_id WHERE ct.material_id=m.id AND t.id=? AND t.kind='label' AND t.enabled=1)");params.push(tagId);}
   }
   const clause=where.join(' AND '),[count]=await tx.query('SELECT COUNT(*) AS n FROM materials m WHERE '+clause,params);
   const rows=await tx.query('SELECT m.* FROM materials m WHERE '+clause+(req.query.sort==='latest'?' ORDER BY m.created_at DESC,m.id DESC LIMIT ? OFFSET ?':' ORDER BY m.sort_order,m.id LIMIT ? OFFSET ?'),[...params,pageSize,(page-1)*pageSize]);
   const batch=await loadContentBatch(tx,'materials',rows,admin);await auth.materialParameters?.load(tx,rows.map(r=>r.id));const items=[];for(const row of rows)items.push(await dto(tx,row,admin,batch));return {items,page,pageSize,total:Number(count.n)};
  });ok(res,data);
 }
 async function detail(req,res,admin){
  keys(req.query,[]);const materialId=id(req.params.id);
  const data=await database.transaction(async tx=>{const [row]=await tx.query('SELECT * FROM materials WHERE id=? AND '+(admin?"state IN ('normal','archived')":"state='normal'"),[materialId]);if(!row)throw missing();if(admin)res.set('ETag',stamp(row));return dto(tx,row,admin);});ok(res,data);
 }
 router.get('/contents/materials',(req,res)=>list(req,res,false));
 router.get('/contents/materials/:id',(req,res)=>detail(req,res,false));
 router.get('/admin/contents/materials',guard(),(req,res)=>list(req,res,true));
 router.get('/admin/contents/materials/:id',guard(),(req,res)=>detail(req,res,true));
 async function createRecord(tx,actor,input,req){
   await resolveContentLabels(tx,input,req,actor,audit);
   await references(tx,input,null);
   const values={title:input.title,description:null,categoryId:input.categoryId,brandId:null,filter1Value:null,filter2Value:null,filter3Value:null,sortOrder:0,...input};
   await tx.query('INSERT INTO materials(title,description,category_id,brand_id,filter_1_value,filter_2_value,filter_3_value,sort_order,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?,?,?)',[values.title,values.description,values.categoryId,values.brandId,values.filter1Value,values.filter2Value,values.filter3Value,values.sortOrder,actor.id,actor.id]);
   const [inserted]=await tx.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');const materialId=inserted.id;
   if(own(input,'parameters'))await auth.materialParameters?.save(tx,materialId,input.parameters,actor);
   await replaceTags(tx,materialId,input.tagIds);await replaceMedia(tx,'materials',materialId,input,actor);await audit(tx,req,actor,'materials.create','materials',materialId,{fields:Object.keys(input)});
   const row=await rowLocked(tx,materialId);return {data:await dto(tx,row,true),etag:stamp(row)};
 }
 router.createRecord=(tx,actor,input,req)=>createRecord(tx,actor,materialBody(input,true),req);
 router.post('/admin/contents/materials',guard(W,true),async(req,res)=>{
  const input=materialBody(req.body,true);
  const result=await write(req,W,'materials.create','materials',null,(tx,actor)=>createRecord(tx,actor,input,req));
  res.set('ETag',result.etag);ok(res,result.data,201);
 });
 router.patch('/admin/contents/materials/:id',guard(W,true),async(req,res)=>{
  const materialId=id(req.params.id),version=expected(req,materialId),input=materialBody(req.body,false);
  const result=await write(req,W,'materials.update','materials',materialId,async(tx,actor)=>{
   const row=await rowLocked(tx,materialId);checkVersion(row,version);if(row.state==='deleted')throw conflict('已删除材料不能普通编辑');
   if(own(input,'tagNames')&&!own(input,'tagIds'))input.tagIds=(await tx.query('SELECT tag_id FROM content_tags WHERE material_id=? ORDER BY tag_id',[materialId])).map(r=>String(r.tag_id));
   await resolveContentLabels(tx,input,req,actor,audit);await references(tx,input,row);
   const changed=Object.keys(columns).filter(k=>own(input,k)&&(input[k]===null?row[columns[k]]!==null:String(input[k])!==String(row[columns[k]])));
   if(own(input,'tagIds')){const old=(await tx.query('SELECT tag_id FROM content_tags WHERE material_id=? ORDER BY tag_id',[materialId])).map(r=>String(r.tag_id));if(JSON.stringify(old)!==JSON.stringify(input.tagIds))changed.push('tagIds');}
   if(await replaceMedia(tx,'materials',materialId,input,actor))changed.push('media');
   if(own(input,'parameters')&&await auth.materialParameters?.save(tx,materialId,input.parameters,actor))changed.push('parameters');
   if(changed.length){
    if(Number(row.version)===4294967295)throw conflict('材料版本已达上限');
    const basic=changed.filter(k=>own(columns,k));
    await tx.query('UPDATE materials SET '+[...basic.map(k=>columns[k]+'=?'),'version=version+1','updated_by=?'].join(',')+' WHERE id=?',[...basic.map(k=>input[k]),actor.id,materialId]);
    if(changed.includes('tagIds'))await replaceTags(tx,materialId,input.tagIds);
    await audit(tx,req,actor,'materials.update','materials',materialId,{fields:changed});
   }
   const current=await rowLocked(tx,materialId);return {data:await dto(tx,current,true),etag:stamp(current)};
  });res.set('ETag',result.etag);ok(res,result.data);
 });
 const changeState=(req,target,version,action)=>tools.changeState(req,'materials',target,version,action);
 router.delete('/admin/contents/materials/:id',guard(M,true),async(req,res)=>{keys(req.body??{},[]);const materialId=id(req.params.id);const result=await changeState(req,materialId,expected(req,materialId),'delete');res.set('ETag',result.etag).status(204).end();});
 router.patch('/admin/contents/materials/:id/state',guard(M,true),async(req,res)=>{
  keys(req.body,['action']);if(!['archive','restore'].includes(req.body.action))throw invalid();const materialId=id(req.params.id),result=await changeState(req,materialId,expected(req,materialId),req.body.action);res.set('ETag',result.etag);ok(res,{id:result.id,state:result.state,version:result.version});
 });
 router.post('/admin/contents/materials/batch-state',guard(M,true),async(req,res)=>ok(res,await tools.batchState(req,'materials')));

 router.get('/admin/dictionaries/:kind',guard(),async(req,res)=>{
  const kind=dictionaryKind(req);keys(req.query,['q','enabled','page','pageSize',...(kind==='categories'?['parentId']:[]),...(kind==='tags'?['kind']:[])]);const {page,pageSize}=pagination(req.query),where=[],params=[];
  if(own(req.query,'kind')){if(!['label','scene','style','area'].includes(req.query.kind))throw invalid();where.push('kind=?');params.push(req.query.kind);}
  if(own(req.query,'q')){where.push("name LIKE ? ESCAPE '!'");params.push(like(text(req.query.q,100)));}
  if(own(req.query,'enabled')){if(!['true','false'].includes(req.query.enabled))throw invalid();where.push('enabled=?');params.push(req.query.enabled==='true'?1:0);}
  if(own(req.query,'parentId')){if(req.query.parentId==='null')where.push('parent_id IS NULL');else{where.push('parent_id=?');params.push(id(req.query.parentId));}}
  const data=await database.transaction(async tx=>{const clause=where.length?' WHERE '+where.join(' AND '):'',table=tableFor(kind),[count]=await tx.query('SELECT COUNT(*) AS n FROM '+table+clause,params),rows=await tx.query('SELECT '+(kind==='categories'?"material_categories.*,EXISTS(SELECT 1 FROM material_filter_options o WHERE o.category_id=material_categories.id AND o.slot='filter1') AS filter1_controlled,EXISTS(SELECT 1 FROM material_filter_options o WHERE o.category_id=material_categories.id AND o.slot='filter2') AS filter2_controlled,EXISTS(SELECT 1 FROM material_filter_options o WHERE o.category_id=material_categories.id AND o.slot='filter3') AS filter3_controlled":'*')+' FROM '+table+clause+' ORDER BY sort_order,id LIMIT ? OFFSET ?',[...params,pageSize,(page-1)*pageSize]);return {items:(await dictionaryRevision(tx,table,rows)).map(dictDTO),page,pageSize,total:Number(count.n)};});ok(res,data);
 });
 function dictBody(body,kind,creating){
  keys(body,['name','enabled','sortOrder',...(kind==='categories'?['parentId','filter1Label','filter2Label','filter3Label']:[]),...(kind==='tags'?['kind']:[])]);if(!Object.keys(body).length)throw invalid();const out={};
  if(kind==='tags'){if(own(body,'kind')){if(!['label','scene','style','area'].includes(body.kind))throw invalid();out.kind=body.kind;}else if(creating)throw invalid();}
  if(own(body,'name'))out.name=text(body.name,80);if(creating&&!out.name)throw invalid();
  if(own(body,'enabled')){if(typeof body.enabled!=='boolean')throw invalid();out.enabled=body.enabled?1:0;}
  if(own(body,'sortOrder'))out.sort_order=integer(body.sortOrder);
  if(own(body,'parentId'))out.parent_id=body.parentId===null?null:id(body.parentId);
  for(const [key,col] of [['filter1Label','filter_1_label'],['filter2Label','filter_2_label'],['filter3Label','filter_3_label']])if(own(body,key))out[col]=text(body[key],40,true);
  return out;
 }
 async function validateCategory(tx,values,old,rows){
  const parentId=own(values,'parent_id')?values.parent_id:old?.parent_id??null;
  if(parentId!==null){const parent=rows.find(r=>String(r.id)===String(parentId));if(!parent||parent.parent_id!==null||String(parent.id)===String(old?.id))throw conflict('仅允许两级分类，不能自引用或循环');if((!old||String(parentId)!==String(old.parent_id))&&!parent.enabled)throw conflict('不能新选择停用父分类');}
  if(old){
   if(parentId!==null&&rows.some(r=>String(r.parent_id)===String(old.id)))throw conflict('含子分类的一级分类不能改为二级');
   const changed=['parent_id','filter_1_label','filter_2_label','filter_3_label'].some(k=>own(values,k)&&String(values[k])!==String(old[k]));
   if(changed){const [option]=await tx.query('SELECT id FROM material_filter_options WHERE category_id=? LIMIT 1 FOR UPDATE',[old.id]);if(option)throw conflict('规格已有属性候选，不能重解释层级或筛选标签');const [used]=await tx.query('SELECT id FROM materials WHERE category_id=? LIMIT 1',[old.id]);if(used)throw conflict('分类已被材料引用，不能重解释层级或筛选标签');}
  }
 }
 router.post('/admin/dictionaries/:kind',guard(M,true),async(req,res)=>{
  const kind=dictionaryKind(req),value=dictBody(req.body,kind,true),table=tableFor(kind);
  const data=await write(req,M,'dictionary.create',table,null,async(tx,actor)=>{
   // 低频分类结构写入按id锁完整现有树（含间隙），与并发新增/移父协调，材料写入锁引用行。
   if(kind==='categories')await validateCategory(tx,value,null,await categories(tx,true));
   const cols=Object.keys(value);await tx.query('INSERT INTO '+table+' ('+cols.join(',')+') VALUES ('+cols.map(()=>'?').join(',')+')',cols.map(k=>value[k]));
   const [inserted]=await tx.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');const [row]=await tx.query('SELECT * FROM '+table+' WHERE id=?',[inserted.id]);
   await audit(tx,req,actor,'dictionary.create',table,row.id,{fields:Object.keys(req.body)});return dictDTO((await dictionaryRevision(tx,table,[row]))[0]);
  });res.set('ETag',data.etag);ok(res,data,201);
 });
 router.patch('/admin/dictionaries/:kind/:id',guard(M,true),async(req,res)=>{
  const kind=dictionaryKind(req),target=id(req.params.id),value=dictBody(req.body,kind,false),table=tableFor(kind);
  const data=await write(req,M,'dictionary.update',table,target,async(tx,actor)=>{
   const rows=kind==='categories'?await categories(tx,true):await tx.query('SELECT * FROM '+table+' WHERE id=? FOR UPDATE',[target]);const row=rows.find(r=>String(r.id)===target);if(!row)throw missing();checkDictionary(req,(await dictionaryRevision(tx,table,[row]))[0]);
   if(kind==='categories')await validateCategory(tx,value,row,rows);
   if(kind==='tags'&&own(value,'kind')&&value.kind!==row.kind){await assertWorkResourceUnused(tx,'tag',target);const [used]=await tx.query('SELECT id FROM content_tags WHERE tag_id=? LIMIT 1 FOR UPDATE',[target]);if(used)throw conflict('已引用标签不能直接改变类型');}
   const changed=Object.keys(value).filter(k=>String(value[k])!==String(row[k]));
   if(changed.length){await tx.query('UPDATE '+table+' SET '+changed.map(k=>k+'=?').join(',')+' WHERE id=?',[...changed.map(k=>value[k]),target]);await audit(tx,req,actor,'dictionary.update',table,target,{fields:Object.keys(req.body)});}
   return dictDTO((await dictionaryRevision(tx,table,[{...row,...value}]))[0]);
  });res.set('ETag',data.etag);ok(res,data);
 });
 router.delete('/admin/dictionaries/:kind/:id',guard(M,true),async(req,res)=>{
  const kind=dictionaryKind(req),target=id(req.params.id),table=tableFor(kind);keys(req.body??{},[]);
  await write(req,M,'dictionary.delete',table,target,async(tx,actor)=>{
   const rows=kind==='categories'?await categories(tx,true):await tx.query('SELECT * FROM '+table+' WHERE id=? FOR UPDATE',[target]);const row=rows.find(r=>String(r.id)===target);if(!row)throw missing();checkDictionary(req,(await dictionaryRevision(tx,table,[row]))[0]);
   if(kind==='tags')await assertWorkResourceUnused(tx,'tag',target);
   if(kind==='categories'){const [option]=await tx.query('SELECT id FROM material_filter_options WHERE category_id=? LIMIT 1 FOR UPDATE',[target]);if(option)throw conflict('规格存在属性候选，请停用保留历史，不能删除');}
   if(kind==='categories'&&rows.some(r=>String(r.parent_id)===target))throw conflict('分类含有子分类，不能删除');
   const [used]=await tx.query(kind==='tags'?'SELECT id FROM content_tags WHERE tag_id=? LIMIT 1 FOR UPDATE':'SELECT id FROM materials WHERE '+(kind==='categories'?'category_id':'brand_id')+'=? LIMIT 1 FOR UPDATE',[target]);if(used)throw conflict('字典仍被内容引用，不能删除');
   await tx.query('DELETE FROM '+table+' WHERE id=?',[target]);await audit(tx,req,actor,'dictionary.delete',table,target,{});
  });res.status(204).end();
 });
 router.use((e,_req,_res,next)=>next(mapped(e)));
 return router;
}
