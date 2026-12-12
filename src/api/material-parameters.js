import {request} from './request.js';
export const getMaterialParameterSettings=signal=>request('/admin/material-parameter-settings',{signal});
export const saveMaterialParameterSettings=(visibleKeys,etag)=>request('/admin/material-parameter-settings',{method:'PATCH',data:{visibleKeys},ifMatch:etag});
