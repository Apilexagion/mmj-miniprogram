import {request,ApiError} from './request.js';
import {requireId} from '../utils/material-values.js';
import {session} from '../state/session.js';
function path(kind){if(!['categories','brands','tags','material-options'].includes(kind))throw new ApiError('INVALID_DICTIONARY','字典类型无效');return '/admin/dictionaries/'+kind;}
export async function listDictionary(kind,query={},signal){
 if(session.user?.role==='designer'&&kind==='tags'){
  const r=await request('/admin/designer/catalog',{signal}),page=Number(query.page||1),pageSize=Number(query.pageSize||20);
  if(!Array.isArray(r.data?.tags)||!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>100)throw new ApiError('INVALID_DICTIONARY','候选目录响应无效');
  const rows=r.data.tags.filter(row=>(!query.kind||row.kind===query.kind)&&(!query.q||row.name.includes(query.q))).map(row=>({...row,enabled:true}));
  return {...r,data:{items:rows.slice((page-1)*pageSize,page*pageSize),total:rows.length,page,pageSize}};
 }
 return request(path(kind),{query,signal});
}
export const createDictionary=(kind,data)=>request(path(kind),{method:'POST',data});
export const updateDictionary=(kind,id,data,etag)=>request(path(kind)+'/'+requireId(id),{method:'PATCH',data,ifMatch:etag});
export const deleteDictionary=(kind,id,etag)=>request(path(kind)+'/'+requireId(id),{method:'DELETE',ifMatch:etag});
export const updateMaterialOption=(row,data)=>request(path('material-options')+'/'+requireId(row.id),{method:'PATCH',data,ifMatch:`"material-option-${row.id}-v${row.version}"`});
// 只查找当前引用的元信息，不把第一页当完整字典。最多1000个候选，超出时明确失败。
export async function findDictionary(kind,id,name,query={},signal){
 requireId(id);
 for(let page=1;page<=10;page++){
  const {data}=await listDictionary(kind,{...query,...(name?{q:name}:{}),page,pageSize:100},signal);
  const found=data.items.find(row=>row.id===id);if(found)return found;
  if(page*data.pageSize>=data.total)break;
 }
 throw new ApiError('DICTIONARY_LOOKUP_FAILED','未取得当前引用的完整字典信息；原引用保留，请重试或缩小查询范围');
}
