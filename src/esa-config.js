import {createHash,randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
import {mkdir,open,lstat,realpath} from 'node:fs/promises';
import path from 'node:path';
import {failure,keys,own} from './content-common.js';

export const esaDefaults=Object.freeze({siteId:null,domain:'',autoPreload:true,workerEnabled:true,publicMutationGuardEnabled:false,publicCacheEnabled:true,publicCacheMediaIds:[],edgeCacheTtlSeconds:31536000,dailyPreloadLimit:10000,dailyPurgeLimit:1000,batchSize:20,requestsPerMinute:10,maxAttempts:3,preloadConcurrency:1,preloadIntervalSeconds:10,preloadPaused:false});
export const esaTables=Object.freeze(['esa_cache_settings','esa_cache_resources','esa_cache_jobs','esa_cache_batches','esa_cache_items','esa_cache_logs']);
export const esaRights=Object.freeze(Object.fromEntries(esaTables.map(t=>[t,t==='esa_cache_logs'?['SELECT','INSERT']:['SELECT','INSERT','UPDATE']])));
export const esaHash=v=>createHash('sha256').update(v).digest('hex');
export const parseJSON=v=>typeof v==='string'?JSON.parse(v):v;
export const esaStamp=v=>'"esa-settings-v'+v+'"';
export const uuidPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const safeCode=(value,fallback='ESA_REQUEST_FAILED')=>typeof value==='string'&&/^[A-Za-z0-9_.-]{1,80}$/.test(value)?value:fallback;
export const originWarning='公开可访问不等于允许共享缓存。提交前会逐URL核验当前业务资格与源站响应；private,no-store等禁止共享缓存的资源不会预热。ESA提交成功也不等于节点已缓存或访问已提速。';
export function esaResourcePolicy(resource,config){
 const businessEligible=resource.eligible===true,enabled=config.publicCacheEnabled===true,withinScope=!config.publicCacheMediaIds?.length||config.publicCacheMediaIds.includes(String(resource.mediaId));
 return {...resource,businessEligible,eligible:businessEligible&&enabled&&withinScope,reason:!businessEligible?resource.reason:!enabled?'PUBLIC_CACHE_DISABLED':!withinScope?'PUBLIC_CACHE_OUTSIDE_SCOPE':null};
}
export function normalizeESASettings(body,current=esaDefaults){
 keys(body,[...Object.keys(esaDefaults),'accessKeyId','accessKeySecret']);const next={...esaDefaults,...current};
 for(const name of ['autoPreload','workerEnabled','publicMutationGuardEnabled','publicCacheEnabled','preloadPaused'])if(own(body,name)){if(typeof body[name]!=='boolean')throw failure(400,'INVALID_INPUT','开关值无效');next[name]=body[name];}
 if(own(body,'edgeCacheTtlSeconds')){if(!Number.isInteger(body.edgeCacheTtlSeconds)||body.edgeCacheTtlSeconds<60||body.edgeCacheTtlSeconds>31536000)throw failure(400,'INVALID_INPUT','边缘缓存有效期须为60至31536000秒');next.edgeCacheTtlSeconds=body.edgeCacheTtlSeconds;}
 if(own(body,'publicCacheMediaIds')){const ids=body.publicCacheMediaIds;if(!Array.isArray(ids)||ids.length>1000||ids.some(value=>typeof value!=='string'||! /^[1-9]\d{0,19}$/.test(value)||BigInt(value)>18446744073709551615n))throw failure(400,'INVALID_INPUT','公开缓存试点须为不超过1000个媒体编号');next.publicCacheMediaIds=[...new Set(ids)].sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);}
 for(const [name,min,max]of [['dailyPreloadLimit',0,1000000],['dailyPurgeLimit',0,1000000],['batchSize',1,100],['requestsPerMinute',1,60],['maxAttempts',1,10],['preloadConcurrency',1,2],['preloadIntervalSeconds',0,3600]])if(own(body,name)){
  if(!Number.isInteger(body[name])||body[name]<min||body[name]>max)throw failure(400,'INVALID_INPUT','队列限额或重试参数超出范围');next[name]=body[name];
 }
 if(own(body,'siteId')){const v=body.siteId;if(v!==null&&v!==''&&(typeof v!=='string'||! /^[1-9]\d{0,15}$/.test(v)||!Number.isSafeInteger(Number(v))))throw failure(400,'INVALID_SITE','站点ID无效');next.siteId=v||null;}
 if(own(body,'domain')){const v=body.domain;if(typeof v!=='string'||v.length>253||v&&(!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(v)||v!==v.toLowerCase()))throw failure(400,'INVALID_DOMAIN','请选择站点中已加速的精确域名');next.domain=v;}
 const changeKey=Boolean(body.accessKeyId||body.accessKeySecret);
 if(changeKey&&(typeof body.accessKeyId!=='string'||! /^[A-Za-z0-9]{8,128}$/.test(body.accessKeyId)||typeof body.accessKeySecret!=='string'||! /^[A-Za-z0-9+/=_-]{16,256}$/.test(body.accessKeySecret)))throw failure(400,'INVALID_CREDENTIALS','更换密钥时须同时填写有效的AccessKey ID和Secret');
 return {config:next,credentials:changeKey?{accessKeyId:body.accessKeyId,accessKeySecret:body.accessKeySecret}:null};
}

