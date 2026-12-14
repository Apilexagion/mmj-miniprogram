import {Router} from 'express';
import {randomUUID} from 'node:crypto';
import {failure,keys,id,own,text,createContentTools} from './content-common.js';
import {createESAVault,esaDefaults,esaStamp,normalizeESASettings,parseJSON,originWarning,uuidPattern,safeCode,esaResourcePolicy} from './esa-config.js';
import {createESAStore} from './esa-store.js';
import {createESAWorker} from './esa-worker.js';
import {createAliyunESA} from './esa-provider.js';
import {collectESAResources} from './esa-resources.js';
import {checkESAPreflight} from './esa-origin.js';
import {createESAPublicCache} from './esa-public-cache.js';

const roles=['super_admin'];
export function createESACache(config,database,auth,dependencies={}){
 const router=Router(),store=createESAStore(database),vault=dependencies.esaVault??createESAVault(config.media?.uploadDir),providerFactory=dependencies.esaProviderFactory??createAliyunESA;
 const {ok,audit,pagination}=createContentTools(config,database,auth);
 const collect=(settings,options)=>collectESAResources(config,database,auth,settings,options);
 // 资格预检直接请求本服务，不把ESA追加的安全Cookie当作源站身份化；边缘行为另行端到端验收。
 const originProbe=dependencies.esaOriginProbe??(resource=>checkESAPreflight(resource,{sourceOrigin:'http://127.0.0.1:'+String(config.port)}));
 const worker=createESAWorker({store,vault,providerFactory,collect,originProbe,edgeVerifier:dependencies.esaEdgeVerifier});
 const publicCache=createESAPublicCache({config,store,vault,providerFactory,auth});
 const guard=(write=false)=>auth.requireIdentity({channel:'web',roles,write});
 router.use('/admin/esa',(_req,res,next)=>{res.set({'Cache-Control':'private, no-store','Vary':'Cookie'});if(config.esaEnabled!==true)return next(failure(503,'ESA_MODULE_DISABLED','ESA缓存管理尚未完成迁移或未启用'));next();});
 const defaultRow=()=>({version:1,config:{...esaDefaults},credentials:null,capabilities:null});
 async function read(req,work){return database.transaction(async tx=>{await auth.recheckWeb(tx,req,roles);return work(tx);});}
 async function write(req,work){try{return await database.transaction(async tx=>{const actor=await auth.recheckWrite(tx,req,roles);return work(tx,actor);});}catch(e){if(e.transactionOutcome==='unknown')throw failure(503,'ESA_WRITE_UNKNOWN','操作保存结果未确认，请重新读取设置或任务记录，勿重复提交');throw e;}}
 async function dto(row){
  const s=row??defaultRow();let accessKeyIdMasked='',credentialsReadable=true;
  const {publicMutationGate,pausedPreloadJobs,...publicConfig}=s.config;
  try{accessKeyIdMasked=await vault.mask(s.credentials);}catch(e){if(e.code!=='ESA_CREDENTIALS_UNAVAILABLE')throw e;credentialsReadable=false;}
  return {version:Number(s.version),etag:esaStamp(s.version),configured:Boolean(s.credentials),credentialsReadable,accessKeyIdMasked,...publicConfig,publicMutation:publicMutationGate?{jobId:publicMutationGate.jobId,createdAt:publicMutationGate.createdAt}:null,capabilities:s.capabilities,workerError:s.worker_error??null,lastScanAt:s.last_scan_at?new Date(s.last_scan_at).toISOString():null,warnings:[originWarning,...(!s.credentials?['请由超级管理员配置专用的最小权限阿里云AccessKey；不复用宿主交互OAuth或其他服务密钥']:[]),...(!credentialsReadable?['服务端密钥不可读取；请先核对受保护密钥备份，必要时重新配置专用AccessKey']:[])]};
 }
 function requireConfigured(s){if(!s?.credentials||!s.config.siteId||!s.config.domain)throw failure(422,'ESA_NOT_CONFIGURED','请先保存密钥、测试站点连接并选择已加速域名');}
 function operation(value){if(typeof value!=='string'||!uuidPattern.test(value))throw failure(400,'INVALID_OPERATION_ID','需要有效操作编号，防止网络重试产生重复任务');return value;}
 async function selectedResources(s,body){
  let resources=await store.enrich(await collect(s.config,body.scope==='plan'?{planId:id(body.planId)}:{}),s);
  if(body.action==='purge'){
   let past=await database.query('SELECT metadata FROM esa_cache_resources WHERE site_id=? AND domain=?',[s.config.siteId,s.config.domain]);
   if(body.scope==='plan')past=past.filter(r=>{const m=parseJSON(r.metadata);return (m.planIds??[m.planId]).includes(String(body.planId));});
   resources=[...new Map([...past.map(r=>({...parseJSON(r.metadata),changed:true})),...resources].map(r=>[r.id,r])).values()];
  }
  if(body.scope==='incremental')resources=resources.filter(r=>r.changed);
  if(body.scope==='resources'){
   if(!Array.isArray(body.resourceIds)||!body.resourceIds.length||body.resourceIds.length>1000||body.resourceIds.some(v=>typeof v!=='string'||! /^[a-f0-9]{64}$/.test(v)))throw failure(400,'INVALID_RESOURCES','请选择清单内不超过1000条资源');
   const ids=new Set(body.resourceIds);resources=resources.filter(r=>ids.has(r.id));if(resources.length!==ids.size)throw failure(422,'RESOURCE_CHANGED','资源已变化或不属于当前站点，请重新读取清单');
  }
  return resources.filter(r=>body.action==='purge'||esaResourcePolicy(r,s.config).eligible);
 }
 router.get('/admin/esa/settings',guard(),async(req,res)=>{keys(req.query,[]);const s=await read(req,tx=>store.settings(tx));const value=await dto(s);res.set('ETag',value.etag);ok(res,value);});
 router.put('/admin/esa/settings',guard(true),async(req,res)=>{
  keys(req.query,[]);await store.initialize();let sealed=null;
  // 校验正文后加密；明文从不写数据库或审计详情。
  const normalized=normalizeESASettings(req.body);if(normalized.credentials)sealed=await vault.seal(normalized.credentials);
  const s=await write(req,async(tx,actor)=>{
   const current=await store.settings(tx,true),version=Number(current.version);
   if(!req.get('if-match'))throw failure(428,'PRECONDITION_REQUIRED','请先读取当前ESA配置');if(req.get('if-match')!==esaStamp(version))throw failure(412,'VERSION_CONFLICT','ESA配置已变化，请重新读取');
   if(version>=4294967295)throw failure(409,'VERSION_LIMIT','配置版本已达上限');
   const {config:next}=normalizeESASettings(req.body,current.config),identityChanged=Boolean(sealed)||current.config.siteId!==next.siteId;
   const caps=identityChanged?null:current.capabilities;
   const policyChanged=next.publicCacheEnabled!==current.config.publicCacheEnabled||next.edgeCacheTtlSeconds!==current.config.edgeCacheTtlSeconds||JSON.stringify(next.publicCacheMediaIds)!==JSON.stringify(current.config.publicCacheMediaIds);
   const needsFreshDomain=identityChanged||next.domain!==current.config.domain||policyChanged||next.autoPreload&&!current.config.autoPreload;
   if(next.domain&&(!caps?.domains?.includes(next.domain)||needsFreshDomain&&(!Number.isFinite(Date.parse(caps.checkedAt))||Date.now()-Date.parse(caps.checkedAt)>3600000)))throw failure(422,'DOMAIN_NOT_VERIFIED','请先测试当前站点连接，再选择一小时内官方确认的加速域名');
   if(next.autoPreload&&(!next.domain||!caps?.preloadAvailable||!current.credentials&&!sealed))throw failure(422,'PRELOAD_NOT_AVAILABLE','站点和套餐尚未确认支持预热，不能开启自动预热');
   if(next.publicCacheEnabled&&(!next.domain||!caps?.purgeAvailable||!current.credentials&&!sealed))throw failure(422,'PUBLIC_CACHE_NOT_AVAILABLE','30天公开缓存需要可用的服务端专用密钥、已核验域名和刷新权限');
   if(next.publicCacheEnabled&&!next.workerEnabled)throw failure(422,'PUBLIC_CACHE_WORKER_REQUIRED','公开长缓存启用期间必须运行持久化失效任务');
   if(current.config.publicCacheEnabled&&(sealed||next.siteId!==current.config.siteId||next.domain!==current.config.domain))throw failure(409,'PUBLIC_CACHE_ACTIVE','请先停用公开长缓存并确认旧URL失效，再更换密钥、站点或域名');
   // 降TTL/停用/改变试点集合也要先失效所有曾发行的URL，不让旧fresh对象绕过新策略。
   const publicPolicyChanged=current.config.publicCacheEnabled&&(next.publicCacheEnabled!==current.config.publicCacheEnabled||next.edgeCacheTtlSeconds!==current.config.edgeCacheTtlSeconds||JSON.stringify(next.publicCacheMediaIds)!==JSON.stringify(current.config.publicCacheMediaIds));
   if(current.config.publicMutationGate&&current.config.publicMutationGuardEnabled===true&&!publicPolicyChanged)throw failure(409,'ESA_PUBLIC_CHANGE_PENDING','公开内容变更仍在等待缓存失效，请先完成或取消该变更');
   if(publicPolicyChanged){const gate=await publicCache.begin(tx,{all:true}),cachePending=await publicCache.finish(tx,gate);if(cachePending?.pending)return {cachePending};delete next.publicMutationGate;}
   const [pending]=await tx.query("SELECT i.id FROM esa_cache_items i JOIN esa_cache_jobs j ON j.id=i.job_id WHERE i.state IN ('submitting','submitted','unknown') LIMIT 1");
   if(pending&&(sealed||next.siteId!==current.config.siteId||next.domain!==current.config.domain))throw failure(409,'ESA_TASKS_PENDING','仍有已提交或结果未知任务，暂不能更换凭据、站点或域名；请先完成核查');
   await tx.query('UPDATE esa_cache_settings SET version=?,config=?,credentials=?,capabilities=?,updated_by=? WHERE id=1',[version+1,JSON.stringify(next),sealed??current.credentials,caps?JSON.stringify(caps):null,actor.id]);
   await audit(tx,req,actor,'esa.settings.update','esa_cache_settings','1',{version:version+1,credentialsChanged:Boolean(sealed),siteChanged:current.config.siteId!==next.siteId,domainChanged:current.config.domain!==next.domain,autoPreload:next.autoPreload,workerEnabled:next.workerEnabled});return store.settings(tx);
  });worker.wake();if(s.cachePending?.pending)throw failure(409,'ESA_PUBLIC_CHANGE_PENDING','旧公开缓存正在失效，缓存策略尚未改变；请在任务完成后重试保存，任务编号：'+s.cachePending.jobId);const value=await dto(s);res.set('ETag',value.etag);ok(res,value);
 });
 router.post('/admin/esa/public-mutation/cancel',guard(true),async(req,res)=>{
  keys(req.query,[]);keys(req.body,['jobId']);if(!uuidPattern.test(req.body.jobId??''))throw failure(400,'INVALID_OPERATION_ID','需要当前公开缓存失效任务编号');
  const result=await write(req,async(tx,actor)=>{const current=await store.settings(tx,true);if(current.config.publicMutationGate?.jobId!==req.body.jobId)throw failure(409,'ESA_PUBLIC_CHANGE_CONFLICT','待处理的公开内容变更已变化，请重新读取');const value=await publicCache.cancel(tx,{jobId:req.body.jobId});await audit(tx,req,actor,'esa.public_mutation.cancel','esa_cache_settings','1',{jobId:value.jobId,cancelled:value.cancelled});return value;});worker.wake();ok(res,result);
 });
 let testing=false;
 router.post('/admin/esa/connection-test',guard(true),async(req,res)=>{
  keys(req.query,[]);keys(req.body,[]);if(testing)throw failure(429,'ESA_TEST_BUSY','连接测试进行中，请稍后重试');testing=true;
  try{
   const s=await write(req,tx=>store.settings(tx));if(!s?.credentials)throw failure(422,'ESA_NOT_CONFIGURED','请先保存服务端AccessKey');
   let caps;try{caps=await providerFactory(await vault.unseal(s.credentials)).discover(s.config.siteId);}catch(e){throw failure(502,safeCode(e.code),'阿里云连接或权限校验未通过，请核对专用AccessKey、站点及RAM权限');}
   await write(req,async(tx,actor)=>{const now=await store.settings(tx,true);if(now.version!==s.version)throw failure(412,'VERSION_CONFLICT','测试期间配置已变化，请重新测试');await tx.query('UPDATE esa_cache_settings SET capabilities=? WHERE id=1',[JSON.stringify(caps)]);await audit(tx,req,actor,'esa.connection.test','esa_cache_settings','1',{version:s.version,siteSelected:Boolean(s.config.siteId),preloadAvailable:caps.preloadAvailable,purgeAvailable:caps.purgeAvailable});});ok(res,caps);
  }finally{testing=false;}
 });
 router.get('/admin/esa/resources',guard(),async(req,res)=>{
  keys(req.query,['page','pageSize','planId','q']);const {page,pageSize}=pagination(req.query),planId=own(req.query,'planId')?id(req.query.planId):null,q=own(req.query,'q')?text(req.query.q,100).toLowerCase():null;
  const s=await read(req,tx=>store.settings(tx));if(!s?.config.domain)return ok(res,{items:[],total:0,page,pageSize,summary:{total:0,changed:0},warnings:['请先配置站点并选择加速域名',originWarning]});
  let current=(await store.enrich(await collect(s.config,planId?{planId}:{}),s)).map(r=>esaResourcePolicy(r,s.config));if(q)current=current.filter(r=>r.planTitle.toLowerCase().includes(q)||r.url.toLowerCase().includes(q));
  // 结束前复核身份，防止长时间提取期间角色/会话已被撤销。
  await read(req,()=>true);ok(res,{items:current.slice((page-1)*pageSize,page*pageSize),total:current.length,page,pageSize,summary:{total:current.length,changed:current.filter(r=>r.changed).length},warnings:[originWarning]});
 });
 router.get('/admin/esa/export',guard(),async(req,res)=>{keys(req.query,['planId']);const planId=own(req.query,'planId')?id(req.query.planId):null,s=await read(req,tx=>store.settings(tx));requireConfigured(s);const current=await collect(s.config,planId?{planId}:{});await read(req,()=>true);ok(res,{urls:[...new Set(current.filter(r=>esaResourcePolicy(r,s.config).eligible).map(r=>r.url))],generatedAt:new Date().toISOString(),warnings:[originWarning]});});
 router.post('/admin/esa/jobs',guard(true),async(req,res)=>{
  keys(req.query,[]);keys(req.body,['operationId','action','scope','planId','resourceIds']);const {action,scope}=req.body,op=operation(req.body.operationId);
  if(!['preload','purge'].includes(action)||!['all','incremental','plan','resources'].includes(scope))throw failure(400,'INVALID_INPUT','缓存动作或范围无效');
  const s=await write(req,tx=>store.settings(tx));requireConfigured(s);
  const existing=await database.query('SELECT id,action,scope FROM esa_cache_jobs WHERE operation_id=?',[op]);if(existing.length){if(existing[0].action!==action||existing[0].scope!==scope)throw failure(409,'OPERATION_CONFLICT','同一操作编号不能用于不同动作');return ok(res,await store.info(existing[0].id));}
  const resources=await selectedResources(s,req.body);
  const job=await write(req,async(tx,actor)=>{const now=await store.settings(tx,true);if(now.version!==s.version)throw failure(412,'VERSION_CONFLICT','配置已变化，请重新读取后执行');const job=await store.createJob(tx,{operationId:op,action,scope,settings:s,resources,actorId:actor.id});await audit(tx,req,actor,'esa.jobs.create','esa_cache_jobs',null,{jobId:job.id,action,scope,urlCount:job.counts.total});return job;});worker.wake();ok(res,job,202);
 });
 router.get('/admin/esa/jobs',guard(),async(req,res)=>{keys(req.query,['page','pageSize']);const {page,pageSize}=pagination(req.query);await read(req,()=>true);const result=await store.list(page,pageSize);await read(req,()=>true);ok(res,result);});
 router.get('/admin/esa/jobs/:id',guard(),async(req,res)=>{keys(req.query,['page','pageSize']);if(!uuidPattern.test(req.params.id))throw failure(404,'NOT_FOUND','任务不存在');const {page,pageSize}=pagination(req.query);await read(req,()=>true);const result=await store.details(req.params.id,page,pageSize);await read(req,()=>true);ok(res,result);});
 for(const [command,paused]of [['pause',true],['resume',false]])router.post('/admin/esa/jobs/:id/'+command,guard(true),async(req,res)=>{
  keys(req.query,[]);keys(req.body,[]);if(!uuidPattern.test(req.params.id))throw failure(404,'NOT_FOUND','任务不存在');
  const result=await write(req,async(tx,actor)=>{const job=await store.pauseJob(tx,req.params.id,paused);await audit(tx,req,actor,'esa.jobs.'+command,'esa_cache_jobs',null,{jobId:job.id,paused});return job;});worker.wake();ok(res,result);
 });
 router.post('/admin/esa/jobs/:id/retry',guard(true),async(req,res)=>{
  keys(req.query,[]);keys(req.body,['operationId']);if(!uuidPattern.test(req.params.id))throw failure(404,'NOT_FOUND','任务不存在');const op=operation(req.body.operationId),s=await write(req,tx=>store.settings(tx));requireConfigured(s);
  const publicRetry=await write(req,async(tx,actor)=>{const now=await store.settings(tx,true);if(now.version!==s.version)throw failure(412,'VERSION_CONFLICT','配置已变化');const job=await publicCache.retry(tx,{previousJobId:req.params.id,operationId:op,actorId:actor.id});if(job)await audit(tx,req,actor,'esa.jobs.retry','esa_cache_jobs',null,{jobId:job.id,previousJobId:req.params.id,urlCount:job.counts.total,publicMutation:true});return job;});if(publicRetry){worker.wake();return ok(res,publicRetry,202);}
  const previous=await store.info(req.params.id);if(previous.siteId!==s.config.siteId||previous.domain!==s.config.domain)throw failure(422,'SETTINGS_CHANGED','旧任务不属于当前站点和域名');
  const failed=await database.query("SELECT resource_id,fingerprint,url FROM esa_cache_items WHERE job_id=? AND state='failed'",[previous.id]);if(!failed.length)throw failure(422,'NO_RETRYABLE_ITEMS','没有明确失败的资源；提交中、已完成和结果未知任务不能重发');
  const current=new Map((await collect(s.config)).filter(r=>esaResourcePolicy(r,s.config).eligible).map(r=>[r.id,r]));const resources=failed.map(r=>previous.action==='preload'?current.get(r.resource_id):({id:r.resource_id,url:r.url,fingerprint:r.fingerprint})).filter(Boolean);
  const job=await write(req,async(tx,actor)=>{const now=await store.settings(tx,true);if(now.version!==s.version)throw failure(412,'VERSION_CONFLICT','配置已变化');const j=await store.createJob(tx,{operationId:op,action:previous.action,scope:'resources',settings:s,resources,actorId:actor.id});await audit(tx,req,actor,'esa.jobs.retry','esa_cache_jobs',null,{jobId:j.id,previousJobId:previous.id,urlCount:j.counts.total});return j;});worker.wake();ok(res,job,202);
 });
 return {router,store,worker,publicPolicy:publicCache.policy,registerPublic:publicCache.register,beginPublicMutation:publicCache.begin,finishPublicMutation:publicCache.finish,notify(){worker.wake();},async start(){if(config.esaEnabled)await worker.start();},async stop(){if(config.esaEnabled)await worker.stop();}};
}
