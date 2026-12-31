import {Router} from 'express';
import {contentType,createContentTools,keys,id,own,invalid,missing,mapped} from './content-common.js';
import {materialDTO} from './materials.js';
import {designDTO} from './designs.js';
import {publicPlanSQL} from './plan-access.js';

export function createFavorites(config,database,auth){
 const router=Router(),{pagination,ok}=createContentTools(config,database,auth);
 const customer=auth.requireMini||auth.requireIdentity({channel:'mini',roles:['customer']});
 const typeOf=value=>{if(typeof value!=='string')throw invalid();return contentType(value);};
 const emptyBody=req=>{
  if(req.body===undefined&&(Number(req.get('content-length')||0)>0||req.get('transfer-encoding')))throw invalid();
  keys(req.body??{},[]);
 };
 router.get('/me/favorites/status',customer,async(req,res)=>{
  keys(req.query,['type','id','ids']);
  emptyBody(req);
  const {column}=typeOf(req.query.type),batch=own(req.query,'ids');
  if(batch&&own(req.query,'id'))throw invalid();
  const targets=batch?(typeof req.query.ids==='string'?req.query.ids.split(',').map(id):[]):[id(req.query.id)];
  if(!targets.length||targets.length>100||new Set(targets).size!==targets.length)throw invalid();
  const favorited=await database.transaction(async tx=>{
   const {id:accountId}=await auth.recheckCustomer(tx,req);
   const matches=await tx.query('SELECT '+column+' AS target FROM favorites WHERE account_id=? AND '+column+' IN ('+targets.map(()=>'?').join(',')+')',[accountId,...targets]);
   const found=new Set(matches.map(row=>String(row.target)));return batch?Object.fromEntries(targets.map(target=>[target,found.has(target)])):found.has(targets[0]);
  });
  res.set({'Cache-Control':'private, no-store','Vary':'Authorization, Cookie'});ok(res,batch?{statuses:favorited}:{favorited});
 });
 router.get('/me/favorites',customer,async(req,res)=>{
  keys(req.query,['type','page','pageSize']);emptyBody(req);
  const {page,pageSize}=pagination(req.query),selection=own(req.query,'type')?typeOf(req.query.type):null;
  const data=await database.transaction(async tx=>{
   const a=await auth.recheckCustomer(tx,req),where='account_id=?'+(selection?' AND '+selection.column+' IS NOT NULL':'');
   // total与/me均统计本人关系，含不可用占位项；不输出收藏内部行ID、账号ID或原始列名。
   const [count]=await tx.query('SELECT COUNT(*) AS n FROM favorites WHERE '+where,[a.id]);
   const rows=await tx.query('SELECT material_id,plan_id,case_id FROM favorites WHERE '+where+' ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?',[a.id,pageSize,(page-1)*pageSize]);
   await auth.materialParameters?.load(tx,rows.filter(r=>r.material_id!==null).map(r=>r.material_id));
   const items=[];
   for(const row of rows){
    const type=row.material_id!==null?'materials':row.plan_id!==null?'plans':'cases',mapping=contentType(type),target=String(row[mapping.column]);
    const [content]=await tx.query('SELECT c.* FROM '+mapping.table+' c WHERE c.id=? AND '+(type==='plans'?publicPlanSQL('c'):"c.state='normal'"),[target]);
    if(!content){items.push({type,id:target,available:false});continue;}
    items.push({type,id:target,available:true,content:type==='materials'?await materialDTO(tx,content,false,undefined,auth.watermark,auth.materialParameters):await designDTO(tx,type,content,false,false,false,false,undefined,auth.watermark,auth.materialParameters)});
   }
   return {items,page,pageSize,total:Number(count.n)};
  });ok(res,data);
 });
 router.put('/me/favorites/:type/:id',customer,async(req,res)=>{
  const type=req.params.type,{table,column}=typeOf(type),target=id(req.params.id);keys(req.query,[]);emptyBody(req);
  await database.transaction(async tx=>{
   const a=await auth.recheckCustomer(tx,req);
   const [row]=await tx.query('SELECT id,state FROM '+table+' WHERE id=? FOR UPDATE',[target]);
   if(!row||row.state!=='normal')throw missing();
   try{await tx.query('INSERT INTO favorites(account_id,'+column+') VALUES (?,?)',[a.id,target]);}
   catch(e){
    if(e.code!=='ER_DUP_ENTRY')throw e;
    // 只确认本人的同一目标，绝不以广义upsert更新任何其他行；唯一约束是最终防线。
    const [existing]=await tx.query('SELECT id FROM favorites WHERE account_id=? AND '+column+'=? FOR UPDATE',[a.id,target]);
    if(!existing)throw e;
   }
  });ok(res,{type,id:target,favorited:true});
 });
 router.delete('/me/favorites/:type/:id',customer,async(req,res)=>{
  const {column}=typeOf(req.params.type),target=id(req.params.id);keys(req.query,[]);emptyBody(req);
  await database.transaction(async tx=>{
   const a=await auth.recheckCustomer(tx,req);
   await tx.query('DELETE FROM favorites WHERE account_id=? AND '+column+'=?',[a.id,target]);
  });res.status(204).end();
 });
 router.use((e,_req,_res,next)=>next(mapped(e)));
 return router;
}
