import {request,ApiError} from './request.js';
import {requireId} from '../utils/material-values.js';
export const listAccounts=(query,signal)=>request('/admin/accounts',{query,signal});
export const getAccount=(id,signal)=>request('/admin/accounts/'+requireId(id),{signal});
export const createAccount=data=>request('/admin/accounts',{method:'POST',data});
export function updateAccount(id,data,etag){if(!etag)throw new ApiError('VERSION_REQUIRED','没有真实账号快照，请重新读取');return request('/admin/accounts/'+requireId(id),{method:'PATCH',data,ifMatch:etag});}

export function updateAccountCode(id,accountCode,etag,confirmCrossRange=false){if(!etag||typeof accountCode!=='string'||!/^\d{6}$/.test(accountCode))throw new ApiError('INVALID_ACCOUNT_CODE','请填写六位数字编号并读取最新版本');return request('/admin/accounts/'+requireId(id)+'/code',{method:'PATCH',data:{accountCode,confirmCrossRange},ifMatch:etag});}
