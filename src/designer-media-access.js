import {W,failure,conflict,id} from './content-common.js';

// 仅供媒体与专用工作流使用；绝不扩展旧全站共享写集合W。
export const MEDIA_ROLES=Object.freeze([...W,'designer']);
const workflowAvailable=()=>failure(503,'DESIGNER_WORKFLOW_DISABLED','设计师工作台暂未开放');
export function requireDesignerMediaEnabled(config,actor){
 if(actor?.role==='designer'&&config.designerWorkflowEnabled!==true)throw workflowAvailable();
}
export function designerMediaScopeSQL(alias,accountId){
 if(typeof alias!=='string'||!/^[a-z][a-z0-9_]*$/i.test(alias))throw new Error('INVALID_MEDIA_ALIAS');
 const owner=id(String(accountId));
 // 仅本人上传或本人可信稿件/快照/正式作品引用；不按created_by或任意全站引用授予权限。
 return {sql:'('+alias+'.uploaded_by=?'
  +' OR EXISTS(SELECT 1 FROM design_plan_work_refs wr JOIN design_plan_drafts d ON d.id=wr.draft_id WHERE wr.media_id='+alias+'.id AND d.owner_account_id=?)'
  +' OR EXISTS(SELECT 1 FROM design_plan_work_refs wr JOIN design_plan_submissions s ON s.id=wr.submission_id WHERE wr.media_id='+alias+'.id AND s.owner_account_id=?)'
  +" OR EXISTS(SELECT 1 FROM media_refs r JOIN design_plans p ON p.id=r.plan_id WHERE r.media_id="+alias+".id AND p.owner_account_id=? AND p.state<>'deleted'))",params:[owner,owner,owner,owner]};
}
export async function assertDesignerMediaAccess(tx,actor,mediaId){
 if(actor?.role!=='designer')return;
 const scope=designerMediaScopeSQL('f',actor.id);
 const [allowed]=await tx.query('SELECT f.id FROM media_files f WHERE f.id=? AND '+scope.sql,[id(String(mediaId)),...scope.params]);
 if(!allowed)throw failure(404,'NOT_FOUND','媒体不存在或不可使用');
}
export async function assertWorkResourceUnused(tx,kind,target){
 const column={media:'media_id',material:'material_id',tag:'tag_id'}[kind];
 if(!column)throw new Error('INVALID_WORK_RESOURCE');
 // 调用者必须先锁资源行FOR UPDATE；草稿/提交引用写入方也先锁该资源，再改引用。
 // 必须做当前读而非快照读，不可在功能关闭时跳过仍存的私有引用。
 const [used]=await tx.query('SELECT id FROM design_plan_work_refs WHERE '+column+'=? LIMIT 1 FOR SHARE',[id(String(target))]);
 if(used)throw conflict('资源仍被设计方案草稿或审核快照引用');
}
