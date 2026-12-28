import {ApiError} from '../api/request.js';
import {validId,requireId,signedOrder} from './material-values.js';
import {displayDesignerName} from './designer-name.js';
export const workStates={draft:'私人草稿',submitted:'待发布（历史提交）',returned:'可修改',published:'已发布',pending:'待发布（历史提交）',approved:'已发布'};
const invalid=message=>{throw new ApiError('INVALID_WORKFLOW',message);};
export const emptyWorkPayload=()=>({title:'',description:null,publicDescription:null,designerName:null,area:null,address:null,sortOrder:0,tagIds:[],media:[],coverMediaId:null,materials:[]});
function text(value,max,field){if(value===null)return null;if(typeof value!=='string'||[...value].length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))invalid(field+'无效或超出字符限制');return value.trim()||null;}
export function workPayload(value){if(!value||typeof value!=='object'||Array.isArray(value))invalid('未取得完整稿件内容，禁止保存');
 const allowed=Object.keys(emptyWorkPayload());if(allowed.some(key=>!Object.hasOwn(value,key))||Object.keys(value).some(key=>!allowed.includes(key)))invalid('稿件字段不完整或含未知字段，禁止覆盖');
 if(!Array.isArray(value.tagIds)||!Array.isArray(value.media)||!Array.isArray(value.materials)||[value.tagIds,value.media,value.materials].some(rows=>rows.length>100))invalid('标签、媒体及材料各最多100项');
 const tagIds=value.tagIds.map(requireId);if(new Set(tagIds).size!==tagIds.length)invalid('标签不能重复');
 const seen=new Set(),media=value.media.map(row=>{if(!row||Object.keys(row).some(k=>!['id','sortOrder','areaTagId'].includes(k)))invalid('媒体集合无效');const id=requireId(row.id);if(seen.has(id))invalid('媒体重复');seen.add(id);const areaTagId=row.areaTagId===undefined||row.areaTagId===null||row.areaTagId===''?null:requireId(row.areaTagId);return{id,sortOrder:signedOrder(row.sortOrder),...(areaTagId?{areaTagId}:{})};});
 const links=new Set(),materials=value.materials.map(row=>{if(!row||Object.keys(row).some(k=>!['materialId','sortOrder'].includes(k)))invalid('材料集合无效');const materialId=requireId(row.materialId);if(links.has(materialId))invalid('材料重复');links.add(materialId);return{materialId,sortOrder:signedOrder(row.sortOrder)};});
 const name=value.designerName;if(name!==null&&name!==''&&(typeof name!=='string'||displayDesignerName(name)!==name.trim()))invalid('公开署名须为单行、最多40个Unicode字符，不能含控制或格式字符');
 if(value.coverMediaId!==null&&(!validId(value.coverMediaId)||!seen.has(value.coverMediaId)))invalid('封面必须属于当前媒体集合');
 return{title:text(value.title,160,'标题')||'',description:text(value.description,12000,'详细介绍'),publicDescription:text(value.publicDescription,1000,'公开简介'),designerName:typeof name==='string'?name.trim()||null:null,area:text(value.area,80,'面积'),address:text(value.address,200,'地址'),sortOrder:signedOrder(value.sortOrder),tagIds,media,coverMediaId:value.coverMediaId,materials};
}
export function workEtag(kind,id,etag){if(!['drafts','reviews'].includes(kind)||!validId(id)||typeof etag!=='string'||!new RegExp('^"'+kind+'-'+id+'-v[1-9][0-9]*"$').test(etag))invalid('未取得当前稿件的真实版本，禁止写入');return etag;}
export function validateWorkDTO(row,kind='drafts'){if(!row||!validId(row.id)||!Number.isSafeInteger(row.version)||row.version<1||!(kind==='drafts'?['draft','submitted','returned','published']:['pending','returned','approved']).includes(row.state)||!Array.isArray(row.mediaAssets)||row.mediaAssets.length>100)invalid('稿件响应不完整，请重新读取');
 if(row.ownerAccountId!==null&&!validId(row.ownerAccountId))invalid('稿件归属响应无效');if(kind==='drafts'&&typeof row.canEdit!=='boolean')invalid('稿件编辑权限未确认');
 const payload=workPayload(row.payload);const seen=new Set();for(const item of row.mediaAssets){if(!item||!validId(item.id)||seen.has(item.id)||!['image','video'].includes(item.kind)||item.purpose!=='business'||item.state!=='ready')invalid('稿件媒体响应不完整');seen.add(item.id);}
 if(payload.media.some(item=>!seen.has(item.id)))invalid('未取得完整媒体预览集合，禁止覆盖');
 let currentPlan=row.currentPlan;if(kind==='drafts'&&currentPlan!==undefined&&currentPlan!==null){if(!validId(currentPlan.id)||currentPlan.id!==row.planId||!Number.isSafeInteger(currentPlan.version)||currentPlan.version<1||!['normal','archived','deleted'].includes(currentPlan.state)||!Array.isArray(currentPlan.mediaAssets)||currentPlan.mediaAssets.length>100)invalid('当前正式版对照未完整确认');const currentPayload=workPayload(currentPlan.payload),currentIds=new Set();for(const item of currentPlan.mediaAssets){if(!item||!validId(item.id)||currentIds.has(item.id)||item.purpose!=='business'||!['image','video'].includes(item.kind))invalid('正式版媒体对照无效');currentIds.add(item.id);}if(currentPayload.media.some(item=>!currentIds.has(item.id)))invalid('正式版媒体对照缺项');currentPlan={...currentPlan,payload:currentPayload};}
 return{...row,payload,...(currentPlan!==undefined?{currentPlan}:{})};
}
export function workPreviewURL(media,{draftId,submissionId}={}){if(!validId(media?.id))return '';const base='/api/v1/admin/designer/media/'+media.id+'/preview';if(validId(draftId))return base+'?draftId='+draftId;if(validId(submissionId))return base+'?submissionId='+submissionId;return base;}
