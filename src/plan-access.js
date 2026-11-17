import {failure} from './content-common.js';

// 完整资料引用中的原文件一律受保护，封面只允许匿名读取服务端生成的限尺寸缩略图。
// 防止同一文件通过材料、案例、首页或另一方案的引用绕过授权。
export const protectedMediaSQL=(alias='f')=>`EXISTS(SELECT 1 FROM media_refs pr WHERE pr.media_id=${alias}.id AND pr.plan_id IS NOT NULL)`;
// 复用已有封面标记；不维护第二份图片或把未设封面的方案发布成空详情。
export const publicPlanSQL=(alias='p')=>`${alias}.state='normal' AND EXISTS(SELECT 1 FROM media_refs r JOIN media_files f ON f.id=r.media_id WHERE r.plan_id=${alias}.id AND r.is_cover=1 AND f.purpose='business' AND f.state='ready' AND f.kind='image')`;
export async function requirePlanAccess(tx,auth,req,planId){
 const actor=await auth.recheckCustomer(tx,req);
 const [row]=await tx.query("SELECT p.id FROM design_plans p JOIN customer_design_access a ON a.account_id=? AND a.enabled=1 WHERE p.id=? AND p.state='normal' FOR SHARE",[actor.id,planId]);
 if(!row)throw failure(403,'PLAN_ACCESS_REQUIRED','完整设计资料仅向获授权客户开放，请联系客服申请');
 return actor;
}
