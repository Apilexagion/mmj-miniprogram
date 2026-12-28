import {Router} from 'express';
import {M,own,keys,id,text,integer,like,invalid,missing,conflict,failure,mapped,createContentTools} from './content-common.js';

export const optionStamp=r=>`"material-option-${r.id}-v${r.version}"`;
const slotValue=value=>{if(!['filter1','filter2','filter3'].includes(value))throw invalid();return value;};
const optionColumn=slot=>slot==='filter1'?'filter_1_value':slot==='filter2'?'filter_2_value':'filter_3_value';
const optionLabel=slot=>slot==='filter1'?'filter_1_label':slot==='filter2'?'filter_2_label':'filter_3_label';
const dto=r=>({id:String(r.id),categoryId:String(r.category_id),slot:r.slot,name:r.name,enabled:Boolean(r.enabled),sortOrder:r.sort_order,version:Number(r.version),references:Number(r.references_count||0)});
export async function validateMaterialOption(tx,cat,key,value,old,input){
 if(!value)return;
 const slot=key==='filter1Value'?'filter1':key==='filter2Value'?'filter2':'filter3',column=optionColumn(slot);
 // 同分类未改变的历史文字或停用值可保留；不允许迁移到其他分类或新写入任意名称。
 if(old&&String(old.category_id)===String(cat.id)&&value===old[column])return;
 const options=await tx.query('SELECT id,name,enabled FROM material_filter_options WHERE category_id=? AND slot=? FOR UPDATE',[cat.id,slot]);
 if(!options.length)return;
 const found=options.find(o=>o.name===value&&o.enabled);
 if(!found)throw failure(422,'INVALID_MATERIAL_OPTION','请选择当前规格下已启用的属性候选；历史值仅可原样保留');
 if(own(input,key))input[key]=found.name;
}
export function createMaterialOptions(config,database,auth){
 const router=Router(),{guard,ok,write,audit,pagination}=createContentTools(config,database,auth);
 const base='/admin/dictionaries/material-options';
 async function category(tx,target){const [r]=await tx.query('SELECT * FROM material_categories WHERE id=? FOR UPDATE',[target]);if(!r||r.parent_id===null)throw failure(422,'SPEC_REQUIRED','属性候选必须归属真实二级规格');return r;}
 const usedSQL="(SELECT COUNT(*) FROM materials m WHERE m.category_id=o.category_id AND ((o.slot='filter1' AND m.filter_1_value=o.name) OR (o.slot='filter2' AND m.filter_2_value=o.name) OR (o.slot='filter3' AND m.filter_3_value=o.name))) AS references_count";
 router.get(base,guard(),async(req,res)=>{
  keys(req.query,['categoryId','slot','q','name','enabled','page','pageSize']);
  const target=id(req.query.categoryId),where=['o.category_id=?'],params=[target],{page,pageSize}=pagination(req.query);
  if(own(req.query,'slot')){where.push('o.slot=?');params.push(slotValue(req.query.slot));}
  if(own(req.query,'q')){where.push("o.name LIKE ? ESCAPE '!'");params.push(like(text(req.query.q,100)));}
  if(own(req.query,'name')){where.push('o.name=?');params.push(text(req.query.name,100));}
  if(own(req.query,'enabled')){if(!['true','false'].includes(req.query.enabled))throw invalid();where.push('o.enabled=?');params.push(req.query.enabled==='true'?1:0);}
  const data=await database.transaction(async tx=>{
   const clause=' WHERE '+where.join(' AND '),[count]=await tx.query('SELECT COUNT(*) AS n FROM material_filter_options o'+clause,params);
   const rows=await tx.query('SELECT o.*,'+usedSQL+' FROM material_filter_options o'+clause+' ORDER BY o.sort_order,o.id LIMIT ? OFFSET ?',[...params,pageSize,(page-1)*pageSize]);
   return {items:rows.map(dto),total:Number(count.n),page,pageSize};
  });ok(res,data);
 });
 router.post(base,guard(M,true),async(req,res)=>{
  keys(req.body,['categoryId','slot','name','enabled','sortOrder']);const target=id(req.body.categoryId),slot=slotValue(req.body.slot),name=text(req.body.name,100);
  if(own(req.body,'enabled')&&typeof req.body.enabled!=='boolean')throw invalid();const sort=own(req.body,'sortOrder')?integer(req.body.sortOrder):0;
  const row=await write(req,M,'material_option.create','material_filter_options',null,async(tx,actor)=>{
   const cat=await category(tx,target),label=optionLabel(slot);
   const [parent]=await tx.query('SELECT enabled FROM material_categories WHERE id=? FOR UPDATE',[cat.parent_id]);
   if(!cat.enabled||!parent?.enabled||!cat[label])throw conflict('仅可为已启用且配置属性标签的规格添加候选');
   const existing=await tx.query('SELECT id FROM material_filter_options WHERE category_id=? AND slot=? FOR UPDATE',[target,slot]);if(existing.length>=1000)throw conflict('单规格单槽位最多1000项候选');
   await tx.query('INSERT INTO material_filter_options(category_id,slot,name,enabled,sort_order) VALUES (?,?,?,?,?)',[target,slot,name,req.body.enabled===false?0:1,sort]);
   const [inserted]=await tx.query('SELECT * FROM material_filter_options WHERE id=LAST_INSERT_ID()');
   await audit(tx,req,actor,'material_option.create','material_filter_options',inserted.id,{fields:Object.keys(req.body)});return inserted;
  });res.set('ETag',optionStamp(row));ok(res,dto(row),201);
 });
 router.patch(base+'/:id',guard(M,true),async(req,res)=>{
  keys(req.body,['name','enabled','sortOrder']);if(!Object.keys(req.body).length)throw invalid();const target=id(req.params.id),values={};
  if(own(req.body,'name'))values.name=text(req.body.name,100);
  if(own(req.body,'enabled')){if(typeof req.body.enabled!=='boolean')throw invalid();values.enabled=req.body.enabled?1:0;}
  if(own(req.body,'sortOrder'))values.sort_order=integer(req.body.sortOrder);
  const header=req.get('if-match');if(!header)throw failure(428,'PRECONDITION_REQUIRED','需要If-Match版本');
  const row=await write(req,M,'material_option.update','material_filter_options',target,async(tx,actor)=>{
   const [peek]=await tx.query('SELECT category_id FROM material_filter_options WHERE id=?',[target]);if(!peek)throw missing();await category(tx,peek.category_id);
   const [old]=await tx.query('SELECT o.*,'+usedSQL+' FROM material_filter_options o WHERE o.id=? FOR UPDATE',[target]);if(!old)throw missing();
   if(header!==optionStamp(old))throw failure(412,'VERSION_CONFLICT','候选已变化，请重新读取');
   if(own(values,'name')&&values.name!==old.name){
    // 锁定读取使用最新提交状态，不能使用展示用聚合的事务快照决定引用安全。
    const [used]=await tx.query('SELECT id FROM materials WHERE category_id=? AND '+optionColumn(old.slot)+'=? LIMIT 1 FOR UPDATE',[old.category_id,old.name]);
    if(used)throw conflict('候选存在材料历史引用，不能改名；可停用并新增');
   }
   const changed=Object.keys(values).filter(k=>String(values[k])!==String(old[k]));
   if(changed.length){if(Number(old.version)===4294967295)throw conflict('候选版本已达上限');await tx.query('UPDATE material_filter_options SET '+changed.map(k=>k+'=?').join(',')+',version=version+1 WHERE id=?',[...changed.map(k=>values[k]),target]);await audit(tx,req,actor,'material_option.update','material_filter_options',target,{fields:Object.keys(req.body)});}
   return {...old,...values,version:Number(old.version)+(changed.length?1:0)};
  });res.set('ETag',optionStamp(row));ok(res,dto(row));
 });
 // 不提供物理删除：停用仍保持该槽位受控，防止删除最后一项使任意文字重新合法。
 router.delete(base+'/:id',guard(M,true),(_req,_res)=>{throw conflict('候选不支持物理删除，请停用；保留历史值和受控约束');});
 router.use((e,_req,_res,next)=>next(mapped(e)));return router;
}