// 密钥仅驻留服务端受限持久化目录；数据库/浏览器/日志均不保存明文Secret。
export function createESAVault(uploadDir){
 let loading;
 async function key(create=false){
  if(!loading)loading=(async()=>{
   if(!path.isAbsolute(uploadDir??''))throw Error('ESA_KEY_STORAGE_UNAVAILABLE');
   const root=path.resolve(uploadDir),st=await lstat(root);if(!st.isDirectory()||st.isSymbolicLink()||path.resolve(await realpath(root))!==root)throw Error('ESA_KEY_STORAGE_UNAVAILABLE');
   const dir=path.join(root,'esa-cache');if(create)await mkdir(dir,{recursive:true,mode:0o700});
   const ds=await lstat(dir);if(!ds.isDirectory()||ds.isSymbolicLink()||path.resolve(await realpath(dir))!==dir)throw Error('ESA_KEY_STORAGE_UNAVAILABLE');
   const file=path.join(dir,'master.key');let handle;
   if(create)try{handle=await open(file,'wx',0o600);await handle.writeFile(randomBytes(32));await handle.sync();}catch(e){if(e.code!=='EEXIST')throw e;}finally{await handle?.close();}
   const s=await lstat(file);if(!s.isFile()||s.isSymbolicLink()||s.size!==32||path.resolve(await realpath(file))!==file)throw Error('ESA_KEY_STORAGE_UNAVAILABLE');
   handle=await open(file,'r');try{return await handle.readFile();}finally{await handle.close();}
  })().catch(e=>{loading=null;throw e;});return loading;
 }
 return {
  async seal(credentials){const k=await key(true),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',k,iv);cipher.setAAD(Buffer.from('mmj-esa-cache-v1'));const bytes=Buffer.concat([cipher.update(JSON.stringify(credentials),'utf8'),cipher.final()]);return JSON.stringify({v:1,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:bytes.toString('base64')});},
  async unseal(value){try{const e=parseJSON(value);if(e.v!==1||typeof e.data!=='string'||e.data.length>2048)throw Error();const decipher=createDecipheriv('aes-256-gcm',await key(),Buffer.from(e.iv,'base64'));decipher.setAAD(Buffer.from('mmj-esa-cache-v1'));decipher.setAuthTag(Buffer.from(e.tag,'base64'));const result=JSON.parse(Buffer.concat([decipher.update(Buffer.from(e.data,'base64')),decipher.final()]).toString());if(typeof result.accessKeyId!=='string'||typeof result.accessKeySecret!=='string')throw Error();return result;}catch{throw failure(503,'ESA_CREDENTIALS_UNAVAILABLE','服务端密钥不可读取，请核对受保护密钥备份后重新配置');}},
  async mask(value){if(!value)return '';const c=await this.unseal(value);return c.accessKeyId.slice(0,4)+'••••'+c.accessKeyId.slice(-4);}
 };
}
