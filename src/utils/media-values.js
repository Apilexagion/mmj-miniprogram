import {ApiError} from '../api/request.js';
import {validId,requireId,signedOrder} from './material-values.js';
export const ownerTypes={materials:'material',plans:'plan',cases:'case',home:'home'};
function invalid(message){throw new ApiError('INVALID_MEDIA_DATA',message);}
export function checkFile(file){
 if(!file||typeof file.name!=='string'||!Number.isSafeInteger(file.size)||file.size<=0)invalid('请选择一个非空文件');
 const ext=file.name.split('.').pop().toLowerCase(),image=['jpg','jpeg','png','webp'].includes(ext),video=ext==='mp4';
 if(!image&&!video)invalid('只允许JPG、PNG、WebP或MP4');
 if(file.size>(image?15000000:200000000))invalid(image?'图片最多15,000,000字节':'视频最多200,000,000字节');
 // 扩展名和浏览器MIME仅作预检查，实际签名、尺寸和MP4结构由服务端确认。
 return file;
}
export function mediaUploadData(file,{watermarkEnabled=true}={}){
 checkFile(file);if(typeof watermarkEnabled!=='boolean')invalid('请选择有效的图片水印设置');
 const data=new FormData();data.append('file',file);
 if(!file.name.toLowerCase().endsWith('.mp4'))data.append('watermarkEnabled',String(watermarkEnabled));
 return data;
}
export function confirmUploadPolicy(result,data){
 const expected=data.get('watermarkEnabled');
 if(expected!==null&&result.data?.watermarkEnabled!==(expected==='true'))throw new ApiError('INVALID_MEDIA_POLICY','上传水印设置未确认，请刷新核查媒体',{requestId:result.requestId});
 return result;
}
export function mediaURL(media,type,id){
 if(!media||!validId(media.id)||typeof media.url!=='string'||!Object.hasOwn(ownerTypes,type)||!validId(id))return '';
 try{const u=new URL(media.url,'https://same-origin.invalid');return u.origin==='https://same-origin.invalid'&&u.pathname===`/api/v1/media/${media.id}/content`&&u.searchParams.size===2&&!u.hash&&u.searchParams.get('ownerType')===ownerTypes[type]&&u.searchParams.get('ownerId')===id?u.pathname+u.search:'';}catch{return '';}
}
export const unreferencedURL=row=>row?.state==='ready'&&validId(row.id)&&row.references?.total===0?'/api/v1/media/'+row.id+'/content':'';
// 仅构造同源后台地址；真正的用途/角色/文件状态边界由服务端执行，URL不含令牌或存储路径。
export function businessPreviewURL(row){
 if(!validId(row?.id)||!['image','video'].includes(row.kind)||(row.purpose&&row.purpose!=='business')||(row.state&&row.state!=='ready'))return '';
 if(row.adminPreviewUrl!==undefined){const match=/^\/api\/v1\/admin\/contents\/plans\/([1-9]\d{0,19})(?:\/materials\/([1-9]\d{0,19}))?\/media\/([1-9]\d{0,19})\/preview$/.exec(row.adminPreviewUrl);return match&&validId(match[1])&&(!match[2]||validId(match[2]))&&match[3]===row.id?row.adminPreviewUrl:'';}
 return '/api/v1/admin/media/'+row.id+'/preview';
}
export const codecHint=row=>row?.kind==='video'&&(!/^(avc1|avc3)/.test(row.videoCodec||'')||(row.audioCodec&&!/^mp4a\.40\./.test(row.audioCodec)))?'当前编码可能不受浏览器支持；建议H.264/AAC，服务端不转码。':'';
export function mediaCollection(content,type){
 if(!content||!validId(content.id)||!Array.isArray(content.media)||content.media.length>100)invalid('未取得完整媒体集合，禁止替换');
 const seen=new Set(),items=content.media.map(m=>{
  if(!m||!validId(m.id)||seen.has(m.id)||!['image','video'].includes(m.kind)||!mediaURL(m,type,content.id))invalid('媒体响应不完整或所有者不符，禁止替换');
  if(!(m.kind==='image'?['image/jpeg','image/png','image/webp'].includes(m.mimeType):m.mimeType==='video/mp4'))invalid('媒体类型无效');
  seen.add(m.id);signedOrder(m.sortOrder);return {...m};
 });
 const coverMediaId=content.cover===null?null:content.cover?.id;
 if(coverMediaId!==null&&!items.some(m=>m.id===coverMediaId&&m.kind==='image'))invalid('封面与完整图片集合不一致，禁止替换');
 return{items,coverMediaId};
}
export function mediaBody(items,coverMediaId){
 if(!Array.isArray(items)||items.length>100)invalid('媒体最多100项');
 const seen=new Set(),media=items.map(m=>{const id=requireId(m.id);if(seen.has(id)||!['image','video'].includes(m.kind))invalid('媒体不能重复且类型必须合法');seen.add(id);const areaTagId=Object.hasOwn(m,'areaTagId')?(m.areaTagId===null||m.areaTagId===''?null:requireId(m.areaTagId)):undefined;if(areaTagId&&m.kind!=='image')invalid('仅图片可设置区域标签');return{id,sortOrder:signedOrder(m.sortOrder),...(areaTagId===undefined?{}:{areaTagId})};});
 if(coverMediaId!==null&&(!validId(coverMediaId)||!items.some(m=>m.id===coverMediaId&&m.kind==='image')))invalid('封面必须是当前集合中的图片');
 return{media,coverMediaId};
}
export function mediaSignature(items,cover){const body=mediaBody(items,cover);body.media.sort((a,b)=>BigInt(a.id)<BigInt(b.id)?-1:1);return JSON.stringify(body);}
