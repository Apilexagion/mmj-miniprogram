import {request,ApiError} from './request.js';
import {requireId} from '../utils/material-values.js';
import {mediaUploadData,confirmUploadPolicy} from '../utils/media-values.js';
// 列表与选择器共用可信后端集合；异常响应整体拒绝，不做前端过滤伪装修复。
export async function listMedia(query,signal){const result=await request('/admin/media',{query,signal});if(!Array.isArray(result.data?.items)||result.data.items.some(row=>row.purpose!=='business'))throw new ApiError('INVALID_MEDIA_PURPOSE','业务媒体用途校验失败，请联系管理员',{requestId:result.requestId});return result;}
export async function uploadMedia(file,signal,onUploadProgress,onDigestProgress,options){const data=mediaUploadData(file,options);const result=await request('/admin/media',{method:'POST',data,signal,onUploadProgress,onDigestProgress,timeout:600000});if(result.data?.purpose!=='business')throw new ApiError('INVALID_MEDIA_PURPOSE','上传媒体用途校验失败，请刷新核查',{requestId:result.requestId});return confirmUploadPolicy(result,data);}
export const deleteMedia=id=>request('/admin/media/'+requireId(id),{method:'DELETE'});
// HEAD只读取元信息，不先下载整段视频；后续原生video携带同源HttpOnly Cookie按Range读取。
export async function probeMediaPreview(media,url,signal){
 const id=requireId(media?.id),admin=url===`/api/v1/admin/media/${id}/preview`;
 const owner=new RegExp(`^/api/v1/media/${id}/content\\?ownerType=(material|plan|case|home)&ownerId=[1-9][0-9]{0,19}$`).test(url||'');
  const work=new RegExp(`^/api/v1/admin/designer/media/${id}/preview(?:\\?(?:draftId|submissionId)=[1-9][0-9]{0,19})?$`).test(url||'');
  const plan=new RegExp(`^/api/v1/admin/contents/plans/[1-9][0-9]{0,19}(?:/materials/[1-9][0-9]{0,19})?/media/${id}/preview(?:\\?size=screen)?$`).test(url||'');
  if(!admin&&!owner&&!work&&!plan)throw new ApiError('INVALID_PREVIEW_URL','预览地址不合法');
 const response=await fetch(url,{method:'HEAD',credentials:'same-origin',cache:'no-store',redirect:'error',signal});
 if(!response.ok){if(response.status===429){const seconds=Number(response.headers.get('retry-after'));throw new ApiError('PREVIEW_429',seconds>0?'媒体请求较频繁，请在'+seconds+'秒后重试':'媒体请求较频繁，请稍后重试',{status:429,retryAfter:seconds});}const reasons={FILE_MISSING:'业务媒体文件缺失，请联系管理员核对存储',FILE_ACCESS_DENIED:'服务器无法读取该文件，请联系管理员核对存储权限',FILE_INVALID:'媒体文件与记录不一致，请联系管理员核对'};const messages={401:'登录已失效，请重新登录后预览',403:'没有预览该业务媒体的权限',404:'记录不存在、已删除或当前账号不可访问',415:'文件格式不支持预览',422:'文件格式或记录无效，无法预览',503:'媒体服务暂不可用，请稍后重试'};throw new ApiError('PREVIEW_'+response.status,reasons[response.headers.get('x-mmj-media-error')]||messages[response.status]||'媒体读取失败，请稍后重试',{status:response.status});}
 const mime=response.headers.get('content-type')?.split(';')[0];
 if(!(media.kind==='image'?['image/jpeg','image/png','image/webp'].includes(mime):media.kind==='video'&&mime==='video/mp4'))throw new ApiError('UNSUPPORTED_PREVIEW','文件格式不支持预览');
 return {mimeType:mime,sizeBytes:Number(response.headers.get('content-length')),acceptRanges:response.headers.get('accept-ranges')};
}
