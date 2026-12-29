import {createHash} from 'node:crypto';
import {isIP} from 'node:net';
import {publicPlanSQL} from './plan-access.js';
import {publicMediaPath,publicLibraryPath,libraryOwners,libraryScreenOwners} from './public-media.js';
import {failure} from './content-common.js';
import {mediaWatermarkEnabled} from './media-watermark-policy.js';

const maxId=18446744073709551615n,maxVersion=4294967295;
const imageTypes=new Set(['image/jpeg','image/png','image/webp']);
const sha=value=>createHash('sha256').update(value).digest('hex');
const invalid=(code='ESA_URL_INVALID',message='资源地址不符合本站公开媒体规则')=>failure(422,code,message);
const validId=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value)&&BigInt(value)<=maxId;
const stringId=value=>typeof value==='string'?value:Number.isSafeInteger(value)&&value>0?String(value):'';
const validVersion=value=>Number.isInteger(Number(value))&&Number(value)>=1&&Number(value)<=maxVersion;
const availabilityTtlMs=30000,availabilityCache=new WeakMap();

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
 if(!libraryOwners.includes(owner)||!validId(params.get('ownerId')))throw invalid();
 const size=params.get('size');
 if(size==='original'&&owner==='plan'&&params.get('public')==='1'){
  const planVersion=params.get('v');
  if(!planVersion||! /^[1-9][0-9]{0,9}$/.test(planVersion)||!validVersion(planVersion))throw invalid();
  const wmv=params.get('wmv');
  if(wmv===undefined||!/^[1-9][0-9]{0,9}$/.test(wmv)||!validVersion(wmv))throw invalid();
  return origin+publicMediaPath({mediaId:pathMatch[1],planId:params.get('ownerId'),planVersion,watermarkVersion:wmv});
 }
 // 媒体库公开地址仅允许无版本参数的匿名只读形态；显式public/v/wmv只属于方案公开原图合同。
 if(size!==undefined&&(size!=='screen'||!libraryScreenOwners.includes(owner)))throw invalid();
 if(['public','v','wmv'].some(key=>params.has(key)))throw invalid();
 return origin+publicLibraryPath({mediaId:pathMatch[1],ownerType:owner,ownerId:params.get('ownerId'),screen:size==='screen'});
}

function watermarkPolicy(value){
 const version=Number(value?.version),templateHash=value?.templateHash;
 if(!validVersion(version)||typeof templateHash!=='string'||! /^[a-f0-9]{64}$/.test(templateHash))return null;
 const fingerprint='watermark-v'+version+'-'+templateHash;
 if(value.fingerprint!==fingerprint)return null;
 return {version,fingerprint};
}
const compareIds=(left,right)=>{const a=stringId(left),b=stringId(right);return validId(a)&&validId(b)?BigInt(a)<BigInt(b)?-1:BigInt(a)>BigInt(b)?1:0:0;};
const rowOrder=(a,b)=>{
 const ownerType=String(a.owner_type).localeCompare(String(b.owner_type));
 if(ownerType)return ownerType;
 const owner=compareIds(a.owner_id,b.owner_id);if(owner)return owner;
 const media=compareIds(a.media_id,b.media_id);return media;
};

