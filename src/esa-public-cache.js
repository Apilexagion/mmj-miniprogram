import {createHash,randomUUID} from 'node:crypto';
import {failure} from './content-common.js';
import {normalizeESAUrl} from './esa-resources.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const maxId=18446744073709551615n,savepoint='mmj_public_business';
const validId=value=>typeof value==='string'&&/^[1-9]\d{0,19}$/.test(value)&&BigInt(value)<=maxId;
const validUUID=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const blocked=(code='ESA_INVALIDATION_REQUIRED',message='公开图片缓存尚未安全失效，本次变更未保存；请核对ESA任务后重试')=>failure(409,code,message);
function normalizeScope(value={}){
 const names=Object.keys(value).filter(name=>value[name]!==undefined);
 if(!names.length)return null;
 if(names.length!==1)throw blocked('ESA_PUBLIC_SCOPE_INVALID','公开图片变更范围无效，本次变更未保存');
 if(value.all===true)return {all:true};
 for(const key of ['planId','mediaId'])if(names[0]===key&&validId(String(value[key])))return {[key]:String(value[key])};
 throw blocked('ESA_PUBLIC_SCOPE_INVALID','公开图片变更范围无效，本次变更未保存');
}
const sameScope=(left,right)=>JSON.stringify(left)===JSON.stringify(right);
function pendingGate(settings){
 const value=settings?.config.publicMutationGate;if(value===undefined)return null;
 let scope;try{scope=normalizeScope(value?.scope);}catch{throw blocked('ESA_PUBLIC_GATE_INVALID','公开缓存失效门记录无效，请超级管理员核查；本次变更未保存');}
 if(!value||!scope||!validUUID(value.id)||!validUUID(value.jobId)||!Array.isArray(value.urls)||!value.urls.length||value.urls.length>1000||new Set(value.urls).size!==value.urls.length||typeof value.createdAt!=='string'||!Number.isFinite(Date.parse(value.createdAt)))throw blocked('ESA_PUBLIC_GATE_INVALID','公开缓存失效门记录无效，请超级管理员核查；本次变更未保存');
 try{for(const url of value.urls)if(normalizeESAUrl(url,settings.config.domain)!==url)throw Error();}catch{throw blocked('ESA_PUBLIC_GATE_INVALID','公开缓存失效门URL记录无效，请超级管理员核查；本次变更未保存');}
 return {...value,scope};
}
function affects(scope,{mediaId,planId}={}){
 if(scope.all)return true;
 if(scope.planId)return planId===undefined||String(planId)===scope.planId;
 return mediaId===undefined||String(mediaId)===scope.mediaId;
}

