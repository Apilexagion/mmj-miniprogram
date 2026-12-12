import {request} from './request.js';
export const login=body=>request('/admin/auth/login',{method:'POST',data:body});
export const session=()=>request('/admin/auth/session');
export const changePassword=body=>request('/admin/auth/password',{method:'PATCH',data:body});
export const logout=()=>request('/auth/logout',{method:'POST'});
