import {request,ApiError} from './request.js';
import {requireId} from '../utils/material-values.js';
import {watermarkRule,watermarkPreviewLayoutDTO} from '../utils/watermark-values.js';
const version=etag=>{if(!etag)throw new ApiError('VERSION_REQUIRED','请先重新读取真实版本');return etag;};
const templateErrors={WATERMARK_TEMPLATE_DIMENSIONS:'水印图片单边不能超过16,384像素，请等比缩小后重新选择',WATERMARK_TEMPLATE_PIXELS:'水印图片总像素不能超过4,194,304，请等比缩小后重新选择',WATERMARK_TEMPLATE_ANIMATED:'水印须为静态PNG，不支持动画或多帧图片',WATERMARK_TEMPLATE_TRANSPARENT:'水印图片没有可见内容，或等比优化后已不可见；请加粗图案或提高源图不透明度',WATERMARK_TEMPLATE_INVALID_IMAGE:'水印PNG无法完整读取，文件可能损坏；请重新导出后上传',WATERMARK_TEMPLATE_TOO_LARGE:'水印文件或优化后图片超过2MiB，请简化图片后重新选择',FILE_TOO_LARGE:'水印文件不能超过2MiB，请压缩后重新选择'};
export const getWatermarkSettings=async signal=>{try{return await request('/admin/watermark/settings',{signal});}catch(error){if(error.code==='WATERMARK_DISABLED')error.message='水印功能尚未启用，当前业务图片未因本页面而改变。';throw error;}};
export const saveWatermarkSettings=(rule,etag)=>request('/admin/watermark/settings',{method:'PUT',data:{rule:watermarkRule(rule)},ifMatch:version(etag)});
export function uploadWatermarkTemplate(file,etag){
 if(!(file instanceof Blob)||file.type!=='image/png'||file.size<1||file.size>2*1024*1024)throw new ApiError('INVALID_WATERMARK_FILE','请选择不超过2MiB的透明PNG水印');
 const data=new FormData();data.append('file',file);
 return request('/admin/watermark/template',{method:'POST',data,ifMatch:version(etag),timeout:30000}).catch(error=>{if(templateErrors[error.code])error.message=templateErrors[error.code];throw error;});
}
export function previewWatermark(rule,sample,signal){
 const data=new FormData();data.append('rule',JSON.stringify(watermarkRule(rule)));if(sample)data.append('sample',sample);
 return request('/admin/watermark/preview',{method:'POST',data,signal,timeout:30000,responseType:'blob'});
}
export async function previewWatermarkLayout(rule,sample,signal){
 const next=watermarkRule(rule),data=new FormData();data.append('rule',JSON.stringify(next));if(sample)data.append('sample',sample);data.append('output','layout');
 const result=await request('/admin/watermark/preview',{method:'POST',data,signal,timeout:30000});
 return {...result,data:watermarkPreviewLayoutDTO(result,next)};
}
export const listWatermarkGrants=(query,signal)=>request('/admin/watermark/grants',{query,signal});
export const getWatermarkGrant=(id,signal)=>request('/admin/watermark/grants/'+requireId(id),{signal});
export const saveWatermarkGrant=(id,data,etag)=>request('/admin/watermark/grants/'+requireId(id),{method:'PUT',data,ifMatch:version(etag)});
export const getWatermarkAccess=signal=>request('/admin/watermark/access',{signal});
