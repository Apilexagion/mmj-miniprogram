import {randomUUID} from 'node:crypto';
import {esaDefaults,esaStamp,parseJSON,uuidPattern,esaHash} from './esa-config.js';
import {failure} from './content-common.js';

export const itemStates=Object.freeze(['queued','submitting','submitted','succeeded','failed','unknown','skipped']);
export const esaISO=v=>v==null?null:new Date(v).toISOString();
export function jobCounts(rows){const c=Object.fromEntries(itemStates.map(k=>[k,0]));for(const r of rows)c[r.state]=Number(r.n);c.total=Object.values(c).reduce((a,b)=>a+b,0);return c;}
export function jobStatus(c){if(c.unknown)return 'unknown';if(c.submitting||c.submitted)return 'running';if(c.queued)return 'queued';return c.failed?(c.succeeded?'partial_failed':'failed'):'completed';}
export function stableUUID(value){const h=esaHash(value);return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-'+((parseInt(h[16],16)&3)|8).toString(16)+h.slice(17,20)+'-'+h.slice(20,32);}
export function createESAStore(database){
 async function settings(tx=database,lock=false){const [r]=await tx.query('SELECT * FROM esa_cache_settings WHERE id=1'+(lock==='share'?' FOR SHARE':lock?' FOR UPDATE':''));return r?{...r,config:{...esaDefaults,...parseJSON(r.config)},capabilities:r.capabilities?parseJSON(r.capabilities):null}:null;}
 async function initialize(){await database.query('INSERT IGNORE INTO esa_cache_settings(id,version,config) VALUES(1,1,?)',[JSON.stringify(esaDefaults)]);}
 async function log(tx,job,code,message,level='info'){await tx.query('INSERT INTO esa_cache_logs(job_id,level,code,message) VALUES(?,?,?,?)',[job,level,code,message]);}
 async function info(id,tx=database){
  const [j]=await tx.query('SELECT * FROM esa_cache_jobs WHERE id=?',[id]);if(!j)throw failure(404,'NOT_FOUND','缓存任务不存在');
  const rows=await tx.query('SELECT state,COUNT(*) n FROM esa_cache_items WHERE job_id=? GROUP BY state',[id]),counts=jobCounts(rows);
  const s=await settings(tx),paused=j.action==='preload'&&Boolean(s?.config.pausedPreloadJobs?.includes(j.id)),globalPaused=j.action==='preload'&&s?.config.preloadPaused===true;
  return {id:j.id,operationId:j.operation_id,action:j.action,scope:j.scope,source:j.source,status:(paused||globalPaused)&&counts.queued&&!counts.submitting&&!counts.submitted&&!counts.unknown?'paused':jobStatus(counts),paused,globalPaused,siteId:j.site_id,domain:j.domain,settingsVersion:j.settings_version,dependencyId:j.dependency_id,createdAt:esaISO(j.created_at),counts,completedPercent:counts.total?Math.floor(100*(counts.succeeded+counts.failed+counts.skipped)/counts.total):100};
 }
 async function createJob(tx,{operationId=randomUUID(),action,scope,source='manual',settings:s,resources,actorId=null,dependencyId=null}){
  if(!uuidPattern.test(operationId))throw failure(400,'INVALID_OPERATION_ID','操作编号无效');
  const [existing]=await tx.query('SELECT id FROM esa_cache_jobs WHERE operation_id=?',[operationId]);if(existing)return info(existing.id,tx);
  if(!['preload','purge'].includes(action)||!['all','incremental','plan','resources'].includes(scope)||!resources.length)throw failure(422,'EMPTY_RESOURCES','没有符合当前操作条件的资源');
  if(resources.length>100000)throw failure(422,'TOO_MANY_RESOURCES','单次任务超过100000条，请按范围分次执行');
  const [{n}]=await tx.query("SELECT COUNT(*) n FROM esa_cache_items WHERE state IN ('queued','submitting','submitted','unknown')");if(!(action==='purge'&&source==='automatic')&&Number(n)+resources.length>200000)throw failure(429,'ESA_QUEUE_FULL','待确认任务已达队列容量，请先处理已有任务');
  const id=randomUUID();await tx.query('INSERT INTO esa_cache_jobs(id,operation_id,action,scope,source,site_id,domain,settings_version,dependency_id,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)',[id,operationId,action,scope,source,s.config.siteId,s.config.domain,s.version,dependencyId,actorId]);
  const unique=[...new Map(resources.map(r=>[r.id,r])).values()];
  for(let i=0;i<unique.length;i+=100){const chunk=unique.slice(i,i+100);await tx.query('INSERT INTO esa_cache_items(job_id,resource_id,fingerprint,url) VALUES ?',[chunk.map(r=>[id,r.id,r.fingerprint,r.url])]);}
  await log(tx,id,'QUEUED','资源已进入持久化队列；尚未提交ESA');return info(id,tx);
 }
 async function list(page,pageSize){const [{n}]=await database.query('SELECT COUNT(*) n FROM esa_cache_jobs'),rows=await database.query('SELECT id FROM esa_cache_jobs ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?',[pageSize,(page-1)*pageSize]),items=[];for(const r of rows)items.push(await info(r.id));return {items,total:Number(n),page,pageSize};}
 async function details(id,page,pageSize){const result=await info(id),items=await database.query('SELECT i.*,b.provider_task_id FROM esa_cache_items i LEFT JOIN esa_cache_batches b ON b.id=i.batch_id WHERE i.job_id=? ORDER BY i.id LIMIT ? OFFSET ?',[id,pageSize,(page-1)*pageSize]),logs=await database.query('SELECT * FROM esa_cache_logs WHERE job_id=? ORDER BY id DESC LIMIT 100',[id]);return {...result,items:items.map(r=>({id:String(r.id),resourceId:r.resource_id,url:r.url,state:r.state,attempts:Number(r.attempts),errorCode:r.error_code,errorMessage:r.error_message,providerTaskId:r.provider_task_id,providerProgress:r.provider_progress,nextAttemptAt:esaISO(r.next_attempt_at),updatedAt:esaISO(r.updated_at)})),logs:logs.reverse().map(r=>({id:String(r.id),createdAt:esaISO(r.created_at),level:r.level,code:r.code,message:r.message})),page,pageSize,total:result.counts.total};}
 async function pauseJob(tx,id,paused){
  const s=await settings(tx,true),[job]=await tx.query('SELECT id,action FROM esa_cache_jobs WHERE id=?',[id]);
  if(!job)throw failure(404,'NOT_FOUND','缓存任务不存在');
  if(job.action!=='preload')throw failure(422,'PURGE_CANNOT_PAUSE','权限撤回和缓存刷新任务不能暂停');
  const ids=new Set(s.config.pausedPreloadJobs??[]),before=ids.has(id);
  if(before!==paused){
   if(Number(s.version)>=4294967295)throw failure(409,'VERSION_LIMIT','配置版本已达上限');
   if(paused){if(ids.size>=1000)throw failure(409,'TOO_MANY_PAUSED_JOBS','暂停任务已达上限，请先恢复已有任务');ids.add(id);}else ids.delete(id);
   await tx.query('UPDATE esa_cache_settings SET version=version+1,config=? WHERE id=1',[JSON.stringify({...s.config,pausedPreloadJobs:[...ids]})]);
   await log(tx,id,paused?'PRELOAD_PAUSED':'PRELOAD_RESUMED',paused?'暂停后续预热提交；在途官方查询、正文验证和安全刷新继续':'预热任务恢复，由持久队列继续执行');
  }
  return info(id,tx);
 }
 async function lease(owner){const r=await database.query('UPDATE esa_cache_settings SET worker_owner=?,lease_until=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 120 SECOND) WHERE id=1 AND (lease_until IS NULL OR lease_until<UTC_TIMESTAMP(3) OR worker_owner=?)',[owner,owner]);return r.affectedRows===1;}
 async function release(owner){await database.query('UPDATE esa_cache_settings SET worker_owner=NULL,lease_until=NULL WHERE id=1 AND worker_owner=?',[owner]);}
 async function recover(){
  // 发出云请求之前已落盘；进程在响应落盘前退出时，不能知道云端是否接受，绝不重发。
  await database.transaction(async tx=>{const rows=await tx.query("SELECT id,job_id FROM esa_cache_batches WHERE state='submitting' FOR UPDATE");for(const b of rows){await tx.query("UPDATE esa_cache_batches SET state='unknown',error_code='SUBMISSION_INTERRUPTED' WHERE id=?",[b.id]);await tx.query("UPDATE esa_cache_items SET state='unknown',error_code='SUBMISSION_INTERRUPTED',error_message='进程在提交确认前退出；结果未知，禁止自动重发' WHERE batch_id=? AND state='submitting'",[b.id]);await log(tx,b.job_id,'SUBMISSION_INTERRUPTED','服务已恢复；上次提交结果未知，保留配额占用并等待核查','warning');}});
 }
async function syncResources(tx,s,current){
 const previous=await tx.query("SELECT id,url,fingerprint,JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.eligible')) AS eligible FROM esa_cache_resources WHERE site_id=? AND domain=? AND active=1",[s.config.siteId,s.config.domain]);
 const prevById=new Map(previous.map(r=>[r.id,r])),currentIds=new Set(current.map(r=>r.id)),changed=[];
 for(const r of current){const p=prevById.get(r.id);if(!p||p.fingerprint!==r.fingerprint||Boolean(p.eligible==='true')!==Boolean(r.eligible))changed.push(r);}
 // 只写新增或变化行；数万稳定资源的扫描不再产生整表重写与热点锁。
 for(let i=0;i<changed.length;i+=100){const chunk=changed.slice(i,i+100);await tx.query("INSERT INTO esa_cache_resources(id,site_id,domain,url,plan_id,media_id,variant,fingerprint,metadata,active) VALUES ? ON DUPLICATE KEY UPDATE last_success_fingerprint=IF(site_id=VALUES(site_id) AND domain=VALUES(domain),last_success_fingerprint,NULL),last_success_at=IF(site_id=VALUES(site_id) AND domain=VALUES(domain),last_success_at,NULL),site_id=VALUES(site_id),domain=VALUES(domain),plan_id=VALUES(plan_id),media_id=VALUES(media_id),variant=VALUES(variant),fingerprint=VALUES(fingerprint),metadata=JSON_SET(VALUES(metadata),'$.publicIssued',COALESCE(JSON_EXTRACT(metadata,'$.publicIssued'),CAST('false' AS JSON))),active=1,scanned_at=UTC_TIMESTAMP(3)",[chunk.map(r=>[r.id,s.config.siteId,s.config.domain,r.url,r.planId,r.mediaId,r.variant,r.fingerprint,JSON.stringify(r),1])]);}
 const missing=previous.filter(p=>!currentIds.has(p.id)).map(p=>p.id);
 for(let i=0;i<missing.length;i+=500)await tx.query('UPDATE esa_cache_resources SET active=0 WHERE site_id=? AND domain=? AND id IN (?)',[s.config.siteId,s.config.domain,missing.slice(i,i+500)]);
 await tx.query('UPDATE esa_cache_settings SET last_scan_at=UTC_TIMESTAMP(3) WHERE id=1');
 return previous.map(p=>({id:p.id,url:p.url,fingerprint:p.fingerprint,eligible:p.eligible==='true'}));
}
async function enrich(current,s){if(!current.length)return [];const rows=[];for(let i=0;i<current.length;i+=500){const chunk=current.slice(i,i+500);rows.push(...await database.query('SELECT id,last_success_fingerprint,last_success_at FROM esa_cache_resources WHERE site_id=? AND domain=? AND id IN (?)',[s.config.siteId,s.config.domain,chunk.map(r=>r.id)]));}const byId=new Map(rows.map(r=>[r.id,r])),since=Date.now()-s.config.edgeCacheTtlSeconds*1000;return current.map(r=>{const previous=byId.get(r.id);return {...r,changed:previous?.last_success_fingerprint!==r.fingerprint||!previous?.last_success_at||new Date(previous.last_success_at).getTime()<=since};});}
 return {database,settings,initialize,log,info,createJob,list,details,pauseJob,lease,release,recover,syncResources,enrich,stamp:esaStamp};
}
