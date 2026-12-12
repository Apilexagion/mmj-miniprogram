import {createHash} from 'node:crypto';
import {isIP} from 'node:net';
import {publicPlanSQL} from './plan-access.js';
import {publicMediaPath} from './public-media.js';
import {failure} from './content-common.js';
import {mediaWatermarkEnabled} from './media-watermark-policy.js';

const maxId=18446744073709551615n,maxVersion=4294967295;
const imageTypes=new Set(['image/jpeg','image/png','image/webp']);
const sha=value=>createHash('sha256').update(value).digest('hex');
const invalid=(code='ESA_URL_INVALID',message='资源地址不符合本站公开媒体规则')=>failure(422,code,message);
const validId=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value)&&BigInt(value)<=maxId;
const stringId=value=>typeof value==='string'?value:Number.isSafeInteger(value)&&value>0?String(value):'';
const validVersion=value=>Number.isInteger(Number(value))&&Number(value)>=1&&Number(value)<=maxVersion;

// 这里再次检查精确主机与URL语法；域名确属所选ESA站点由官方站点记录校验负责。
function domainOrigin(domain){
 if(typeof domain!=='string'||domain.length>253||domain!==domain.trim())throw invalid();
 const host=domain.startsWith('https://')?domain.slice(8).replace(/\/$/,''):domain;
 if(!host||/[\s:/@?#\\%]/.test(host)||host.endsWith('.')||isIP(host)||!host.includes('.'))throw invalid();
 const labels=host.split('.');
 if(labels.some(label=>! /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))throw invalid();
 return 'https://'+host.toLowerCase();
}

/** 只接受本站真实公开媒体入口；不对危险编码做猜测式解码。 */
export function normalizeESAUrl(value,domain){
 const origin=domainOrigin(domain);
 if(typeof value!=='string'||value.length>2048||! /^[\x21-\x7e]+$/.test(value)||/[\\%#]/.test(value))throw invalid();
 const match=/^https:\/\/([^/?#]+)(\/[^?#]*)\?([^?#]+)$/.exec(value);
 if(!match||match[1].toLowerCase()!==origin.slice(8)||/[:@]/.test(match[1]))throw invalid();
 const pathMatch=/^\/api\/v1\/media\/([1-9][0-9]{0,19})\/content$/.exec(match[2]);
 if(!pathMatch||!validId(pathMatch[1]))throw invalid();
 const params=new Map();
 for(const part of match[3].split('&')){
  const pair=/^([a-zA-Z]+)=([a-zA-Z0-9]+)$/.exec(part);
  if(!pair||!['ownerType','ownerId','size','public','v','wmv'].includes(pair[1])||params.has(pair[1]))throw invalid();
  params.set(pair[1],pair[2]);
 }
 const owner=params.get('ownerType');
 if(owner!=='plan'||!validId(params.get('ownerId')))throw invalid();
 const size=params.get('size');
 if(size!=='original')throw invalid();
 const publicFlag=params.get('public'),planVersion=params.get('v');
 if(publicFlag!=='1'||!planVersion||! /^[1-9][0-9]{0,9}$/.test(planVersion)||!validVersion(planVersion))throw invalid();
 const wmv=params.get('wmv');
 if(wmv===undefined||!/^[1-9][0-9]{0,9}$/.test(wmv)||!validVersion(wmv))throw invalid();
 return origin+publicMediaPath({mediaId:pathMatch[1],planId:params.get('ownerId'),planVersion,watermarkVersion:wmv});
}

function watermarkPolicy(value){
 const version=Number(value?.version),templateHash=value?.templateHash;
 if(!validVersion(version)||typeof templateHash!=='string'||! /^[a-f0-9]{64}$/.test(templateHash))return null;
 const fingerprint='watermark-v'+version+'-'+templateHash;
 if(value.fingerprint!==fingerprint)return null;
 return {version,fingerprint};
}
const rowOrder=(a,b)=>{
 for(const key of ['plan_id','owner_id','media_id']){const left=String(a[key]),right=String(b[key]);if(validId(left)&&validId(right)&&left!==right)return BigInt(left)<BigInt(right)?-1:1;}
 return String(a.owner_type).localeCompare(String(b.owner_type));
};

/**
 * 仅提取媒体API明确承诺可共享的匿名公开方案水印原图；不在此放宽源站Cache-Control或ESA规则。
 * eligible是业务资格；执行器仍必须逐次验证源站与站点的真实缓存能力。
 * bytes为媒体记录的源文件大小；水印/缩略图实际传输大小须以真实响应为准。
 */
export async function collectESAResources(config,database,auth,settings,{planId}={}){
 const origin=domainOrigin(settings?.domain);
 if(!validId(stringId(settings?.siteId)))throw invalid('ESA_SITE_REQUIRED','请先选择已验证的ESA站点');
 const target=planId===undefined?null:stringId(planId);
 if(planId!==undefined&&!validId(target))throw invalid('ESA_PLAN_INVALID','方案编号无效');
 if(!database||typeof database.transaction!=='function')throw new TypeError('资源提取需要事务数据库');
 const snapshot=await database.transaction(async tx=>{
  let policy=null,watermarkFailure=config?.watermarkEnabled===true?'WATERMARK_UNAVAILABLE':'WATERMARK_DISABLED';
  if(config?.watermarkEnabled===true&&typeof auth?.watermark?.snapshot==='function'){
   try{policy=watermarkPolicy(await auth.watermark.snapshot(tx));}catch{/* 水印读取故障时保留清单并关闭图片预热资格。 */}
  }
  if(policy)watermarkFailure=null;
  const select="p.id AS plan_id,p.title AS plan_title,p.version AS plan_version,p.state AS plan_state,f.id AS media_id,f.storage_key,f.kind,f.mime_type,f.size_bytes,f.state AS media_state,f.purpose,f.watermark_enabled,r.is_cover";
  // 即使指定方案，也从全局集合选择规范归属；否则共享材料会随查询范围改变增量指纹。
  const direct=await tx.query('SELECT '+select+",'plan' AS owner_type,p.id AS owner_id,p.version AS owner_version,p.state AS owner_state FROM design_plans p JOIN media_refs r ON r.plan_id=p.id JOIN media_files f ON f.id=r.media_id WHERE "+publicPlanSQL('p')+" AND f.state='ready' AND f.purpose='business' ORDER BY p.id,r.sort_order,r.media_id",[]);
  if(!Array.isArray(direct))throw new TypeError('资源查询结果无效');
  return {rows:direct,policy,watermarkFailure};
 });
 const resources=new Map(),available=new Map();
 for(const row of snapshot.rows.sort(rowOrder)){
  const plan=stringId(row.plan_id),media=stringId(row.media_id),owner=stringId(row.owner_id),bytes=Number(row.size_bytes);
  if(!validId(plan)||!validId(media)||!validId(owner)||row.owner_type!=='plan'||owner!==plan||row.plan_state!=='normal'||row.owner_state!=='normal'||row.media_state!=='ready'||row.purpose!=='business'||!validVersion(row.plan_version)||!validVersion(row.owner_version))continue;
  if(typeof row.storage_key!=='string'||! /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,254}$/.test(row.storage_key)||row.storage_key.includes('..')||!Number.isSafeInteger(bytes)||bytes<=0)continue;
  const image=row.kind==='image'&&imageTypes.has(row.mime_type);
  if(!image||bytes>15000000)continue;
  const isCover=row.is_cover===true||row.is_cover===1||row.is_cover==='1';
  let reason=image?snapshot.watermarkFailure:null;
  if(!mediaWatermarkEnabled(row))reason='MEDIA_WATERMARK_DISABLED';
  if(config?.watermarkEnabled===true&&!auth?.watermark)reason='WATERMARK_UNAVAILABLE';
  if(typeof auth?.media?.businessAvailable==='function'){
   const key=media+':'+row.storage_key+':'+bytes;
   if(!available.has(key)){
    let exists=false;
    try{exists=await auth.media.businessAvailable({...row,id:media,state:'ready',size_bytes:row.size_bytes});}catch{/* 文件状态不明确时关闭预热资格。 */}
    available.set(key,exists===true);
   }
   if(!available.get(key))reason='MEDIA_FILE_UNAVAILABLE';
  }
  // 预热必须与小程序实际签发的版本化原图URL逐字节同键；没有可验证水印版本时不构造可缓存地址。
  if(!snapshot.policy)continue;
  const variant='original',fingerprint=sha(JSON.stringify({storageKey:row.storage_key,size:bytes,kind:row.kind,mimeType:row.mime_type,watermark:image?snapshot.policy?.fingerprint??null:null,isCover,planVersion:Number(row.plan_version),ownerType:row.owner_type,ownerId:owner,ownerVersion:Number(row.owner_version),variant,...(!mediaWatermarkEnabled(row)?{watermarkEnabled:false}:{})}));
  const url=origin+publicMediaPath({mediaId:media,planId:owner,planVersion:Number(row.plan_version),watermarkVersion:snapshot.policy.version});
  if(!resources.has(url))resources.set(url,{id:sha(url),planId:plan,planIds:[plan],planTitle:typeof row.plan_title==='string'?row.plan_title:'',mediaId:media,kind:row.kind,variant,url,bytes,fingerprint,planVersion:Number(row.plan_version),watermarkVersion:snapshot.policy.version,eligible:reason===null,reason});
  else if(!resources.get(url).planIds.includes(plan))resources.get(url).planIds.push(plan);
 }
 return [...resources.values()].filter(resource=>target===null||resource.planIds.includes(target));
}
