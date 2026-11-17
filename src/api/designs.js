import {request,ApiError} from './request.js';
import {requireId} from '../utils/material-values.js';
export function designType(type){if(!['plans','cases'].includes(type))throw new ApiError('INVALID_CONTENT_TYPE','只支持设计方案或装修案例');return type;}
const path=type=>'/admin/contents/'+designType(type);
export const listDesigns=(type,query,signal)=>request(path(type),{query,signal});
export const getDesign=(type,id,signal)=>request(path(type)+'/'+requireId(id),{signal});
export const createDesign=(type,data)=>request(path(type),{method:'POST',data});
export const updateDesign=(type,id,data,etag)=>request(path(type)+'/'+requireId(id),{method:'PATCH',data,ifMatch:etag});
export const designState=(type,id,action,etag)=>request(path(type)+'/'+requireId(id)+'/state',{method:'PATCH',data:{action},ifMatch:etag});
export const deleteDesign=(type,id,etag)=>request(path(type)+'/'+requireId(id),{method:'DELETE',ifMatch:etag});
export const batchDesignState=(type,action,items)=>request(path(type)+'/batch-state',{method:'POST',data:{action,items}});
export const replacePlanMaterials=(id,items,etag)=>request('/admin/plans/'+requireId(id)+'/materials',{method:'PUT',data:{items},ifMatch:etag});
