import {Router} from 'express';
import {createHash} from 'node:crypto';
import {M,keys,id,integer,failure,missing,createContentTools} from './content-common.js';
const specs={materials:{table:'materials',title:'title',version:true},plans:{table:'design_plans',title:'title',version:true},cases:{table:'renovation_cases',title:'title',version:true},categories:{table:'material_categories',title:'name'},brands:{table:'brands',title:'name'},tags:{table:'tags',title:'name'},options:{table:'material_filter_options',title:'name',version:true}};
const stamp=rows=>'"order-'+createHash('sha256').update(JSON.stringify(rows)).digest('hex')+'"';
export function createManualOrder(config,database,auth){
 const router=Router(),{guard,ok,audit}=createContentTools(config,database,auth);
 function scope(kind,query){const spec=specs[kind];if(!spec)throw missing();keys(query,['page','pageSize',...(kind==='categories'?['parentId']:kind==='options'?['categoryId','slot']:kind==='tags'?['kind']:[])]);const params=[],parts=[];
  if(spec.title==='title')parts.push("state<>'deleted'");
  // 展示排序接口整体由 M（admin/super_admin）门禁保护；设计师/员工不能调用。
  // 管理员/超管可排列任意非删除方案，包括设计师归属作品，不受发布者限制。
  if(kind==='categories'){parts.push(query.parentId&&query.parentId!=='null'?'parent_id=?':'parent_id IS NULL');if(query.parentId&&query.parentId!=='null')params.push(id(query.parentId));}
  if(kind==='options'){parts.push('category_id=?','slot=?');params.push(id(query.categoryId));if(!['filter1','filter2','filter3'].includes(query.slot))throw failure(400,'INVALID_INPUT','请选择属性槽位');params.push(query.slot);}
  // 标签按类型（普通/场景/风格/区域）独立排序，必须指定分类，避免跨类型重排互相覆盖顺序。
  if(kind==='tags'){if(!['label','scene','style','area'].includes(query.kind))throw failure(400,'INVALID_INPUT','请选择标签类型');parts.push('kind=?');params.push(query.kind);}
  const page=query.page===undefined?1:integer(Number(query.page),1,100000),pageSize=query.pageSize===undefined?20:integer(Number(query.pageSize),1,100);return {spec,params,clause:parts.length?' WHERE '+parts.join(' AND '):'',page,pageSize};
 }
 async function rows(tx,s,lock=false){const data=await tx.query('SELECT id,'+s.spec.title+',sort_order,updated_at'+(s.spec.version?',version':'')+' FROM '+s.spec.table+s.clause+' ORDER BY id LIMIT 50001'+(lock?' FOR UPDATE':''),s.params);if(data.length>50000)throw failure(409,'ORDER_CAPACITY','排序范围过大，请联系管理员');return data.sort((a,b)=>a.sort_order-b.sort_order||(BigInt(a.id)<BigInt(b.id)?-1:1));}
 function output(all,s){return {total:all.length,page:s.page,pageSize:s.pageSize,items:all.slice((s.page-1)*s.pageSize,s.page*s.pageSize).map((r,i)=>({id:String(r.id),name:r[s.spec.title],sortOrder:r.sort_order,position:(s.page-1)*s.pageSize+i+1}))};}
 router.get('/admin/order/:kind',guard(M),async(req,res)=>{const s=scope(req.params.kind,req.query);const all=await database.transaction(async tx=>{await auth.recheckWeb(tx,req,M);return rows(tx,s);});res.set('ETag',stamp(all));ok(res,output(all,s));});
 // 批量置顶：把选中项按当前相对顺序整体移到列表最前；已在最前则幂等不写。
 router.put('/admin/order/:kind/front',guard(M,true),async(req,res)=>{const s=scope(req.params.kind,req.query);keys(req.body,['ids']);const ids=req.body.ids;
  if(!Array.isArray(ids)||ids.length<1||ids.length>100)throw failure(400,'INVALID_INPUT','请选择1至100项移到最前');const targets=ids.map(v=>String(id(v)));if(new Set(targets).size!==targets.length)throw failure(400,'INVALID_INPUT','选中项不能重复');if(!req.get('if-match'))throw failure(428,'PRECONDITION_REQUIRED','请先读取排序');
  const result=await database.transaction(async tx=>{const actor=await auth.recheckWrite(tx,req,M),all=await rows(tx,s,true);if(stamp(all)!==req.get('if-match'))throw failure(412,'VERSION_CONFLICT','列表已变化，请重新读取');
   // 管理员/超管排序范围包含设计师归属方案；仅已删除等非展示记录会被跳过。
   // 以范围内选中项为准执行，跳过其余项并回传数量，避免误报"内容不存在"。
   const want=new Set(targets),picked=all.filter(r=>want.has(String(r.id))),skipped=targets.length-picked.length;
   if(!picked.length)throw failure(422,'NO_SORTABLE_ITEMS','所选项目均不参与展示排序（已删除项请通过恢复流程处理）');
   // 选中项已是列表最前的连续若干项：不写库，直接返回。
   if(picked.every((r,i)=>r===all[i]))return {all,changed:0,skipped};
   const next=[...picked,...all.filter(r=>!want.has(String(r.id)))];let changed=0;
   for(let n=0;n<next.length;n++){const r=next[n];if(Number(r.sort_order)===n)continue;if(s.spec.version&&Number(r.version)===4294967295)throw failure(409,'VERSION_LIMIT','内容版本已达上限');const cols=['sort_order=?'],params=[n];if(s.spec.version)cols.push('version=version+1');if(s.spec.title==='title'){cols.push('updated_by=?');params.push(actor.id);}await tx.query('UPDATE '+s.spec.table+' SET '+cols.join(',')+' WHERE id=?',[...params,r.id]);changed++;}
   await audit(tx,req,actor,'order.front',s.spec.table,targets[0],{ids:targets,changed,skipped});return {all:await rows(tx,s),changed,skipped};
  });res.set('ETag',stamp(result.all));ok(res,{...output(result.all,s),changed:result.changed,skipped:result.skipped});
 });
 router.put('/admin/order/:kind',guard(M,true),async(req,res)=>{const s=scope(req.params.kind,req.query);keys(req.body,['id','position']);const target=id(req.body.id),position=integer(req.body.position,1,50000);if(!req.get('if-match'))throw failure(428,'PRECONDITION_REQUIRED','请先读取排序');
  const result=await database.transaction(async tx=>{const actor=await auth.recheckWrite(tx,req,M),all=await rows(tx,s,true);if(stamp(all)!==req.get('if-match'))throw failure(412,'VERSION_CONFLICT','列表已变化，请重新读取后排序');const index=all.findIndex(r=>String(r.id)===target);if(index<0||position>all.length)throw missing();if(index===position-1)return {all,changed:0};
   const [moved]=all.splice(index,1);all.splice(position-1,0,moved);let changed=0;
   // 统一规范此范围的槽位，避免原有相同sort_order使拖动后按ID又回到旧顺序。
   for(let n=0;n<all.length;n++){const r=all[n];if(Number(r.sort_order)===n)continue;if(s.spec.version&&Number(r.version)===4294967295)throw failure(409,'VERSION_LIMIT','内容版本已达上限');const cols=['sort_order=?'],params=[n];if(s.spec.version)cols.push('version=version+1');if(s.spec.title==='title'){cols.push('updated_by=?');params.push(actor.id);}await tx.query('UPDATE '+s.spec.table+' SET '+cols.join(',')+' WHERE id=?',[...params,r.id]);changed++;}
   await audit(tx,req,actor,'order.move',s.spec.table,target,{from:index+1,to:position,changed});return {all:await rows(tx,s),changed};
  });res.set('ETag',stamp(result.all));ok(res,{...output(result.all,s),changed:result.changed});
 });return router;
}
