import {ApiError} from '../api/request.js';
import {validId,requireId,signedOrder} from './material-values.js';
export const designNames={plans:'设计方案',cases:'装修案例'};
const kinds=['label','scene','style'];
export const draftNameField=kind=>({label:'tagNames',scene:'sceneNames',style:'styleNames'})[kind];
export const emptyDesign=()=>({title:'',description:'',publicDescription:'',designerName:'',area:'',address:'',sortOrder:0,label:[],scene:[],style:[],tagNames:[],sceneNames:[],styleNames:[]});
function invalid(message='内容响应不完整，请重新读取；已停止保存'){throw new ApiError('INVALID_CONTENT',message);}
function text(value,max,required=false){if(typeof value!=='string'||[...value].length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)||required&&!value.trim())throw new ApiError('INVALID_INPUT',`请检查必填内容及字符上限（${max}字符）`);return value.trim()||null;}
export function designDraft(row){
 if(!row||!validId(row.id)||!Object.hasOwn(designNames,row.type)||typeof row.title!=='string'||!(row.description===null||typeof row.description==='string')||!Array.isArray(row.tags)||row.tags.length>100)invalid();
 const value={...emptyDesign(),title:row.title,description:row.description||'',publicDescription:row.type==='plans'?row.publicDescription||'':'',designerName:row.type==='plans'?(row.designerName||''):'',area:row.type==='plans'?row.area||'':'',address:row.type==='plans'?row.address||'':'',sortOrder:row.sortOrder},seen=new Set();
 for(const tag of row.tags){if(!tag||!validId(tag.id)||!kinds.includes(tag.kind)||typeof tag.name!=='string'||typeof tag.enabled!=='boolean'||seen.has(tag.id))invalid();seen.add(tag.id);value[tag.kind].push(tag.id);}
 return value;
}
function normalize(draft){
 const tagIds=[];for(const kind of kinds){if(!Array.isArray(draft[kind]))invalid('标签集合无效');tagIds.push(...draft[kind].map(requireId));}
 const pending={};for(const kind of kinds){const field=draftNameField(kind),names=draft[field]||[];if(!Array.isArray(names)||names.some(n=>typeof n!=='string'||!n.trim()||[...n.trim()].length>80||/[\u0000-\u001f]/.test(n)))invalid('新增字典名称须为1～80字符');pending[field]=[...new Set(names.map(n=>n.trim()))];}
 if(tagIds.length+Object.values(pending).flat().length>100||new Set(tagIds).size!==tagIds.length)invalid('标签最多100项且不能重复');
 tagIds.sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);
 return{title:text(draft.title,160,true),description:text(draft.description,12000),sortOrder:signedOrder(draft.sortOrder),tagIds,...pending};
}
function designerName(value){if(value===null||value==='')return null;if(typeof value!=='string'||/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value)||[...value.trim()].length>40)throw new ApiError('INVALID_INPUT','设计师署名须为最多40字符的单行文字');return value.trim()||null;}
export function designChanges(draft,original,type=original?.type){const next=normalize(draft);if(type==='plans'){next.publicDescription=text(draft.publicDescription,1000);next.designerName=designerName(draft.designerName);next.area=text(draft.area||'',80);next.address=text(draft.address||'',200);}if(!original)return next;const before=normalize(designDraft(original));if(type==='plans'){before.publicDescription=text(original.publicDescription||'',1000);before.designerName=designerName(original.designerName);before.area=text(original.area||'',80);before.address=text(original.address||'',200);}return Object.fromEntries(Object.entries(next).filter(([key,value])=>JSON.stringify(value)!==JSON.stringify(before[key])));}
export function designImage(media,type,ownerId){
 if(!Object.hasOwn(designNames,type)||media?.kind!=='image'||!validId(media.id)||!validId(ownerId)||typeof media.url!=='string'||!media.url.startsWith('/api/v1/media/'))return '';
 try{const url=new URL(media.url,'https://same-origin.invalid');return url.origin==='https://same-origin.invalid'&&url.pathname===`/api/v1/media/${media.id}/content`&&!url.hash&&url.searchParams.size===2&&url.searchParams.get('ownerType')===({plans:'plan',cases:'case'})[type]&&url.searchParams.get('ownerId')===ownerId?url.pathname+url.search:'';}catch{return '';}
}
// 对应公开方案列表门槛。后台 cover 只包含正常业务媒体中的图片封面。
export function planCustomerVisibility(plan){
 if(!plan)return {visible:false,label:'不可见',reason:'方案尚未保存'};
 if(plan.state!=='normal')return {visible:false,label:'不可见',reason:plan.state==='archived'?'方案已归档':plan.state==='deleted'?'方案已删除':'方案状态未确认'};
 if(!designImage(plan.cover,'plans',plan.id))return {visible:false,label:'不可见',reason:'未设置有效图片封面'};
 return {visible:true,label:'可见',reason:'正常展示'};
}
// 完整详情关系才能作为PUT基线；不可用项只保留ID、状态、排序，绝不借缓存补齐标题。
export function planLinks(value){
 if(!Array.isArray(value)||value.length>100)invalid('未取得完整有效的材料关联集合，禁止整体替换');
 const seen=new Set();return value.map(link=>{
  if(!link||!validId(link.materialId)||seen.has(link.materialId)||typeof link.available!=='boolean')invalid('材料关联响应异常，禁止整体替换');seen.add(link.materialId);signedOrder(link.sortOrder);
  if(link.available){if(!link.material||link.material.id!==link.materialId||link.material.type!=='materials'||link.material.state!=='normal'||typeof link.material.title!=='string')invalid('正常材料摘要不完整，禁止整体替换');return{materialId:link.materialId,sortOrder:link.sortOrder,available:true,material:link.material};}
  if(!['archived','deleted','unavailable'].includes(link.state))invalid('历史关联状态无效，禁止整体替换');
  return{materialId:link.materialId,sortOrder:link.sortOrder,available:false,state:link.state};
 });
}
export function relationItems(links){if(!Array.isArray(links)||links.length>100)invalid('关联材料最多100项');const seen=new Set();return links.map(link=>{const materialId=requireId(link.materialId);if(seen.has(materialId))invalid('不能重复关联同一材料');seen.add(materialId);return{materialId,sortOrder:signedOrder(link.sortOrder)};}).sort((a,b)=>BigInt(a.materialId)<BigInt(b.materialId)?-1:1);}
export const relationSignature=links=>JSON.stringify(relationItems(links));
export function contentEtag(type,id,etag){if(!Object.hasOwn(designNames,type)||!validId(id)||typeof etag!=='string'||!new RegExp('^"'+type+'-'+id+'-v[1-9][0-9]*"$').test(etag))throw new ApiError('INVALID_VERSION','未取得当前内容的真实ETag，禁止保存');return etag;}
