// 显式公开媒体的唯一URL合同。客户端DTO、预热与失效屏障必须逐字使用同一地址。
const maxId=18446744073709551615n,maxVersion=4294967295;
const validId=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value)&&BigInt(value)<=maxId;
const version=value=>typeof value==='number'&&Number.isInteger(value)?String(value):value;
const validVersion=value=>typeof value==='string'&&/^[1-9][0-9]{0,9}$/.test(value)&&Number(value)<=maxVersion;
const stringId=value=>typeof value==='number'&&Number.isSafeInteger(value)?String(value):value;
export const planOriginalScope='public-watermarked-plan-original';
export const planSourceOriginalScope='public-source-plan-original';
export const libraryScope='public-media-library';
export const libraryOwners=Object.freeze(['plan','material','case','home']);
export const libraryScreenOwners=Object.freeze(['plan','material','case']);
export function publicMediaPath({mediaId,planId,planVersion,watermarkVersion}){
 const media=stringId(mediaId),plan=stringId(planId),v=version(planVersion),wmv=version(watermarkVersion);
 if(!validId(media)||!validId(plan)||!validVersion(v)||!validVersion(wmv))throw new TypeError('公开媒体URL参数无效');
 return '/api/v1/media/'+media+'/content?ownerType=plan&ownerId='+plan+'&size=original&public=1&v='+v+'&wmv='+wmv;
}
// 媒体库内所有匿名公开内容（材料/方案/案例/首页的图片及视频）沿用小程序已签发的规范地址。
export function publicLibraryPath({mediaId,ownerType,ownerId,screen=false}){
 const media=stringId(mediaId),owner=stringId(ownerId);
 if(!validId(media)||!validId(owner)||!libraryOwners.includes(ownerType)||typeof screen!=='boolean')throw new TypeError('媒体库公开URL参数无效');
 if(screen&&!libraryScreenOwners.includes(ownerType))throw new TypeError('媒体库公开URL参数无效');
 return '/api/v1/media/'+media+'/content?ownerType='+ownerType+'&ownerId='+owner+(screen?'&size=screen':'');
}
export function publicMediaCacheControl(policy){
 const ttl=policy?.enabled===true&&Number.isInteger(policy.ttlSeconds)&&policy.ttlSeconds>=1&&policy.ttlSeconds<=31536000?policy.ttlSeconds:0;
 return ttl?'public, max-age=0, s-maxage='+ttl+', must-revalidate':'public, no-cache, max-age=0, s-maxage=0, must-revalidate';
}