// settings行是公开表示发行、排队与业务变更的共同门；云等待只由现有持久队列负责。
export function createESAPublicCache({config,store,auth,now=Date.now}){
 const transactions=new WeakMap();
 async function policy(tx,{mediaId,planId}={}){
  if(config.esaEnabled!==true)return {enabled:false,ttlSeconds:0};
  const current=await store.settings(tx,'share'),guardEnabled=current?.config.publicMutationGuardEnabled===true;
  const pending=guardEnabled?pendingGate(current):null;
  if(pending&&affects(pending.scope,{mediaId,planId}))throw failure(503,'ESA_PUBLIC_FILL_BLOCKED','该公开图片正在安全失效，暂不允许回源填充；请稍后重试');
  const ids=current?.config.publicCacheMediaIds??[],enabled=current?.config.publicCacheEnabled===true&&Boolean(current.credentials)&&Boolean(current.config.siteId)&&Boolean(current.config.domain)&&(!ids.length||ids.includes(String(mediaId)));
  return {enabled,ttlSeconds:enabled?current.config.edgeCacheTtlSeconds:0,settings:current};
 }
 async function register(tx,{mediaId,planId,planVersion,watermarkVersion}){
  const p=await policy(tx,{mediaId,planId});if(!p.enabled)return;
  const s=p.settings,url=normalizeESAUrl('https://'+s.config.domain+'/api/v1/media/'+mediaId+'/content?ownerType=plan&ownerId='+planId+'&size=original&public=1&v='+planVersion+'&wmv='+watermarkVersion,s.config.domain),id=hash(url);
  const metadata={id,url,planId:String(planId),planIds:[String(planId)],mediaId:String(mediaId),kind:'image',variant:'original',planVersion:Number(planVersion),watermarkVersion:Number(watermarkVersion),publicIssued:true};
  await tx.query("INSERT INTO esa_cache_resources(id,site_id,domain,url,plan_id,media_id,variant,fingerprint,metadata,active) VALUES (?,?,?,?,?,?,?,?,?,1) ON DUPLICATE KEY UPDATE metadata=JSON_SET(metadata,'$.publicIssued',CAST('true' AS JSON)),active=1",[id,s.config.siteId,s.config.domain,url,planId,mediaId,'original',hash(url),JSON.stringify(metadata)]);
 }
 async function pendingJob(tx,s,pending){
  let job;try{job=await store.info(pending.jobId,tx);}catch{throw blocked('ESA_PUBLIC_GATE_UNVERIFIED','无法核对原失效任务，本次变更未保存；禁止重复提交刷新');}
  if(!job||job.action!=='purge'||String(job.siteId)!==String(s.config.siteId)||job.domain!==s.config.domain)throw blocked('ESA_PUBLIC_GATE_UNVERIFIED','原失效任务与当前站点不一致，本次变更未保存');
  const items=await tx.query('SELECT url FROM esa_cache_items WHERE job_id=?',[pending.jobId]),actual=new Set(items.map(item=>item.url));
  if(items.length!==pending.urls.length||actual.size!==pending.urls.length||pending.urls.some(url=>!actual.has(url)))throw blocked('ESA_PUBLIC_GATE_UNVERIFIED','原失效任务未完整覆盖已发行URL，本次变更未保存');
  return job;
 }
 async function confirmPending(tx,s,pending){
  const job=await pendingJob(tx,s,pending),counts=job.counts;
  if(!counts||counts.total!==pending.urls.length||counts.succeeded!==pending.urls.length||['queued','submitting','submitted','failed','unknown','skipped'].some(key=>Number(counts[key])!==0))throw blocked(counts?.failed||counts?.unknown||counts?.skipped?'ESA_PUBLIC_INVALIDATION_UNCONFIRMED':'ESA_PUBLIC_CHANGE_PENDING','旧公开图片失效尚未全部确认，本次变更未保存；请核对原任务后重试，任务编号：'+pending.jobId);
 }
 async function retry(tx,{previousJobId,operationId,actorId}){
  if(config.esaEnabled!==true)return null;
  if(!validUUID(previousJobId)||!validUUID(operationId))throw failure(400,'INVALID_OPERATION_ID','重试需要有效的原任务及操作编号');
  const s=await store.settings(tx,true),pending=pendingGate(s);if(!pending)return null;
  const [existing]=await tx.query('SELECT id FROM esa_cache_jobs WHERE operation_id=?',[operationId]);
  // 响应丢失后的同操作编号只返回原新任务；不能借早于门的其他成功任务放行业务。
  if(existing&&pending.retryOfJobId===previousJobId&&pending.retryOperationId===operationId&&existing.id===pending.jobId)return pendingJob(tx,s,pending);
  if(pending.jobId!==previousJobId)return null;
  if(existing)throw failure(409,'OPERATION_CONFLICT','同一操作编号已用于其他任务，请重新读取任务结果');
  const previous=await pendingJob(tx,s,pending),counts=previous.counts,terminal=['succeeded','failed','skipped'];
  if(!counts||counts.total!==pending.urls.length||!Number.isInteger(counts.failed)||counts.failed<1||['queued','submitting','submitted','unknown'].some(key=>Number(counts[key])!==0)||terminal.some(key=>!Number.isInteger(counts[key])||counts[key]<0)||terminal.reduce((sum,key)=>sum+counts[key],0)!==counts.total)throw blocked('ESA_PUBLIC_RETRY_UNCONFIRMED','原刷新仍在途、结果未知或没有明确失败项，禁止重发公开缓存失效任务');
  if(!s.credentials||!s.config.siteId||!s.config.domain)throw blocked();
  const resources=pending.urls.map(url=>({id:hash(url),url,fingerprint:hash(url)}));
  const job=await store.createJob(tx,{operationId,action:'purge',scope:'resources',source:'automatic',settings:s,resources,actorId});
  if(!validUUID(job?.id)||job.id===previousJobId)throw blocked();
  const next={...pending,jobId:job.id,retryOfJobId:previousJobId,retryOperationId:operationId};
  await tx.query("UPDATE esa_cache_settings SET config=JSON_SET(config,'$.publicMutationGate',CAST(? AS JSON)) WHERE id=1",[JSON.stringify(next)]);
  await store.log(tx,job.id,'PUBLIC_MUTATION_RETRY','原失效任务'+previousJobId+'已明确失败；整组公开URL重新刷新，业务及发行标记保持不变');
  return job;
 }
 async function begin(tx,scope={}){
  if(config.esaEnabled!==true)return null;
  const requested=normalizeScope(scope);let gate=transactions.get(tx);
  if(!gate){
   const settings=await store.settings(tx,true);if(!settings)return null;
   // 保护开关关闭时不建门、不设保存点：业务保存不再被公开图片失效门拦截或回滚。
   if(settings.config.publicMutationGuardEnabled!==true)return null;
   gate={settings,scope:null,urls:[],pending:pendingGate(settings),finalized:false,result:null};transactions.set(tx,gate);
   // 在业务work之前设且只设一次；设计师先{}锁门、后按正式planId细化时不能覆盖。
   await tx.query('SAVEPOINT '+savepoint);
  }
  if(!requested)return gate;
  if(gate.scope){if(!sameScope(gate.scope,requested))throw blocked('ESA_PUBLIC_SCOPE_CONFLICT','同一事务的公开图片变更范围不一致');return gate;}
  gate.scope=requested;
  if(gate.pending){
   if(!sameScope(gate.pending.scope,requested))throw blocked('ESA_PUBLIC_CHANGE_CONFLICT','已有其他范围的公开图片失效任务，请先完成或由超级管理员取消原任务');
   await confirmPending(tx,gate.settings,gate.pending);gate.urls=gate.pending.urls;gate.ready=true;return gate;
  }
  // 包含已停用后的历史发行记录，关开关不能绕过旧缓存失效。
  let sql="SELECT url,site_id,domain FROM esa_cache_resources WHERE JSON_EXTRACT(metadata,'$.publicIssued')=CAST('true' AS JSON)",params=[];
  if(!requested.all){const key=requested.planId?'plan_id':'media_id';sql+=' AND '+key+'=?';params.push(requested.planId??requested.mediaId);}
  const rows=await tx.query(sql+' LIMIT 1001',params),s=gate.settings;
  gate.urls=[...new Set(rows.map(row=>row.url))];
  if(gate.urls.length>1000||rows.some(row=>String(row.site_id)!==String(s.config.siteId)||row.domain!==s.config.domain))throw blocked();
  try{for(const url of gate.urls)if(normalizeESAUrl(url,s.config.domain)!==url)throw Error();}catch{throw blocked();}
  return gate;
 }
 async function finish(tx,gate=transactions.get(tx)){
  if(!gate)return null;if(gate!==transactions.get(tx))throw blocked('ESA_PUBLIC_GATE_INVALID','公开缓存事务门不匹配，本次变更未保存');
  if(gate.finalized)return gate.result;
  if(!gate.scope||!gate.urls.length){gate.finalized=true;await tx.query('RELEASE SAVEPOINT '+savepoint);return null;}
  if(gate.ready){
   await tx.query("UPDATE esa_cache_resources SET metadata=JSON_SET(metadata,'$.publicIssued',CAST('false' AS JSON)) WHERE url IN (?)",[gate.urls]);
   await tx.query("UPDATE esa_cache_settings SET config=JSON_REMOVE(config,'$.publicMutationGate') WHERE id=1");
   await tx.query('RELEASE SAVEPOINT '+savepoint);gate.finalized=true;return null;
  }
  const s=gate.settings;if(!s.credentials||!s.config.siteId||!s.config.domain)throw blocked();
  // queued由worker同一settings锁下检查持久门拦截；任何实际在途任务均不得赌其填充时序。
  const [inflight]=await tx.query("SELECT i.id FROM esa_cache_items i JOIN esa_cache_jobs j ON j.id=i.job_id WHERE j.action='preload' AND i.state IN ('submitting','submitted','unknown') AND i.url IN (?) LIMIT 1",[gate.urls]);
  if(inflight)throw blocked('ESA_PRELOAD_IN_FLIGHT','受影响图片仍有预热在途或结果未知，本次变更未保存；请先核对原预热任务');
  auth.media?.revokePublic?.();
  await tx.query('ROLLBACK TO SAVEPOINT '+savepoint);
  const id=randomUUID(),resources=gate.urls.map(url=>({id:hash(url),url,fingerprint:hash(url)})),job=await store.createJob(tx,{operationId:id,action:'purge',scope:'resources',source:'automatic',settings:s,resources});
  if(!validUUID(job?.id))throw blocked();
  const pending={id,scope:gate.scope,jobId:job.id,urls:gate.urls,createdAt:new Date(now()).toISOString()};
  await tx.query("UPDATE esa_cache_settings SET config=JSON_SET(config,'$.publicMutationGate',CAST(? AS JSON)) WHERE id=1",[JSON.stringify(pending)]);
  await store.log(tx,job.id,'PUBLIC_MUTATION_GATE','旧公开图片已排入持久化失效队列；业务变更尚未保存，待原任务全部确认后同范围重试');
  await tx.query('RELEASE SAVEPOINT '+savepoint);
  gate.finalized=true;gate.result={pending:true,jobId:job.id,id,scope:gate.scope};return gate.result;
 }
 async function cancel(tx,{jobId}={}){
  const s=await store.settings(tx,true),pending=pendingGate(s);if(!pending)return {cancelled:false,jobId:null};
  if(jobId!==undefined&&pending.jobId!==jobId)throw blocked('ESA_PUBLIC_CHANGE_CONFLICT','待处理的公开内容变更已变化，请重新读取');
  const [inflight]=await tx.query("SELECT i.id FROM esa_cache_items i JOIN esa_cache_jobs j ON j.id=i.job_id WHERE j.action='preload' AND i.state IN ('submitting','submitted','unknown') LIMIT 1");
  if(inflight)throw blocked('ESA_PRELOAD_IN_FLIGHT','仍有预热在途或结果未知，不能取消公开缓存失效门');
  await tx.query("UPDATE esa_cache_settings SET config=JSON_REMOVE(config,'$.publicMutationGate') WHERE id=1");
  await store.log(tx,pending.jobId,'PUBLIC_MUTATION_CANCELLED','超级管理员取消失效门；原业务保持不变，旧公开URL继续有效，已排队刷新仍可安全完成');
  return {cancelled:true,jobId:pending.jobId};
 }
 return {policy,register,begin,finish,retry,cancel};
}

