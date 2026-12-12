import {contentMediaDTO} from './media.js';
import {publicPlanSQL,protectedMediaSQL} from './plan-access.js';
export async function homeModuleDefinitions(tx){
 const categories=await tx.query('SELECT id,name FROM material_categories WHERE parent_id IS NULL AND enabled=1 ORDER BY sort_order,id LIMIT 4');
 return [{key:'hot_materials',title:'热门材料',type:'materials',sortOrder:0},{key:'hot_plans',title:'爆款方案',type:'plans',sortOrder:10},...categories.map((c,i)=>({sortOrder:i*10,key:'category:'+c.id,title:c.name,type:'materials',categoryId:String(c.id)}))];
}
export async function resolveModuleCover(tx,definition,mode,auth){
 const plans=definition.type==='plans',table=plans?'design_plans':'materials',column=plans?'plan_id':'material_id',params=[];
 const where=[plans?publicPlanSQL('c'):"c.state='normal'",`EXISTS(SELECT 1 FROM media_refs cr JOIN media_files f ON f.id=cr.media_id WHERE cr.${column}=c.id AND cr.is_cover=1 AND f.state='ready' AND f.purpose='business' AND f.kind='image'${plans?'':' AND NOT '+protectedMediaSQL()})`];
 if(definition.categoryId){where.push('(c.category_id=? OR c.category_id IN (SELECT id FROM material_categories WHERE parent_id=? AND enabled=1))');params.push(definition.categoryId,definition.categoryId);}
 const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const order=mode==='random'?"SHA2(CONCAT(?,':',c.id),256),c.id":'COALESCE(r.favorite_count,0) DESC,c.id ASC';
 if(mode==='random')params.push(day+':'+definition.key);
 const rows=await tx.query(`SELECT c.id FROM ${table} c LEFT JOIN (SELECT f.${column} AS target,COUNT(*) AS favorite_count FROM favorites f JOIN accounts a ON a.id=f.account_id AND a.role='customer' AND a.status='active' WHERE f.${column} IS NOT NULL GROUP BY f.${column}) r ON r.target=c.id WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 20`,params);
 for(const row of rows){const cover=(await contentMediaDTO(tx,definition.type,String(row.id),false,undefined,false,null,auth.watermark)).cover;if(!cover)continue;const[file]=await tx.query('SELECT * FROM media_files WHERE id=?',[cover.id]);if(await auth.media.imageAvailable(file))return {cover,targetId:String(row.id)};}
 return {cover:null,targetId:null};
}
