import {ApiError} from '../api/request.js';
import {requireId} from './material-values.js';

const invalid=message=>{throw new ApiError('INVALID_ESA',message);};
const number=(value,name)=>{if(!Number.isSafeInteger(value)||value<0)invalid(`${name}响应无效，请重新读取`);return value;};
const strings=value=>Array.isArray(value)?value.filter(item=>typeof item==='string'):[];
const validSite=value=>typeof value==='string'&&/^[1-9]\d{0,15}$/.test(value)&&Number.isSafeInteger(Number(value));
export const esaCountKeys=['total','queued','submitting','submitted','succeeded','failed','unknown','skipped'];
export const esaStateNames={queued:'排队等待',submitting:'正在提交',submitted:'云端处理或缓存验收中',succeeded:'成功',failed:'失败',unknown:'提交结果待核查',skipped:'已跳过',running:'执行中',completed:'已结束',partial:'部分失败',partial_failed:'部分失败',cancelled:'已取消',pending:'等待处理',blocked:'已暂停',paused:'已暂停新提交'};
export const esaScopeNames={all:'全量',incremental:'增量',plan:'指定方案',resources:'指定资源'};
export const esaVariantNames={cover:'封面缩略图',screen:'屏幕图',full:'完整图',original:'原图',video:'视频'};
export const esaLibraryOwnerNames={plan:'方案',material:'材料',case:'案例',home:'首页'};
export const defaultEsaForm=()=>({accessKeyId:'',accessKeySecret:'',siteId:'',domain:'',autoPreload:true,workerEnabled:true,publicMutationGuardEnabled:false,preloadPaused:false,preloadConcurrency:1,preloadIntervalSeconds:10,publicCacheEnabled:true,publicCacheMediaIds:[],edgeCacheTtlSeconds:31536000,dailyPreloadLimit:10000,dailyPurgeLimit:1000,batchSize:20,requestsPerMinute:10,maxAttempts:3});
export function esaPublicMediaIds(value){
 if(!Array.isArray(value)||value.length>1000)invalid('公开缓存试点最多1000个媒体编号');
 return [...new Set(value.map(requireId))].sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);
}
export function esaCapabilities(value){
 if(value===null||value===undefined)return null;
 if(typeof value!=='object'||!Array.isArray(value.sites)||!Array.isArray(value.domains))invalid('ESA连接能力响应不完整，请重新测试连接');
 const sites=value.sites.map(site=>{if(!site||!validSite(site.id)||typeof site.name!=='string')invalid('ESA站点响应无效');return {...site};});
 return {...value,sites,domains:strings(value.domains),warnings:strings(value.warnings)};
}
export function esaSettingsDTO(result){
 const value=result?.data,etag=result?.etag||value?.etag;
 if(!value||!Number.isSafeInteger(value.version)||value.version<0||typeof etag!=='string'||!/^"[A-Za-z0-9_-]{1,120}"$/.test(etag)||typeof value.configured!=='boolean')invalid('ESA设置或版本响应无效，请重新读取');
 if(!(value.siteId===null||validSite(value.siteId))||typeof value.domain!=='string'||['autoPreload','workerEnabled'].some(key=>typeof value[key]!=='boolean'))invalid('ESA设置响应不完整，请重新读取');
 for(const key of ['dailyPreloadLimit','dailyPurgeLimit','batchSize','requestsPerMinute','maxAttempts'])number(value[key],key);
 const publicCacheEnabled=value.publicCacheEnabled??true,publicCacheMediaIds=esaPublicMediaIds(value.publicCacheMediaIds??[]),edgeCacheTtlSeconds=value.edgeCacheTtlSeconds??31536000;
 if(typeof publicCacheEnabled!=='boolean'||!Number.isSafeInteger(edgeCacheTtlSeconds)||edgeCacheTtlSeconds<60||edgeCacheTtlSeconds>31536000)invalid('公开缓存策略响应无效，请重新读取');
 const preloadPaused=value.preloadPaused??false,preloadConcurrency=value.preloadConcurrency??1,preloadIntervalSeconds=value.preloadIntervalSeconds??10;
 if(typeof preloadPaused!=='boolean'||!Number.isSafeInteger(preloadConcurrency)||preloadConcurrency<1||preloadConcurrency>2||!Number.isSafeInteger(preloadIntervalSeconds)||preloadIntervalSeconds<0||preloadIntervalSeconds>3600)invalid('预热队列控制响应无效，请重新读取');
 let publicMutation=null;if(value.publicMutation!==null&&value.publicMutation!==undefined){if(typeof value.publicMutation!=='object'||typeof value.publicMutation.createdAt!=='string')invalid('公开缓存失效准备响应无效');publicMutation={jobId:esaJobId(value.publicMutation.jobId),createdAt:value.publicMutation.createdAt};}
 const publicMutationGuardEnabled=value.publicMutationGuardEnabled??false;
 if(typeof publicMutationGuardEnabled!=='boolean')invalid('公开失效保护开关响应无效，请重新读取');
 return {...value,preloadPaused,preloadConcurrency,preloadIntervalSeconds,publicCacheEnabled,publicCacheMediaIds,edgeCacheTtlSeconds,publicMutationGuardEnabled,publicMutation,etag,capabilities:esaCapabilities(value.capabilities),warnings:strings(value.warnings)};
}
export function esaSettingsBody(form){
 const body={siteId:form.siteId||null,domain:form.domain,autoPreload:form.autoPreload??true,workerEnabled:form.workerEnabled,publicMutationGuardEnabled:form.publicMutationGuardEnabled??false,preloadPaused:form.preloadPaused??false,publicCacheEnabled:form.publicCacheEnabled??true,publicCacheMediaIds:esaPublicMediaIds(form.publicCacheMediaIds??[]),edgeCacheTtlSeconds:form.edgeCacheTtlSeconds??31536000};
 if(body.siteId!==null&&!validSite(body.siteId))invalid('请选择有效的ESA站点');
 if(typeof body.domain!=='string'||body.domain.length>253||body.domain&&(!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(body.domain)||body.domain!==body.domain.toLowerCase()))invalid('请选择站点已加速的域名，不包含协议或路径');
 if(['autoPreload','workerEnabled','publicMutationGuardEnabled','preloadPaused','publicCacheEnabled'].some(key=>typeof body[key]!=='boolean'))invalid('请选择自动化及公开缓存开关状态');
 if(!Number.isSafeInteger(body.edgeCacheTtlSeconds)||body.edgeCacheTtlSeconds<60||body.edgeCacheTtlSeconds>31536000)invalid('边缘缓存有效期须为60至31536000秒');
 const ranges={dailyPreloadLimit:[0,1000000],dailyPurgeLimit:[0,1000000],batchSize:[1,100],requestsPerMinute:[1,60],maxAttempts:[1,10],preloadConcurrency:[1,2],preloadIntervalSeconds:[0,3600]};
 for(const[key,[min,max]]of Object.entries(ranges)){const value=['preloadConcurrency','preloadIntervalSeconds'].includes(key)?form[key]??defaultEsaForm()[key]:form[key];if(!Number.isSafeInteger(value)||value<min||value>max)invalid('请检查任务控制参数的取值范围');body[key]=value;}
 const id=form.accessKeyId??'',secret=form.accessKeySecret??'';
 if(typeof id!=='string'||typeof secret!=='string')invalid('密钥格式无效');
 if(Boolean(id)!==Boolean(secret))invalid('更新密钥时须同时填写AccessKey ID与Secret；均留空保持不变');
 if(id||secret){if(!/^[A-Za-z0-9]{8,128}$/.test(id)||! /^[A-Za-z0-9+/=_-]{16,256}$/.test(secret))invalid('请填写有效的AccessKey ID与Secret，不可包含空白或控制字符');body.accessKeyId=id;body.accessKeySecret=secret;}
 return body;
}
export function esaQuery({page=1,pageSize=20,planId='',q=''}={}){
 if(!Number.isSafeInteger(page)||page<1||page>1000000||![20,50,100].includes(pageSize))invalid('列表分页参数无效');
 const query={page,pageSize};if(planId)query.planId=requireId(planId);
 if(typeof q!=='string'||[...q].length>100||/[\u0000-\u001f]/.test(q))invalid('资源关键词最多100字符，且不可包含控制字符');
 if(q.trim())query.q=q.trim();return query;
}
export function esaResourceDTO(value){
 if(!value||typeof value.id!=='string'||!/^[a-f0-9]{64}$/i.test(value.id)||typeof value.url!=='string'||value.url.length>8192||typeof value.eligible!=='boolean'||typeof value.changed!=='boolean')invalid('资源清单响应无效，请重新读取');
 const ownerType=Object.hasOwn(esaLibraryOwnerNames,value.ownerType)?value.ownerType:'plan';
 const planIds=strings(value.planIds);
 if(ownerType==='plan')requireId(value.planId);else if(value.planId!=='0')requireId(value.planId);
 if(value.ownerType!==undefined&&!Object.hasOwn(esaLibraryOwnerNames,value.ownerType))invalid('资源归属类型无效，请重新读取');
 if(ownerType!=='plan'&&value.ownerId!==undefined)requireId(value.ownerId);
 if(typeof value.planTitle!=='string')invalid('资源归属内容不完整');
 return {...value,ownerType,planId:ownerType==='plan'?value.planId:'0',ownerId:ownerType==='plan'?value.planId:String(value.ownerId??value.planId??''),planIds,planTitle:value.planTitle,reason:typeof value.reason==='string'?value.reason:''};
}
export function esaPageDTO(value,map=item=>item){
 if(!value||!Array.isArray(value.items)||value.items.length>100)invalid('ESA分页响应不完整');
 number(value.total,'总数');return {...value,items:value.items.map(map),warnings:strings(value.warnings)};
}
export function esaJobDTO(value){
 if(!value||!['preload','purge'].includes(value.action)||!Object.hasOwn(esaScopeNames,value.scope)||typeof value.status!=='string'||!value.counts)invalid('ESA任务响应无效');
 esaJobId(value.id);const counts={};for(const key of esaCountKeys)counts[key]=number(value.counts[key],key);
 if(esaCountKeys.filter(key=>key!=='total').reduce((sum,key)=>sum+counts[key],0)!==counts.total)invalid('ESA任务计数不一致，请重新读取');
 const finished=counts.succeeded+counts.failed+counts.skipped;
 const paused=value.paused??false,globalPaused=value.globalPaused??false;if(typeof paused!=='boolean'||typeof globalPaused!=='boolean')invalid('ESA任务暂停状态无效，请重新读取');
 return {...value,paused,globalPaused,counts,completedPercent:counts.total===0?0:Math.floor(finished*100/counts.total),pending:counts.queued+counts.submitting,inflight:counts.submitting+counts.submitted,terminal:finished===counts.total};
}
export function esaJobBody({action,scope,planId,resourceIds,operationId}){
 if(!['preload','purge'].includes(action)||!Object.hasOwn(esaScopeNames,scope)||action==='purge'&&scope==='incremental')invalid('缓存操作类型无效');
 if(typeof operationId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(operationId))invalid('操作标识无效，请重新发起');
 const body={action,scope,operationId};if(scope==='plan')body.planId=requireId(planId);
 if(scope==='resources'){if(!Array.isArray(resourceIds)||resourceIds.length<1||resourceIds.length>100||resourceIds.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/i.test(id)))invalid('请勾选本页的1至100个合格资源');body.resourceIds=[...new Set(resourceIds)];}
 return body;
}
export function esaOperationId(){
 if(globalThis.crypto?.randomUUID)return globalThis.crypto.randomUUID();
 if(!globalThis.crypto?.getRandomValues)invalid('当前浏览器无法生成安全操作标识，请使用HTTPS后台');
 const bytes=globalThis.crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
 const h=Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
export function esaJobId(value){if(typeof value!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value))invalid('ESA任务编号无效，请重新读取');return value;}
