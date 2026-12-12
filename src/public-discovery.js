import {Router} from 'express';
import {keys,id,missing,createContentTools} from './content-common.js';
import {materialDTO} from './materials.js';
import {designDTO} from './designs.js';
import {publicPlanSQL} from './plan-access.js';
// 聚合只返回公开内容与总数，永不返回收藏账号、关系行或微信标识。
export function createPublicDiscovery(config,database,auth){
 const router=Router(),{ok}=createContentTools(config,database,auth);
 router.get('/rankings/:type',async(req,res)=>{
  keys(req.query,[]);const type=req.params.type;if(!['materials','plans'].includes(type))throw missing();
  const table=type==='materials'?'materials':'design_plans',column=type==='materials'?'material_id':'plan_id';
  const data=await database.transaction(async tx=>{
   const rows=await tx.query(`SELECT c.*,COALESCE(r.favorite_count,0) AS favorite_count FROM ${table} c LEFT JOIN (SELECT f.${column} AS target,COUNT(*) AS favorite_count FROM favorites f JOIN accounts a ON a.id=f.account_id AND a.role='customer' AND a.status='active' WHERE f.${column} IS NOT NULL GROUP BY f.${column}) r ON r.target=c.id WHERE ${type==='plans'?publicPlanSQL('c'):"c.state='normal'"} ORDER BY COALESCE(r.favorite_count,0) DESC,c.id ASC LIMIT 5`);
   if(type==='materials')await auth.materialParameters?.load(tx,rows.map(r=>r.id));
   const items=[];for(const row of rows)items.push({...await(type==='materials'?materialDTO(tx,row,false,undefined,auth.watermark,auth.materialParameters):designDTO(tx,'plans',row,false,false,false,false,undefined,auth.watermark,auth.materialParameters)),favoriteCount:Number(row.favorite_count)});return {type,items};
  });ok(res,data);
 });
 router.get('/contents/materials/:id/plans',async(req,res)=>{
  keys(req.query,['page','pageSize']);const target=id(req.params.id),{page,pageSize}=createContentTools(config,database,auth).pagination(req.query);
  const data=await database.transaction(async tx=>{const [m]=await tx.query("SELECT id FROM materials WHERE id=? AND state='normal'",[target]);if(!m)throw missing();
   const [count]=await tx.query('SELECT COUNT(*) AS n FROM plan_materials pm JOIN design_plans p ON p.id=pm.plan_id WHERE pm.material_id=? AND '+publicPlanSQL('p'),[target]);
   const rows=await tx.query('SELECT p.* FROM plan_materials pm JOIN design_plans p ON p.id=pm.plan_id WHERE pm.material_id=? AND '+publicPlanSQL('p')+' ORDER BY pm.sort_order,p.id LIMIT ? OFFSET ?',[target,pageSize,(page-1)*pageSize]);
   const items=[];for(const row of rows)items.push(await designDTO(tx,'plans',row,false,false,false,false,undefined,auth.watermark,auth.materialParameters));return {items,total:Number(count.n),page,pageSize};});ok(res,data);
 });return router;
}
