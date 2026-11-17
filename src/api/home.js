import {request} from './request.js';
export const getHome=signal=>request('/admin/home',{signal});
export const saveHome=(items,etag)=>request('/admin/home',{method:'PUT',data:{items},ifMatch:etag});
