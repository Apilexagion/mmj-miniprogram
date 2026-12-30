import https from 'node:https';
import http from 'node:http';
import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
import {libraryScope,planOriginalScope,planSourceOriginalScope} from './public-media.js';

const maxWatermarkVersion=4294967295;
const headerFields=(response,name)=>{
 const key=name.toLowerCase(),distinct=response.headersDistinct?.[key];
 return Array.isArray(distinct)?distinct.map(String):response.headers[key]===undefined?[]:[String(response.headers[key])];
};

// 站点所有权不等于可请求内网。固定解析结果用于TLS连接，禁止重定向和DNS重绑定。
export function publicESAAddress(address){
 const family=isIP(address);if(family===4){const n=address.split('.').map(Number);return !(n[0]===0||n[0]===10||n[0]===127||n[0]>=224||n[0]===169&&n[1]===254||n[0]===172&&n[1]>=16&&n[1]<=31||n[0]===192&&(n[1]===168||n[1]===0||n[1]===2)||n[0]===100&&n[1]>=64&&n[1]<=127||n[0]===198&&(n[1]===18||n[1]===19||n[1]===51)||n[0]===203&&n[1]===0&&n[2]===113);}
 if(family===6){const a=address.toLowerCase();return /^[23][0-9a-f]{0,3}:/.test(a)&&!a.startsWith('2001:db8:');}return false;
}
export async function checkESAOrigin(resource,{resolver=lookup,request,timeoutMs=8000,sourceOrigin,allowESASecurityCookies=false}={}){
 const publicURL=new URL(resource.url);let u=publicURL,localSource=false;
 if(publicURL.protocol!=='https:')return {ok:false,code:'ORIGIN_SOURCE_INVALID',message:'公开媒体预检地址必须使用HTTPS，未发送请求'};
 if(sourceOrigin!==undefined){
  // 仅服务端代码可固定指定同进程监听端口；不接受任意内网、站点设置或用户URL作为回源目标。
  const match=typeof sourceOrigin==='string'&&/^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(sourceOrigin);
  if(!match||Number(match[1])>65535||publicURL.protocol!=='https:'||publicURL.username||publicURL.password||publicURL.hash||!/^\/api\/v1\/media\/[1-9]\d{0,19}\/content$/.test(publicURL.pathname))return {ok:false,code:'ORIGIN_SOURCE_INVALID',message:'本服务源站预检目标配置无效，未发送请求'};
  // 只更换受信origin；公开URL的实际资源路径和完整查询串逐字保留。
  u=new URL(sourceOrigin+publicURL.pathname+publicURL.search);localSource=true;
 }
 const send=request??(u.protocol==='http:'?http.request:https.request),urlWatermarkVersions=u.searchParams.getAll('wmv'),urlPlanVersions=u.searchParams.getAll('v'),publicFlags=u.searchParams.getAll('public'),urlOwners=u.searchParams.getAll('ownerType'),urlOwnerIds=u.searchParams.getAll('ownerId'),urlSizes=u.searchParams.getAll('size'),deadlineMs=Number.isInteger(timeoutMs)&&timeoutMs>0?Math.min(timeoutMs,8000):8000;
 return new Promise(resolve=>{
  let finished=false,req,response;
  const timeout=()=>({ok:false,code:'ORIGIN_TIMEOUT',message:'匿名源站核验超过时间限制，未预热该资源'});
  const unavailable=()=>({ok:false,code:'ORIGIN_UNAVAILABLE',message:'匿名源站连接失败，未预热该资源'});
  const destroy=()=>{try{response?.destroy?.();}catch{/* 清理故障不延长核验期限。 */}try{req?.destroy?.();}catch{/* 请求可能已经关闭。 */}};
  const finish=result=>{if(finished)return;finished=true;clearTimeout(deadline);destroy();resolve(result);};
  // socket timeout只是空闲期限；单独的硬截止覆盖DNS、连接、TLS及慢速响应头。
  const deadline=setTimeout(()=>finish(timeout()),deadlineMs);
  void (async()=>{
   let answers;
   if(localSource)answers=[{address:'127.0.0.1',family:4}];
   else try{answers=await resolver(u.hostname,{all:true,verbatim:true});}catch{answers=[];}
   if(finished)return; // 迟到的DNS结果不得重新打开连接。
   if(!Array.isArray(answers)||!answers.length||answers.some(r=>typeof r?.address!=='string'||(!localSource&&!publicESAAddress(r.address))||isIP(r.address)!==r.family))return finish({ok:false,code:'ORIGIN_DNS_UNSAFE',message:'资源域名未解析到可信公网地址，未发送预热请求'});
   const address=answers[0];
   try{
    req=send(u,{method:'HEAD',agent:false,maxHeaderSize:16384,timeout:deadlineMs,lookup:(_host,options,done)=>done(null,options.all?[address]:address.address,address.family),headers:{'User-Agent':'MMJ-ESA-Cache-Preflight/1','Accept':'*/*','Accept-Encoding':'identity'}},res=>{
     response=res;if(finished){destroy();return;}
     try{
      const cacheControlFields=headerFields(res,'cache-control'),varyFields=headerFields(res,'vary'),etagFields=headerFields(res,'etag'),setCookieFields=headerFields(res,'set-cookie');
      const directives=cacheControlFields.length===1?cacheControlFields[0].split(',').map(value=>value.trim()):[],parsed=new Map();let cacheControlValid=cacheControlFields.length===1&&[4,5].includes(directives.length);
      for(const directive of directives){
       const match=/^([a-z][a-z0-9-]*)(?:\s*=\s*(?:\"([^\"]*)\"|([^\s,\"]+)))?$/i.exec(directive);
       if(!match||parsed.has(match[1].toLowerCase())){cacheControlValid=false;break;}
       parsed.set(match[1].toLowerCase(),match[2]??match[3]??null);
      }
      const sharedTTL=parsed.get('s-maxage'),strict=sharedTTL==='0'&&parsed.size===5&&parsed.get('no-cache')===null,shared=typeof sharedTTL==='string'&&/^[1-9]\d*$/.test(sharedTTL)&&Number.isSafeInteger(Number(sharedTTL))&&Number(sharedTTL)>=60&&Number(sharedTTL)<=31536000&&parsed.size===4;
      cacheControlValid=cacheControlValid&&(strict||shared)&&parsed.get('public')===null&&parsed.get('max-age')==='0'&&parsed.get('must-revalidate')===null;
      const scopeFields=headerFields(res,'x-mmj-cache-scope'),lengthFields=headerFields(res,'content-length'),contentLength=lengthFields.length===1&&/^[1-9]\d*$/.test(lengthFields[0])?Number(lengthFields[0]):NaN,mediaId=/^\/api\/v1\/media\/([1-9]\d{0,19})\/content$/.exec(publicURL.pathname)?.[1];
      const type=String(res.headers['content-type']??'').split(';')[0].toLowerCase(),watermarkVersion=Number(resource.watermarkVersion);
      const scope=scopeFields.length===1?scopeFields[0]:'',urlPublic=publicFlags.length===1&&publicFlags[0]==='1',planOriginal=urlPublic||resource.variant==='original'||urlOwners.length===1&&urlOwners[0]==='plan'&&urlSizes.length===1&&urlSizes[0]==='original';
      // 自带水印方案图（服务端未叠加水印，源图直出）使用独立公开范围与强ETag前缀，仍需匹配版本化原图URL合同。
      const protection=res.headers['x-mmj-media-protection'],sourcePublic=protection==='original';
      const expectedScope=planOriginal?(sourcePublic?planSourceOriginalScope:planOriginalScope):libraryScope;
      const etagPattern=planOriginal?(sourcePublic?'^"plan-source-sha256-v2-'+mediaId+'-([a-f0-9]{64})"$':'^"plan-watermarked-sha256-v2-'+mediaId+'-([a-f0-9]{64})"$'):resource.kind==='video'?'^"media-file-v1-'+mediaId+'-([0-9]+)-([0-9]+)"$':'^"media-sha256-v1-'+mediaId+'-([a-f0-9]{64})"$';
      const etagMatch=etagFields.length===1&&new RegExp(etagPattern).exec(etagFields[0]);res.resume();
      if(res.statusCode!==200)return finish({ok:false,code:res.statusCode===429?'ORIGIN_RATE_LIMITED':[502,503,504].includes(res.statusCode)?'ORIGIN_BUSY':'ORIGIN_NOT_PUBLIC',message:'匿名源站核验未返回200；未预热该资源'});
      // 共享TTL由公开契约及已启用的同步失效屏障负责；预检只接受明确范围和可校验正文。
      const cookiesAllowed=!localSource&&allowESASecurityCookies===true&&setCookieFields.every(value=>/^(?:acw_tc|cdn_sec_tc)=/.test(value));
      if(!cacheControlValid||varyFields.length||setCookieFields.length&&!cookiesAllowed||headerFields(res,'pragma').length||headerFields(res,'expires').length||headerFields(res,'content-encoding').length||!etagMatch||!Number.isSafeInteger(contentLength)||scope!==expectedScope||res.headers['last-modified'])return finish({ok:false,code:'ORIGIN_CACHE_DISABLED',message:'源站缓存头、公开范围或可信正文校验信息不符合公开缓存契约；未预热该资源'});
      if(planOriginal){
       if(resource.kind==='image'&&(!['image/jpeg','image/png','image/webp'].includes(type)||!(sourcePublic||protection==='watermarked')||!Number.isInteger(watermarkVersion)||watermarkVersion<1||watermarkVersion>maxWatermarkVersion||(sourcePublic?headerFields(res,'x-mmj-watermark-version').length>0:String(watermarkVersion)!==res.headers['x-mmj-watermark-version'])||urlWatermarkVersions.length!==1||urlWatermarkVersions[0]!==String(watermarkVersion)||urlPlanVersions.length!==1||!Number.isInteger(Number(resource.planVersion))||Number(resource.planVersion)<1||Number(resource.planVersion)>maxWatermarkVersion||urlPlanVersions[0]!==String(resource.planVersion)||publicFlags.length!==1||publicFlags[0]!=='1'))return finish({ok:false,code:'ORIGIN_WATERMARK_UNCONFIRMED',message:'源站未确认当前版本的公开图片表示，未预热该资源'});
       if(resource.kind==='video'&&type!=='video/mp4')return finish({ok:false,code:'ORIGIN_TYPE_MISMATCH',message:'资源类型与公开媒体记录不符，未预热该资源'});
       return finish({ok:true,expected:{etag:etagFields[0],contentLength,sha256:etagMatch[1]},edgeCacheTtlSeconds:Number(sharedTTL)});
      }
      // 媒体库公开地址不接受版本参数或别名；归属与尺寸必须逐字匹配清单记录。
      const variant=resource.variant,ownerType=urlOwners.length===1?urlOwners[0]:'',ownerId=urlOwnerIds.length===1?urlOwnerIds[0]:'';
      if(publicFlags.length||urlWatermarkVersions.length||urlPlanVersions.length||!['plan','material','case','home'].includes(ownerType)||ownerId!==String(resource.ownerId??'')||ownerType!==String(resource.ownerType??'')||(variant==='screen'?(urlSizes.length!==1||urlSizes[0]!=='screen'):urlSizes.length!==0))return finish({ok:false,code:'ORIGIN_CACHE_DISABLED',message:'媒体库公开地址、归属或尺寸与清单记录不符；未预热该资源'});
      if(resource.kind==='image'){
       if(!['cover','full','screen'].includes(variant)||!['image/jpeg','image/png','image/webp'].includes(type)||!(sourcePublic||protection==='watermarked')||(sourcePublic?headerFields(res,'x-mmj-watermark-version').length>0:!Number.isInteger(watermarkVersion)||watermarkVersion<1||watermarkVersion>maxWatermarkVersion||String(watermarkVersion)!==res.headers['x-mmj-watermark-version']))return finish({ok:false,code:'ORIGIN_WATERMARK_UNCONFIRMED',message:'源站未确认当前版本的公开图片表示，未预热该资源'});
       return finish({ok:true,expected:{etag:etagFields[0],contentLength,sha256:etagMatch[1]},edgeCacheTtlSeconds:Number(sharedTTL)});
      }
      if(resource.kind==='video'){
       if(variant!=='video'||type!=='video/mp4'||!Number.isSafeInteger(Number(resource.bytes))||Number(resource.bytes)!==contentLength)return finish({ok:false,code:'ORIGIN_TYPE_MISMATCH',message:'资源类型与公开媒体记录不符，未预热该资源'});
       return finish({ok:true,expected:{etag:etagFields[0],contentLength},edgeCacheTtlSeconds:Number(sharedTTL)});
      }
      return finish({ok:false,code:'ORIGIN_TYPE_MISMATCH',message:'资源类型与公开媒体记录不符，未预热该资源'});
     }catch{finish(unavailable());}
    });
    req.on('error',()=>finish(unavailable()));req.on('timeout',()=>finish(timeout()));req.on('close',()=>{if(!response)finish(unavailable());});
    // 兼容同步返回响应的测试通道，避免finish早于request返回时遗留socket。
    if(finished){destroy();return;}req.end();
   }catch{finish(unavailable());}
  })().catch(()=>finish(unavailable()));
 });
}

// 本机可信表示与真实公开入口都通过，才允许消耗预热额度；不把ESA安全Cookie当用户身份。
export async function checkESAPreflight(resource,{sourceOrigin,probe=checkESAOrigin}={}){
 const local=await probe(resource,{sourceOrigin});if(!local.ok)return local;
 if(!(local.edgeCacheTtlSeconds>0))return {ok:false,code:'ORIGIN_SHARED_CACHE_DISABLED',message:'该资源尚未启用共享TTL，未提交ESA预热'};
 const ingress=await probe(resource,{allowESASecurityCookies:true});if(!ingress.ok)return {...ingress,code:'INGRESS_'+ingress.code,message:'公开入口缓存契约未通过；请核对Caddy及ESA适用范围，未提交预热'};
 if(ingress.edgeCacheTtlSeconds!==local.edgeCacheTtlSeconds||JSON.stringify(ingress.expected)!==JSON.stringify(local.expected))return {ok:false,code:'INGRESS_REPRESENTATION_MISMATCH',message:'公开入口与本机可信表示不一致，未提交ESA预热'};
 return local;
}