const planQuery="SELECT 'plan' AS owner_type,p.id AS owner_id,p.version AS owner_version,p.state AS owner_state,p.title AS owner_title,p.id AS plan_id,p.title AS plan_title,p.version AS plan_version,p.state AS plan_state,f.id AS media_id,f.storage_key,f.kind,f.mime_type,f.size_bytes,f.state AS media_state,f.purpose,f.watermark_enabled,r.is_cover FROM design_plans p JOIN media_refs r ON r.plan_id=p.id JOIN media_files f ON f.id=r.media_id WHERE "+publicPlanSQL('p')+" AND f.state='ready' AND f.purpose='business' ORDER BY p.id,r.sort_order,r.media_id";
const materialQuery="SELECT 'material' AS owner_type,m.id AS owner_id,m.version AS owner_version,m.state AS owner_state,m.title AS owner_title,f.id AS media_id,f.storage_key,f.kind,f.mime_type,f.size_bytes,f.state AS media_state,f.purpose,f.watermark_enabled,r.is_cover FROM materials m JOIN media_refs r ON r.material_id=m.id JOIN media_files f ON f.id=r.media_id WHERE m.state='normal' AND f.state='ready' AND f.purpose='business' AND NOT EXISTS(SELECT 1 FROM media_refs pr WHERE pr.media_id=f.id AND pr.plan_id IS NOT NULL) ORDER BY m.id,r.sort_order,r.media_id";
const caseQuery="SELECT 'case' AS owner_type,c.id AS owner_id,c.version AS owner_version,c.state AS owner_state,c.title AS owner_title,f.id AS media_id,f.storage_key,f.kind,f.mime_type,f.size_bytes,f.state AS media_state,f.purpose,f.watermark_enabled,r.is_cover FROM renovation_cases c JOIN media_refs r ON r.case_id=c.id JOIN media_files f ON f.id=r.media_id WHERE c.state='normal' AND f.state='ready' AND f.purpose='business' AND NOT EXISTS(SELECT 1 FROM media_refs pr WHERE pr.media_id=f.id AND pr.plan_id IS NOT NULL) ORDER BY c.id,r.sort_order,r.media_id";
const homeQuery="SELECT 'home' AS owner_type,h.id AS owner_id,1 AS owner_version,'normal' AS owner_state,COALESCE(h.custom_title,'') AS owner_title,h.material_id AS linked_material_id,m.state AS linked_material_state,h.plan_id AS linked_plan_id,p.state AS linked_plan_state,h.case_id AS linked_case_id,c.state AS linked_case_state,f.id AS media_id,f.storage_key,f.kind,f.mime_type,f.size_bytes,f.state AS media_state,f.purpose,f.watermark_enabled,r.is_cover FROM home_items h JOIN media_refs r ON r.home_item_id=h.id JOIN media_files f ON f.id=r.media_id LEFT JOIN materials m ON m.id=h.material_id LEFT JOIN design_plans p ON p.id=h.plan_id LEFT JOIN renovation_cases c ON c.id=h.case_id WHERE h.enabled=1 AND ((h.kind='banner' AND h.banner_type='custom') OR (h.kind='module' AND h.cover_source='custom')) AND f.state='ready' AND f.purpose='business' AND NOT EXISTS(SELECT 1 FROM media_refs pr WHERE pr.media_id=f.id AND pr.plan_id IS NOT NULL) ORDER BY h.id,r.sort_order,r.media_id";

