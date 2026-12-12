// 显式公开媒体的唯一URL合同。客户端DTO、预热与失效屏障必须逐字使用同一地址。
const maxId=18446744073709551615n,maxVersion=4294967295;
const validId=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value)&&BigInt(value)<=maxId;
const version=value=>typeof value==='number'&&Number.isInteger(value)?String(value):value;
const validVersion=value=>typeof value==='string'&&/^[1-9][0-9]{0,9}$/.test(value)&&Number(value)<=maxVersion;
export function publicMediaPath({mediaId,planId,planVersion,watermarkVersion}){
 const media=typeof mediaId==='number'&&Number.isSafeInteger(mediaId)?String(mediaId):mediaId,plan=typeof planId==='number'&&Number.isSafeInteger(planId)?String(planId):planId,v=version(planVersion),wmv=version(watermarkVersion);
 if(!validId(media)||!validId(plan)||!validVersion(v)||!validVersion(wmv))throw new TypeError('公开媒体URL参数无效');
 return '/api/v1/media/'+media+'/content?ownerType=plan&ownerId='+plan+'&size=original&public=1&v='+v+'&wmv='+wmv;
}
export function publicMediaCacheControl(policy){
 const ttl=policy?.enabled===true&&Number.isInteger(policy.ttlSeconds)&&policy.ttlSeconds>=1&&policy.ttlSeconds<=31536000?policy.ttlSeconds:0;
 return ttl?'public, max-age=0, s-maxage='+ttl+', must-revalidate':'public, no-cache, max-age=0, s-maxage=0, must-revalidate';
}
