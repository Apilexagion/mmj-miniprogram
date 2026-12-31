import {randomUUID} from 'node:crypto';
import {safeCode,parseJSON,esaResourcePolicy} from './esa-config.js';
import {stableUUID} from './esa-store.js';
import {checkESAOrigin} from './esa-origin.js';
import {verifyESAEdge} from './esa-edge-verify.js';

export function createESAWorker({store,vault,providerFactory,collect,originProbe=checkESAOrigin,edgeVerifier=verifyESAEdge,intervalMs=2000}){
 const db=store.database,owner=randomUUID();let timer,running,stopping=false,wakeRequested=true,lastScan=0,scanBlocked=false;
 // 策略收敛：历史自动预热队列中的非方案条目逐小批标记跳过，避免集中大事务阻塞生产库。
 let retireCursor=0,retireDone=false,ingressRepairKey='';
 async function retireOutOfScopePreloadItems(){
  if(retireDone)return;
  try{
   const rows=await db.query("SELECT i.id FROM esa_cache_items i JOIN esa_cache_jobs j ON j.id=i.job_id WHERE i.id>? AND j.action='preload' AND j.source='automatic' AND i.state='queued' AND i.url NOT LIKE '%ownerType=plan%' ORDER BY i.id LIMIT 200",[retireCursor]);
   if(!rows.length){retireDone=true;return;}
   const ids=rows.map(r=>r.id);
   await db.query("UPDATE esa_cache_items SET state='skipped',error_code='SCOPE_PLAN_ONLY',error_message='策略调整：仅缓存设计方案资源' WHERE id IN (?) AND state='queued'",[ids]);
   retireCursor=Math.max(...ids.map(Number));
  }catch{/* 下轮重试同一游标，不阻断预热主流程 */}
 }
 // 生产磁盘fsync偶发超过全局查询超时；后台缓存台账事务允许较短等待，避免锁等待误判为扫描故障。
 const transaction=work=>db.transaction(work,{queryTimeoutMs:8000});
 // 公开入口仍返回旧缓存头时，先为当前全部方案资源建立一次自动刷新任务，刷新完成后预热方可覆盖。
 async function ensureIngressRepair(s,current){
  const resources=[...current.values()].map(r=>({id:r.id,url:r.url,fingerprint:r.fingerprint})).sort((a,b)=>a.url.localeCompare(b.url));
  if(!resources.length)return;
  const key=resources.map(r=>r.id+':'+r.fingerprint).join('|');
  if(key===ingressRepairKey)return;
  const op=stableUUID('ingress-stale-purge-v1:'+s.config.siteId+':'+s.config.domain+':'+key);
  const [existing]=await db.query('SELECT id FROM esa_cache_jobs WHERE operation_id=?',[op]);
  if(existing){ingressRepairKey=key;return;}
  const created=await transaction(async tx=>{
   const locked=await store.settings(tx,true);if(!locked||locked.version!==s.version||locked.worker_owner!==owner)return null;
   return store.createJob(tx,{operationId:op,action:'purge',scope:'resources',source:'automatic',settings:locked,resources});
  });
  if(created)ingressRepairKey=key;
 }
 const integer=(value,fallback,min,max)=>Number.isInteger(value)&&value>=min&&value<=max?value:fallback;
 // 单批台账写入保持小事务：生产磁盘fsync较慢，大事务提交超过查询超时会导致整次扫描中断。
 const jobChunk=500;
 const mediaIdFromUrl=url=>/\/api\/v1\/media\/([1-9][0-9]{0,19})\/content\?/.exec(String(url??''))?.[1]??null;
 const attemptsLimit=config=>integer(config.maxAttempts,3,1,10);
 const retryDelay=attempts=>Math.min(3600,30*2**Math.min(6,Math.max(0,Number(attempts)-1)));
 const paused=(config,job)=>config.preloadPaused===true||Array.isArray(config.pausedPreloadJobs)&&config.pausedPreloadJobs.includes(job.id);
 async function preloadReady(executor,config){
  // 同一站点跨任务、跨域名占槽；未知结果及Complete待正文核验都不能提前释放。
  const [{inflight,uncertain}]=await executor.query("SELECT COUNT(*) inflight,COALESCE(SUM(IF(b.state='unknown' OR EXISTS(SELECT 1 FROM esa_cache_items i WHERE i.batch_id=b.id AND i.state='unknown'),1,0)),0) uncertain FROM esa_cache_batches b JOIN esa_cache_jobs j ON j.id=b.job_id WHERE j.site_id=? AND j.action='preload' AND b.state IN ('submitting','submitted','unknown')",[config.siteId]);
  // 未知提交是安全屏障，提高配置并发也不能绕过。
  if(Number(uncertain)>0||Number(inflight)>=integer(config.preloadConcurrency,1,1,2))return false;
  const interval=integer(config.preloadIntervalSeconds,10,0,3600);
  if(!interval)return true;
  const [{elapsed}]=await executor.query("SELECT TIMESTAMPDIFF(MICROSECOND,MAX(b.updated_at),UTC_TIMESTAMP(3))/1000000 elapsed FROM esa_cache_batches b JOIN esa_cache_jobs j ON j.id=b.job_id WHERE j.site_id=? AND j.action='preload' AND b.state IN ('succeeded','failed')",[config.siteId]);
  return elapsed===null||Number(elapsed)>=interval;
 }
 const alarm=async(code)=>{try{await db.query('UPDATE esa_cache_settings SET worker_error=? WHERE id=1',[safeCode(code,'ESA_WORKER_FAILED')]);}catch{/* 不把秘密或SQL写入日志 */}};
 async function failItems(ids,code,message,state='failed'){for(const id of ids)await db.query('UPDATE esa_cache_items SET state=?,error_code=?,error_message=? WHERE id=? AND state=\'queued\'',[state,code,message,id]);}
 // 提交未拿到云端任务编号时结果无法核对，禁止自动重发；但这是永久占槽的死局。
 // 超时后只释放槽位并标为需人工确认，排队项继续，绝不把未知提交当作成功或自动补发。
 const UNKNOWN_RECOVERY_SECONDS=30*60;
 async function recoverUnknownSubmissions(){
  const batches=await db.query("SELECT id,job_id FROM esa_cache_batches WHERE state='unknown' AND provider_task_id IS NULL AND updated_at<=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL ? SECOND) ORDER BY updated_at LIMIT 20",[UNKNOWN_RECOVERY_SECONDS]);
  for(const b of batches){
   await transaction(async tx=>{
    const [{n}]=await tx.query("SELECT COUNT(*) n FROM esa_cache_batches WHERE id=? AND state='unknown' AND provider_task_id IS NULL",[b.id]);
    if(!Number(n))return;
    await tx.query("UPDATE esa_cache_items SET state='failed',error_code='SUBMISSION_UNKNOWN_EXPIRED',error_message='提交未取得ESA任务编号，未自动重发；请人工核对云端后重试' WHERE batch_id=? AND state='unknown'",[b.id]);
    await tx.query("UPDATE esa_cache_batches SET state='failed',error_code='SUBMISSION_UNKNOWN_EXPIRED',next_poll_at=UTC_TIMESTAMP(3) WHERE id=?",[b.id]);
    await store.log(tx,b.job_id,'UNKNOWN_SUBMISSION_EXPIRED','未知提交超过30分钟仍未取得ESA任务编号；已释放预热槽位，未自动重发，需人工确认后重试','warning');
   });
  }
 }
 async function reconcile(s){
  const current=await collect(s.config),map=new Map(current.map(r=>[r.id,r]));
  // 先短事务校验版本与租约并读取旧清单；随后的清单写入按批自动提交，刷新/预热任务逐个短事务创建。
  const previous=await transaction(async tx=>{
   const locked=await store.settings(tx,true);if(!locked||locked.version!==s.version||locked.worker_owner!==owner)return null;
   return store.resourceSnapshot(s);
  });
  if(previous===null)return false;
  const retired=[];
  // 正常访客或外部任务也可能填充缓存；旧公开URL失效不依赖本模块的预热历史。
  for(const p of previous){const now=map.get(p.id),old=parseJSON(p.metadata??{}),oldEligible=p.eligible!==undefined?Boolean(p.eligible):Boolean(old.eligible);if(now&&now.fingerprint===p.fingerprint&&Boolean(now.eligible)===oldEligible)continue;
   retired.push({id:p.id,url:p.url??old.url,fingerprint:p.fingerprint});
  }
  let dependencyId=null;
  // 单列依赖串成完整刷新链；预热依赖链尾，而不是仅等待最后一批独立刷新。
  for(let offset=0;offset<retired.length;offset+=jobChunk){const chunk=retired.slice(offset,offset+jobChunk),op=stableUUID('invalidate-chain-v1:'+s.config.siteId+':'+chunk.map(r=>r.id+':'+r.fingerprint+':'+(map.get(r.id)?.fingerprint??'removed')).sort().join('|')+':after:'+(dependencyId??''));const created=await transaction(async tx=>{const locked=await store.settings(tx,true);if(!locked||locked.version!==s.version||locked.worker_owner!==owner)return null;return store.createJob(tx,{operationId:op,action:'purge',scope:'resources',source:'automatic',settings:s,resources:chunk,dependencyId});});if(!created)return false;dependencyId=created.id;}
  await store.syncResources(s,current,previous);
  if(!s.config.autoPreload)return true;
  const done=new Set();
  for(let offset=0;offset<current.length;offset+=1000){const ids=current.slice(offset,offset+1000).map(r=>r.id);const rows=await db.query("SELECT DISTINCT i.resource_id,i.fingerprint FROM esa_cache_items i JOIN esa_cache_jobs j ON j.id=i.job_id WHERE i.resource_id IN (?) AND j.site_id=? AND j.domain=? AND j.action='preload' AND (j.source='automatic' OR i.state IN ('queued','submitting','submitted','unknown','succeeded'))",[ids,s.config.siteId,s.config.domain]);for(const r of rows)done.add(r.resource_id+':'+r.fingerprint);}
  const [{n}]=await db.query("SELECT COUNT(*) n FROM esa_cache_items WHERE state IN ('queued','submitting','submitted','unknown')"),room=Math.max(0,200000-Number(n));
  const candidates=current.filter(r=>esaResourcePolicy(r,s.config).eligible&&!done.has(r.id+':'+r.fingerprint)).sort((a,b)=>Number(b.ownerType==='plan')-Number(a.ownerType==='plan')).slice(0,room);
  for(let offset=0;offset<candidates.length;offset+=jobChunk){const chunk=candidates.slice(offset,offset+jobChunk);const created=await transaction(async tx=>{const locked=await store.settings(tx,true);if(!locked||locked.version!==s.version||locked.worker_owner!==owner)return null;return store.createJob(tx,{operationId:stableUUID('automatic:'+s.config.siteId+':'+chunk.map(r=>r.id+':'+r.fingerprint).sort().join('|')),action:'preload',scope:'incremental',source:'automatic',settings:s,resources:chunk,dependencyId});});if(!created)return false;}
  return true;
 }
 async function poll(s,provider){
  const batches=await db.query("SELECT b.*,j.action,j.site_id,j.domain FROM esa_cache_batches b JOIN esa_cache_jobs j ON j.id=b.job_id WHERE b.state IN ('submitted','unknown') AND b.provider_task_id IS NOT NULL AND b.next_poll_at<=UTC_TIMESTAMP(3) ORDER BY IF(j.action='purge',0,1),b.next_poll_at LIMIT 1");
  const b=batches[0];if(!b)return false;
  if(b.site_id!==s.config.siteId||b.domain!==s.config.domain){await db.query('UPDATE esa_cache_batches SET next_poll_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 5 MINUTE) WHERE id=?',[b.id]);return false;}
  const items=await db.query("SELECT * FROM esa_cache_items WHERE batch_id=? AND state IN ('submitted','unknown')",[b.id]);
  if(!items.length){await db.query("UPDATE esa_cache_batches SET state='succeeded' WHERE id=?",[b.id]);return true;}
  try{
   const results=await provider.describe(b.action,b.site_id,{taskId:b.provider_task_id,urls:items.map(i=>i.url),sentAt:new Date(b.sent_at).toISOString()});
   const mapped=new Map(results.map(r=>[r.url,{...r}])),verified=new Map(),successResources=new Map();
   // 官方Complete只表示云任务终态；每轮最多验证一个资源，串行完整GET不占用数据库事务。
   // 尚未轮到正文验证的Complete仍保持submitted，避免同轮大量下载争抢源站带宽。
   if(b.action==='preload'){
    let checked=false,current,scope;
    const scopedCollect=async(mediaId)=>{const options=mediaId?{mediaId}:undefined;return new Map((await collect(s.config,options)).filter(resource=>esaResourcePolicy(resource,s.config).eligible).map(resource=>[resource.id,resource]));};
    for(const item of items){const result=mapped.get(item.url);if(result?.status!=='succeeded')continue;
     if(checked||stopping){result.status='submitted';continue;}checked=true;
     current??=await scopedCollect(mediaIdFromUrl(item.url));
     const resource=current.get(item.resource_id);let verification;
     if(!resource||resource.url!==item.url||resource.fingerprint!==item.fingerprint)verification={ok:false,code:'RESOURCE_CHANGED',message:'资源已下架、权限变化或版本更新，未读取旧缓存正文',attempts:[]};
     else{
      scope={mediaId:resource.mediaId??mediaIdFromUrl(item.url)};
      const probe=await originProbe(resource).catch(()=>({ok:false,code:'ORIGIN_UNAVAILABLE',message:'源站公开表示核验失败，不能确认预热成功'}));
      verification=probe.ok&&probe.edgeCacheTtlSeconds>0?await edgeVerifier(resource,{expected:probe.expected}).catch(()=>({ok:false,code:'EDGE_VERIFICATION_FAILED',message:'边缘完整正文核验失败，未确认预热成功',attempts:[]})):probe.ok?{ok:false,code:'ORIGIN_CACHE_DISABLED',message:'源站共享缓存未开启，未确认预热成功',attempts:[]}:{...probe,attempts:[]};
      if(verification.ok){const latest=await scopedCollect(scope.mediaId);if(latest.get(item.resource_id)?.fingerprint!==item.fingerprint||latest.get(item.resource_id)?.url!==item.url)verification={...verification,ok:false,code:'RESOURCE_CHANGED',message:'正文读取期间资源或公开资格发生变化，不能确认当前版本成功'};}
     }
     if(verification.ok&&resource)successResources.set(item.id,resource);
     verified.set(item.id,verification);if(!verification.ok){result.status='failed';result.reasonCode=safeCode(verification.code,'EDGE_VERIFICATION_FAILED');}
    }
   }
   await transaction(async tx=>{
    const latest=await store.settings(tx,true);if(!latest||latest.version!==s.version||latest.worker_owner!==owner)return;
    for(const item of items){const result=mapped.get(item.url);if(!result||!['submitted','succeeded','failed'].includes(result.status))continue;
     const unresolved=['ESA_TASK_HISTORY_EXPIRED','ESA_TASK_ID_MISSING','ESA_TASK_STATE_CONFLICT'].includes(result.reasonCode);
     if(unresolved)result.status='unknown';
     const verification=verified.get(item.id),code=result.status==='failed'||unresolved?safeCode(result.reasonCode,'PROVIDER_TASK_FAILED'):null,message=unresolved?'官方任务结果无法确认，禁止自动重发，请人工核对':result.status==='failed'?verification?.message??'ESA确认资源任务失败，请查看失败代码后重试':null;
     const progress=result.progress==null?null:String(result.progress).slice(0,16).replace(/[^0-9.%]/g,'');
     await tx.query('UPDATE esa_cache_items SET state=?,provider_progress=?,error_code=?,error_message=? WHERE id=? AND state IN (\'submitted\',\'unknown\')',[result.status,progress,code,message,item.id]);
     // 仅明确的官方暂态失败可重发；正文验收失败、未知终态都不自动再次占用云额度。
     if(b.action==='preload'&&result.status==='failed'&&!verification&&result.retryable===true&&Number(item.attempts)<attemptsLimit(latest.config)){
      await tx.query("UPDATE esa_cache_items SET state='queued',next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL ? SECOND),error_message='官方确认暂态失败，已安排有限退避重试' WHERE id=? AND state='failed'",[retryDelay(item.attempts),item.id]);
      await store.log(tx,b.job_id,'RETRY_SCHEDULED','官方确认预热暂态失败；按退避计划重试，未知任务不会重发','warning');
     }
     if(verification){
      const label='资源'+item.resource_id.slice(0,12);
      for(const metric of verification.attempts??[]){
       await store.log(tx,b.job_id,'EDGE_BODY_METRICS',(label+' 第'+metric.attempt+'次 '+metric.cacheStatus+' '+metric.bytes+'B SHA256='+metric.sha256+' TTFB='+metric.ttfbMs+'ms 正文='+metric.bodyMs+'ms 总计='+metric.totalMs+'ms 速度='+metric.bytesPerSecond+'B/s').slice(0,255));
       await store.log(tx,b.job_id,'EDGE_BODY_NODE',(label+' 第'+metric.attempt+'次 Age='+metric.age+' Cachetime='+metric.cachetime+' Savetime='+metric.savetime+' Via='+metric.via+' Node='+metric.node).slice(0,255));
      }
      await store.log(tx,b.job_id,verification.ok?'EDGE_BODY_VERIFIED':'EDGE_BODY_NOT_VERIFIED',label+(verification.ok?'：完整正文长度/强ETag/摘要及快速HIT核验通过':'：'+(verification.message??'完整正文尚未确认就绪')),(verification.ok?'info':'warning'));
     }
     if(result.status==='succeeded'&&b.action==='preload'&&verification?.ok){const res=successResources.get(item.id);if(res)await tx.query("INSERT INTO esa_cache_resources(id,site_id,domain,url,plan_id,media_id,variant,fingerprint,metadata,active,last_success_fingerprint,last_success_at,scanned_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE url=VALUES(url),plan_id=VALUES(plan_id),media_id=VALUES(media_id),variant=VALUES(variant),fingerprint=VALUES(fingerprint),metadata=JSON_SET(VALUES(metadata),'$.publicIssued',COALESCE(JSON_EXTRACT(metadata,'$.publicIssued'),CAST('false' AS JSON))),active=1,last_success_fingerprint=VALUES(last_success_fingerprint),last_success_at=UTC_TIMESTAMP(3)",[res.id,b.site_id??s.config.siteId,b.domain??s.config.domain,res.url,res.planId??'0',res.mediaId,res.variant,res.fingerprint,JSON.stringify(res),res.fingerprint]);else await tx.query('UPDATE esa_cache_resources SET last_success_fingerprint=?,last_success_at=UTC_TIMESTAMP(3) WHERE id=? AND fingerprint=? AND active=1',[item.fingerprint,item.resource_id,item.fingerprint]);}
     if(result.status==='succeeded'&&b.action==='purge')await tx.query('UPDATE esa_cache_resources SET last_success_fingerprint=NULL,last_success_at=NULL WHERE id=? AND site_id=? AND domain=?',[item.resource_id,b.site_id,b.domain]);
    }
    const states=await tx.query('SELECT state,COUNT(*) n FROM esa_cache_items WHERE batch_id=? GROUP BY state',[b.id]);
    const pending=states.some(r=>['submitted','unknown'].includes(r.state)),uncertain=states.some(r=>r.state==='unknown'),failed=states.some(r=>['failed','queued'].includes(r.state));
    await tx.query('UPDATE esa_cache_batches SET state=?,poll_attempts=poll_attempts+1,next_poll_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 30 SECOND) WHERE id=?',[uncertain?'unknown':pending?'submitted':failed?'failed':'succeeded',b.id]);
    if(!pending)await store.log(tx,b.job_id,failed?'PROVIDER_COMPLETED_WITH_FAILURES':'PROVIDER_COMPLETED',failed?'官方任务结束，部分资源失败或正文未通过验证':b.action==='preload'?'官方任务完成且本批全部公开图片正文快速完整可读':'官方查询确认本批刷新全部完成',failed?'warning':'info');
   });
  }catch(e){await db.query('UPDATE esa_cache_batches SET poll_attempts=poll_attempts+1,error_code=?,next_poll_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 60 SECOND) WHERE id=?',[safeCode(e.code),b.id]);}
  // 官方任务可能被历史保留策略清理。未取得终态不能宣布成功，也不能重新预热。
  if(Date.now()-new Date(b.sent_at).getTime()>3*86400000)await transaction(async tx=>{await tx.query("UPDATE esa_cache_items SET state='unknown',error_code='PROVIDER_RESULT_EXPIRED',error_message='超过官方结果核查窗口，终态未知，禁止自动重发' WHERE batch_id=? AND state='submitted'",[b.id]);await tx.query("UPDATE esa_cache_batches SET state='unknown',next_poll_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 DAY) WHERE id=?",[b.id]);});
  return true;
 }
 async function dependenciesResolved(job,s){
  const visited=new Set([job.id]);let dependencyId=job.dependency_id;
  while(dependencyId){
   // 损坏/成环/超深的链不能被当作刷新已完成；不递归SQL，保持有界查询。
   if(visited.has(dependencyId)||visited.size>=1024)return false;visited.add(dependencyId);
   const [dependency]=await db.query('SELECT j.id,j.action,j.site_id,j.domain,j.dependency_id,EXISTS(SELECT 1 FROM esa_cache_items i WHERE i.job_id=j.id) AS has_items FROM esa_cache_jobs j WHERE j.id=?',[dependencyId]);
   if(!dependency||dependency.action!=='purge'||dependency.site_id!==s.config.siteId||dependency.domain!==s.config.domain||Number(dependency.has_items)!==1)return false;
   const [unconfirmed]=await db.query("SELECT i.id FROM esa_cache_items i JOIN esa_cache_jobs j ON j.id=i.job_id WHERE i.job_id=? AND i.state<>'succeeded' AND (i.state IN ('queued','submitting','submitted','unknown') OR NOT EXISTS(SELECT 1 FROM esa_cache_items newer JOIN esa_cache_jobs nj ON nj.id=newer.job_id WHERE newer.resource_id=i.resource_id AND nj.site_id=j.site_id AND nj.domain=j.domain AND nj.action='purge' AND newer.id>i.id AND newer.state='succeeded')) LIMIT 1",[dependencyId]);
   if(unconfirmed)return false;
   // 即使链尾已成功，也复核全部祖先，覆盖历史任务、人工重试及乱序终态。
   dependencyId=dependency.dependency_id;
  }
  return true;
 }
 async function submit(s,provider){
  const pausedJobs=Array.isArray(s.config.pausedPreloadJobs)&&s.config.pausedPreloadJobs.length?s.config.pausedPreloadJobs:[''];
  const [job]=await db.query("SELECT j.* FROM esa_cache_jobs j WHERE EXISTS(SELECT 1 FROM esa_cache_items i WHERE i.job_id=j.id AND i.state='queued' AND i.next_attempt_at<=UTC_TIMESTAMP(3) AND (j.action='purge' OR i.url LIKE '%ownerType=plan%')) AND (j.action='purge' OR (?=0 AND j.id NOT IN (?))) ORDER BY IF(j.action='purge',0,1),j.created_at,j.id LIMIT 1",[s.config.preloadPaused===true?1:0,pausedJobs]);if(!job)return;
  if(job.action==='preload'&&paused(s.config,job))return;
  // 自动预热任务仅处理方案资源；历史非方案项由后台逐批标记跳过，避免阻塞方案预热队列。
  const planOnly=job.action==='preload'&&job.source==='automatic';
  const items=await db.query("SELECT * FROM esa_cache_items WHERE job_id=? AND state='queued' AND next_attempt_at<=UTC_TIMESTAMP(3)"+(planOnly?" AND url LIKE '%ownerType=plan%'":"")+" ORDER BY id LIMIT ?",[job.id,job.action==='preload'?1:s.config.batchSize]);if(!items.length)return;
  const ids=items.map(i=>i.id);
  if(job.site_id!==s.config.siteId||job.domain!==s.config.domain){await failItems(ids,'SETTINGS_CHANGED','站点或域名已变化；禁止向其他站点提交旧任务','skipped');return;}
  const waitPublicMutation=tx=>tx.query("UPDATE esa_cache_items SET error_code='WAITING_PUBLIC_MUTATION',error_message='公开图片变更正在等待旧缓存失效；暂停新预热，刷新继续',next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 30 SECOND) WHERE id IN (?) AND state='queued'",[ids]);
  if(job.action==='preload'&&s.config.publicMutationGate){await waitPublicMutation(db);return;}
  if(!await dependenciesResolved(job,s)){if(job.source==='automatic')await db.query("UPDATE esa_cache_items SET error_code='WAITING_CACHE_ORDER',error_message='全部前置刷新尚未确认成功；等待刷新或人工重试刷新',next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 30 SECOND) WHERE job_id=? AND state='queued'",[job.id]);else await db.query("UPDATE esa_cache_items SET error_code='WAITING_CACHE_ORDER',error_message='全部前置刷新尚未确认成功；等待刷新或人工重试刷新',next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 30 SECOND) WHERE id IN (?) AND state='queued'",[ids]);return;}
  // 旧预热的官方终态先于刷新；同URL的新预热必须等所有旧刷新完成，防止时序倒置。
  const [other]=job.action==='purge'
   ?await db.query("SELECT i.id FROM esa_cache_items i JOIN esa_cache_jobs j ON j.id=i.job_id WHERE i.resource_id IN (?) AND j.site_id=? AND j.domain=? AND j.action='preload' AND i.state IN ('submitting','submitted','unknown') LIMIT 1",[items.map(i=>i.resource_id),s.config.siteId,s.config.domain])
   :await db.query("SELECT i.id FROM esa_cache_items i JOIN esa_cache_jobs j ON j.id=i.job_id WHERE i.resource_id IN (?) AND j.site_id=? AND j.domain=? AND j.action='purge' AND (i.state IN ('queued','submitting','submitted','unknown') OR (i.state IN ('failed','skipped') AND NOT EXISTS(SELECT 1 FROM esa_cache_items newer JOIN esa_cache_jobs nj ON nj.id=newer.job_id WHERE newer.resource_id=i.resource_id AND nj.site_id=j.site_id AND nj.domain=j.domain AND nj.action='purge' AND newer.id>i.id AND newer.state='succeeded'))) LIMIT 1",[items.map(i=>i.resource_id),s.config.siteId,s.config.domain]);
  if(other){if(job.source==='automatic')await db.query("UPDATE esa_cache_items SET error_code='WAITING_CACHE_ORDER',error_message='等待同URL的前置云任务确认，避免旧缓存回填',next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 30 SECOND) WHERE job_id=? AND state='queued'",[job.id]);else await db.query("UPDATE esa_cache_items SET error_code='WAITING_CACHE_ORDER',error_message='等待同URL的前置云任务确认，避免旧缓存回填',next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 30 SECOND) WHERE id IN (?) AND state='queued'",[ids]);return;}
  let selected=items;
  const cacheTtls=new Map();
  if(job.action==='preload'){
   if(!await preloadReady(db,s.config))return;
   const current=new Map((await collect(s.config)).filter(r=>esaResourcePolicy(r,s.config).eligible).map(r=>[r.id,r]));selected=[];
   for(const item of items){if(stopping)return;const r=current.get(item.resource_id);if(!r||r.fingerprint!==item.fingerprint){await failItems([item.id],'RESOURCE_CHANGED','资源已下架、权限变化或版本更新，跳过旧预热','skipped');continue;}
    const probe=await originProbe(r).catch(()=>({ok:false,code:'ORIGIN_UNAVAILABLE',message:'源站缓存资格核验失败，未提交预热'}));
    if(!probe.ok){
     if(['INGRESS_ORIGIN_CACHE_DISABLED','INGRESS_REPRESENTATION_MISMATCH','INGRESS_ORIGIN_WATERMARK_UNCONFIRMED','INGRESS_ORIGIN_TYPE_MISMATCH'].includes(probe.code)){
      try{await ensureIngressRepair(s,current);}catch{/* 下轮重试刷新安排，不把旧缓存头误记为终态失败 */}
      if(job.source==='automatic')await db.query("UPDATE esa_cache_items SET error_code=?,error_message=?,next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 60 SECOND) WHERE job_id=? AND state='queued' AND url LIKE '%ownerType=plan%'",[safeCode(probe.code),'公开入口仍命中旧缓存头，已安排刷新旧缓存后重试',job.id]);
      else await db.query("UPDATE esa_cache_items SET error_code=?,error_message=?,next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 60 SECOND) WHERE id=? AND state='queued'",[safeCode(probe.code),'公开入口仍命中旧缓存头，已安排刷新旧缓存后重试',item.id]);
      continue;
     }
     if(['ORIGIN_TIMEOUT','ORIGIN_UNAVAILABLE','ORIGIN_RATE_LIMITED','ORIGIN_BUSY','INGRESS_ORIGIN_TIMEOUT','INGRESS_ORIGIN_UNAVAILABLE','INGRESS_ORIGIN_RATE_LIMITED','INGRESS_ORIGIN_BUSY'].includes(probe.code)){
      const retry=Number(item.attempts)+1<attemptsLimit(s.config);
      await db.query("UPDATE esa_cache_items SET state=?,attempts=attempts+1,error_code=?,error_message=?,next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL ? SECOND) WHERE id=? AND state='queued'",[retry?'queued':'failed',safeCode(probe.code),retry?'源站暂时不可用，已安排有限退避重试':probe.message,retryDelay(Number(item.attempts)+1),item.id]);
     }else await failItems([item.id],safeCode(probe.code),probe.message);continue;
    }
    if(!(probe.edgeCacheTtlSeconds>0)){await failItems([item.id],'ORIGIN_CACHE_DISABLED','源站共享缓存TTL为0，未提交预热');continue;}
    cacheTtls.set(item.id,Math.min(probe.edgeCacheTtlSeconds,integer(s.config.edgeCacheTtlSeconds,31536000,60,31536000)));selected.push(item);
   }
  }
  if(!selected.length)return;
  // 每批重新只读获取权益与剩余额度，未知或过期站点能力不凭旧快照放行。
  const caps=await provider.discover(s.config.siteId);
  if(!caps.domains?.includes(s.config.domain)||!(job.action==='preload'?(caps.preloadSupported??caps.preloadAvailable):(caps.purgeSupported??caps.purgeAvailable))){await failItems(selected.map(i=>i.id),'ESA_CAPABILITY_UNAVAILABLE','当前站点、套餐、加速记录或配额不支持此操作');return;}
  const quota=job.action==='preload'?caps.quotas?.preload:caps.quotas?.purge;
  if(!Number.isFinite(quota?.remaining)||!Number.isFinite(quota?.limit30Day)||quota.limit30Day<0||quota.limit30Day>0&&!Number.isFinite(quota?.remaining30Day)){await failItems(selected.map(i=>i.id),'ESA_QUOTA_UNKNOWN','无法确认官方日/月剩余额度，未发送请求');return;}
  let batch;
  await transaction(async tx=>{
   const now=await store.settings(tx,true);if(!now||now.version!==s.version||!now.config.workerEnabled)return;
   if(now.worker_owner!==owner||stopping)return;
   // HEAD资格检查在事务外；认领前必须在同一settings排他锁下再次检查持久门。
   if(job.action==='preload'&&now.config.publicMutationGate){await waitPublicMutation(tx);return;}
   if(job.action==='preload'){
    if(paused(now.config,job))return;
    if(!await preloadReady(tx,now.config))return;
    const unique=[];let duplicates=0;
    // settings行锁串行化认领；只合并同站点、URL及版本的待处理/在途任务，不冒认对方成功。
    for(const item of selected){
     // resource_id始终为完整URL摘要；按现有资源索引查失效历史，避免全队列逐URL扫描。
     const [cached]=await tx.query("SELECT r.id FROM esa_cache_resources r WHERE r.id=? AND r.site_id=? AND r.domain=? AND r.active=1 AND r.fingerprint=? AND r.last_success_fingerprint=? AND r.last_success_at>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL ? SECOND) AND NOT EXISTS(SELECT 1 FROM esa_cache_items p JOIN esa_cache_jobs pj ON pj.id=p.job_id WHERE p.resource_id=r.id AND pj.action='purge' AND pj.site_id=r.site_id AND p.created_at>=r.last_success_at) LIMIT 1",[item.resource_id,s.config.siteId,s.config.domain,item.fingerprint,item.fingerprint,cacheTtls.get(item.id)]);
     if(cached){await tx.query("UPDATE esa_cache_items SET state='skipped',error_code='ALREADY_CACHED',error_message='当前版本已完成完整缓存验收，仍在TTL内且之后没有刷新任务，未重复预热' WHERE id=? AND state='queued'",[item.id]);await store.log(tx,job.id,'ALREADY_CACHED','当前版本已有有效的完整正文验收记录，已跳过重复预热');continue;}
     const [pending]=await tx.query("SELECT i.id FROM esa_cache_items i JOIN esa_cache_jobs j ON j.id=i.job_id WHERE j.action='preload' AND j.site_id=? AND j.domain=? AND i.resource_id=? AND i.fingerprint=? AND i.id<>? AND (i.state IN ('submitting','submitted','unknown') OR (i.state='queued' AND i.id<?)) ORDER BY i.id LIMIT 1 FOR UPDATE",[s.config.siteId,s.config.domain,item.resource_id,item.fingerprint,item.id,item.id]);
     if(pending){await tx.query("UPDATE esa_cache_items SET state='skipped',error_code='DUPLICATE_PENDING',error_message='已有同站点同版本资源的待处理或在途预热任务；本项未重复提交，不代表预热成功' WHERE id=? AND state='queued'",[item.id]);duplicates++;}
     else unique.push(item);
    }
    if(duplicates)await store.log(tx,job.id,'DUPLICATE_PENDING','本批'+duplicates+'项已有同版本待处理或在途预热任务，已跳过且未重复提交ESA');
    selected=unique;if(!selected.length)return;
   }
   const [{elapsed}]=await tx.query('SELECT TIMESTAMPDIFF(MICROSECOND,last_request_at,UTC_TIMESTAMP(3))/1000 elapsed FROM esa_cache_settings WHERE id=1');
   if(elapsed!==null&&Number(elapsed)<60000/s.config.requestsPerMinute)return;
   const [{daily,monthly}]=await tx.query("SELECT COALESCE(SUM(IF(b.sent_at>=DATE_SUB(DATE(UTC_TIMESTAMP()+INTERVAL 8 HOUR),INTERVAL 8 HOUR),b.url_count,0)),0) daily,COALESCE(SUM(b.url_count),0) monthly FROM esa_cache_batches b JOIN esa_cache_jobs j ON j.id=b.job_id WHERE j.site_id=? AND j.action=? AND b.sent_at>=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 30 DAY)",[s.config.siteId,job.action]);
   const localLimit=job.action==='preload'?s.config.dailyPreloadLimit:s.config.dailyPurgeLimit;
   // 既往不确定提交也预留预算；官方用量可能含这些请求，重复扣减是保守上界。
   const available=Math.min(localLimit-Number(daily),quota.remaining-Number(daily),quota.limit30Day===0?Infinity:quota.remaining30Day-Number(monthly));
   if(available<1){await tx.query("UPDATE esa_cache_items SET error_code='ESA_QUOTA_WAIT',error_message='本地上限或官方日/月配额不足，保持待处理',next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE) WHERE id IN (?) AND state='queued'",[selected.map(i=>i.id)]);return;}
   selected=selected.slice(0,Math.floor(available));const locked=await tx.query("SELECT id FROM esa_cache_items WHERE id IN (?) AND state='queued' FOR UPDATE",[selected.map(i=>i.id)]);if(locked.length!==selected.length)return;
   batch=randomUUID();await tx.query("INSERT INTO esa_cache_batches(id,job_id,state,url_count) VALUES(?,?,'submitting',?)",[batch,job.id,selected.length]);
   await tx.query("UPDATE esa_cache_items SET state='submitting',batch_id=?,attempts=attempts+1,error_code=NULL,error_message=NULL WHERE id IN (?) AND state='queued'",[batch,selected.map(i=>i.id)]);
   await tx.query('UPDATE esa_cache_settings SET last_request_at=UTC_TIMESTAMP(3),lease_until=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 120 SECOND),capabilities=? WHERE id=1',[JSON.stringify(caps)]);await store.log(tx,job.id,'SUBMITTING','提交意图和配额已持久化，正在调用ESA');
  });
  if(!batch)return;
  try{
   const result=await provider.submit(job.action,s.config.siteId,selected.map(i=>i.url));if(!result?.taskId)throw Object.assign(Error(),{uncertain:true,code:'ESA_MISSING_TASK_ID'});
   await transaction(async tx=>{await tx.query("UPDATE esa_cache_batches SET state='submitted',provider_task_id=?,provider_request_id=?,next_poll_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 15 SECOND) WHERE id=?",[String(result.taskId),result.requestId??null,batch]);await tx.query("UPDATE esa_cache_items SET state='submitted' WHERE batch_id=? AND state='submitting'",[batch]);await store.log(tx,job.id,'SUBMITTED','ESA已接受任务；等待官方查询确认实际完成');});
  }catch(e){
   const unknown=e.uncertain!==false,code=safeCode(e.code),retryable=!unknown&&e.retryable===true&&selected.every(i=>Number(i.attempts)+1<s.config.maxAttempts);
   await transaction(async tx=>{await tx.query('UPDATE esa_cache_batches SET state=?,error_code=? WHERE id=?',[unknown?'unknown':'failed',code,batch]);await tx.query('UPDATE esa_cache_items SET state=?,error_code=?,error_message=?,next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL ? SECOND) WHERE batch_id=? AND state IN (\'submitting\',\'submitted\')',[unknown?'unknown':retryable?'queued':'failed',code,unknown?'ESA提交结果未知；保留配额占用，禁止自动重发':retryable?'ESA明确拒绝本次请求，将按退避计划重试':'ESA明确拒绝任务，请核对配置和失败代码',Math.min(3600,30*2**Math.min(6,Number(selected[0].attempts))),batch]);await store.log(tx,job.id,unknown?'SUBMISSION_UNKNOWN':retryable?'RETRY_SCHEDULED':'SUBMISSION_REJECTED',unknown?'网络或确认写入失败，不能确认ESA是否已接受；禁止自动重发':retryable?'官方明确拒绝且可重试，已安排有界退避':'官方明确拒绝，任务失败',unknown?'warning':'error');});
  }
 }
 async function tick(){
  if(stopping||running)return running;
  running=(async()=>{if(!await store.lease(owner))return;
   const renew=setInterval(()=>{void store.lease(owner).catch(()=>{});},20000);renew.unref?.();
   try{
    // 每次获独占租约均恢复遗留意图，涵盖活进程COMMIT未知和其他实例崩溃接管。
    await store.recover();
    try{await recoverUnknownSubmissions();}catch(e){await alarm(e.code??'ESA_RECOVERY_FAILED');}
    const s=await store.settings();if(!s||!s.credentials||!s.config.siteId||!s.config.domain)return;
    let scanReady=!scanBlocked;
    if(wakeRequested||Date.now()-lastScan>60000){wakeRequested=false;try{scanReady=await reconcile(s);scanBlocked=!scanReady;if(!scanReady)wakeRequested=true;}catch(e){scanReady=false;scanBlocked=true;await alarm(e.code??'ESA_SCAN_FAILED');}lastScan=Date.now();}
    if(!s.config.workerEnabled)return;
    await retireOutOfScopePreloadItems();
    const provider=providerFactory(await vault.unseal(s.credentials));
    // 查询已提交任务独立于自动预热开关；先查官方状态，再认领下一批。
    await poll(s,provider);if(!stopping&&scanReady)await submit(s,provider);
    if(!scanBlocked)await db.query('UPDATE esa_cache_settings SET worker_error=NULL WHERE id=1');
   }finally{clearInterval(renew);await store.release(owner);}
  })().catch(e=>alarm(e.code)).finally(()=>{running=null;});return running;
 }
 return {async start(){await store.initialize();timer=setInterval(()=>{void tick();},intervalMs);timer.unref?.();void tick();},wake(){wakeRequested=true;void tick();},tick,async stop(){stopping=true;clearInterval(timer);await running;await store.release(owner);}};
}