/**
 * 自动覆盖媒体库中全部匿名公开内容：方案原图/缩略图/封面、材料、案例、首页及视频。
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
  // 即使指定方案，也从全局集合选择规范归属；否则共享材料会随查询范围改变增量指纹。
  const rows=[];
  for(const sql of [planQuery,...(target===null?[materialQuery,caseQuery,homeQuery]:[])]){
   const direct=await tx.query(sql,[]);
   if(!Array.isArray(direct))throw new TypeError('资源查询结果无效');
   rows.push(...direct);
  }
  return {rows,policy,watermarkFailure};
 });
 const resources=new Map(),available=new Map();
 let fileCache=auth?.media&&typeof auth.media==='object'?availabilityCache.get(auth.media):null;
 const now=Date.now();
 if(auth?.media&&typeof auth.media.businessAvailable==='function'&&(!fileCache||now-fileCache.at>availabilityTtlMs)){fileCache={at:now,values:new Map()};availabilityCache.set(auth.media,fileCache);}
 function add(row,{variant,url,bytes,policy,reason,title}){
  const ownerType=String(row.owner_type),owner=stringId(row.owner_id),media=stringId(row.media_id),plan=stringId(row.plan_id);
  const image=row.kind==='image';
  let fingerprint;
  if(ownerType==='plan'&&variant==='original'){
   fingerprint=sha(JSON.stringify({storageKey:row.storage_key,size:bytes,kind:row.kind,mimeType:row.mime_type,watermark:image?policy?.fingerprint??null:null,isCover:isCover(row),planVersion:Number(row.plan_version),ownerType:row.owner_type,ownerId:owner,ownerVersion:Number(row.owner_version),variant,...(!mediaWatermarkEnabled(row)?{watermarkEnabled:false}:{})}));
  }else{
   // 媒体库稳定URL不随内容版本变化：仅源文件、水印策略与归属变化才重新失效/预热。
   fingerprint=sha(JSON.stringify({storageKey:row.storage_key,size:bytes,kind:row.kind,mimeType:row.mime_type,watermark:image?policy?.fingerprint??null:null,ownerType,ownerId:owner,variant}));
  }
  const resource={id:sha(url),planId:ownerType==='plan'?plan:'0',planIds:ownerType==='plan'?[plan]:[],planTitle:title,mediaId:media,kind:row.kind,variant,url,bytes,fingerprint,ownerType,ownerId:owner,...(ownerType==='plan'?{planVersion:Number(row.plan_version)}:{}),watermarkVersion:image?policy?.version??null:null,eligible:reason===null,reason};
  if(!resources.has(url))resources.set(url,resource);
  else if(ownerType==='plan'&&plan&&!resources.get(url).planIds.includes(plan))resources.get(url).planIds.push(plan);
 }
 function isCover(row){return row.is_cover===true||row.is_cover===1||row.is_cover==='1';}
 for(const row of snapshot.rows.sort(rowOrder)){
  const ownerType=String(row.owner_type),media=stringId(row.media_id),owner=stringId(row.owner_id),plan=stringId(row.plan_id),bytes=Number(row.size_bytes);
  if(!libraryOwners.includes(ownerType)||!validId(owner)||!validId(media)||row.media_state!=='ready'||row.purpose!=='business'||!validVersion(row.owner_version))continue;
  if(ownerType==='plan'){
   if(!validId(plan)||owner!==plan||row.plan_state!=='normal'||row.owner_state!=='normal'||!validVersion(row.plan_version))continue;
  }else if(ownerType==='home'){
   if(row.linked_material_id!=null&&row.linked_material_state!=='normal')continue;
   if(row.linked_plan_id!=null&&row.linked_plan_state!=='normal')continue;
   if(row.linked_case_id!=null&&row.linked_case_state!=='normal')continue;
  }else if(row.owner_state!=='normal')continue;
  if(typeof row.storage_key!=='string'||! /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,254}$/.test(row.storage_key)||row.storage_key.includes('..')||!Number.isSafeInteger(bytes)||bytes<=0)continue;
  const image=row.kind==='image'&&imageTypes.has(row.mime_type),video=row.kind==='video'&&row.mime_type==='video/mp4';
  if(!image&&!video)continue;
  if(image&&bytes>15000000)continue;
  if(video&&bytes>200000000)continue;
  const policy=snapshot.policy;
  // 水印图片没有可用水印快照时不构造可缓存地址；视频无需水印版本。
  if(image&&!policy)continue;
  if(!image&&config?.watermarkEnabled===true&&!auth?.watermark)continue;
  let reason=image?snapshot.watermarkFailure:null;
  if(image&&!mediaWatermarkEnabled(row))reason='MEDIA_WATERMARK_DISABLED';
  if(typeof auth?.media?.businessAvailable==='function'){
   const key=media+':'+row.storage_key+':'+bytes;
   if(!available.has(key)){
    if(!fileCache?.values.has(key)){
     let exists=false;
     try{exists=await auth.media.businessAvailable({...row,id:media,state:'ready',size_bytes:row.size_bytes});}catch{/* 文件状态不明确时关闭预热资格。 */}
     fileCache?.values.set(key,exists===true);
     available.set(key,exists===true);
    }else available.set(key,fileCache.values.get(key));
   }
   if(!available.get(key))reason='MEDIA_FILE_UNAVAILABLE';
  }
  const title=typeof row.owner_title==='string'?row.owner_title:typeof row.plan_title==='string'?row.plan_title:'';
  const plain=()=>origin+publicLibraryPath({mediaId:media,ownerType,ownerId:owner,screen:false});
  const screen=()=>origin+publicLibraryPath({mediaId:media,ownerType,ownerId:owner,screen:true});
  if(ownerType==='plan'){
   if(image&&policy){
    // 公开原图必须与小程序实际签发的版本化地址逐字节同键。
    add(row,{variant:'original',url:origin+publicMediaPath({mediaId:media,planId:owner,planVersion:Number(row.plan_version),watermarkVersion:policy.version}),bytes,policy,reason,title});
    add(row,{variant:'screen',url:screen(),bytes,policy,reason,title});
    if(isCover(row))add(row,{variant:'cover',url:plain(),bytes,policy,reason,title});
   }else if(video)add(row,{variant:'video',url:plain(),bytes,policy:null,reason,title});
   continue;
  }
  if(ownerType==='home'){
   if(image)add(row,{variant:'full',url:plain(),bytes,policy,reason,title});
   else if(video)add(row,{variant:'video',url:plain(),bytes,policy:null,reason,title});
   continue;
  }
  if(image){
   add(row,{variant:'full',url:plain(),bytes,policy,reason,title});
   add(row,{variant:'screen',url:screen(),bytes,policy,reason,title});
  }else if(video)add(row,{variant:'video',url:plain(),bytes,policy:null,reason,title});
 }
 return [...resources.values()].filter(resource=>target===null||resource.planIds.includes(target));
}
