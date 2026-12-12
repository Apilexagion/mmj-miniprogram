import {request,ApiError} from './request.js';
import {requireId} from '../utils/material-values.js';
import {esaSettingsBody,esaJobBody,esaQuery,esaJobId} from '../utils/esa-values.js';
const path='/admin/esa';
export const getEsaSettings=signal=>request(path+'/settings',{signal});
export function saveEsaSettings(form,etag){if(!etag)throw new ApiError('VERSION_REQUIRED','请先重新读取ESA设置版本');return request(path+'/settings',{method:'PUT',data:esaSettingsBody(form),ifMatch:etag});}
export const testEsaConnection=()=>request(path+'/connection-test',{method:'POST',data:{},timeout:30000});
export const cancelEsaPublicMutation=jobId=>request(path+'/public-mutation/cancel',{method:'POST',data:{jobId:esaJobId(jobId)},timeout:30000});
export const listEsaResources=(query,signal)=>request(path+'/resources',{query:esaQuery(query),signal,timeout:30000});
export const exportEsaResources=(planId,signal)=>request(path+'/export',{query:planId?{planId:requireId(planId)}:{},signal,timeout:30000});
export const createEsaJob=body=>request(path+'/jobs',{method:'POST',data:esaJobBody(body),timeout:30000});
export const listEsaJobs=(query,signal)=>request(path+'/jobs',{query:esaQuery(query),signal});
export const getEsaJob=(id,query,signal)=>request(path+'/jobs/'+esaJobId(id),{query:esaQuery(query),signal});
export const pauseEsaJob=id=>request(path+'/jobs/'+esaJobId(id)+'/pause',{method:'POST',data:{},timeout:30000});
export const resumeEsaJob=id=>request(path+'/jobs/'+esaJobId(id)+'/resume',{method:'POST',data:{},timeout:30000});
export function retryEsaJob(id,operationId){esaJobBody({action:'preload',scope:'all',operationId});return request(path+'/jobs/'+esaJobId(id)+'/retry',{method:'POST',data:{operationId},timeout:30000});}
