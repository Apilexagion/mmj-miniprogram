import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createESAWorker} from '../src/esa-worker.js';
import {esaDefaults} from '../src/esa-config.js';
import {jobCounts,jobStatus} from '../src/esa-store.js';

// 执行真实worker，SQL状态、ESA与源站为窄内存替身；不连接网络或生产。
// 验证认领分支、SQL参数与状态/配额效果，不替代真实MySQL锁与事务测试。
const siteId='10001',domain='static.example.com',fingerprint='a'.repeat(64);
function resource(n,fp=fingerprint){return {id:n.toString(16).padStart(64,'0'),fingerprint:fp,url:'https://'+domain+'/api/v1/media/'+n+'/content?ownerType=plan&ownerId=1',eligible:true,kind:'image'};}
function fixture({current=[resource(1)],onOrigin,probeResult={ok:true,edgeCacheTtlSeconds:2592000}}={}){
 const state={version:1,credentials:'fixture-ciphertext-only',worker_owner:null,config:{...esaDefaults,siteId,domain,autoPreload:false,workerEnabled:true,publicCacheEnabled:true,requestsPerMinute:60}};
 const jobs=[],items=[],batches=[],trace={submissions:[],logs:[],dedupChecks:[],rateReads:0,quotaReads:0,requestWrites:0,intents:0,originChecks:0,unhandled:[],cached:new Set(),completionElapsed:null};
 let nextItem=0;
 function addJob(resources,{action='preload',site=siteId,host=domain,itemState='queued',due=true}={}){
  const job={id:randomUUID(),action,site_id:site,domain:host,source:'manual',dependency_id:null};jobs.push(job);
  for(const r of resources)items.push({id:String(++nextItem),job_id:job.id,resource_id:r.id,fingerprint:r.fingerprint,url:r.url,state:itemState,attempts:0,due});
  return job;
 }
 const snapshot=()=>({...state,config:{...state.config}});
 const forIds=ids=>items.filter(i=>ids.map(String).includes(i.id));
 const jobFor=i=>jobs.find(j=>j.id===i.job_id);
 async function query(sql,values=[],tx=null){
  if(sql.startsWith('SELECT b.*,j.action'))return []; // 测试只推进提交，云端状态不会伪装完成。
  if(sql.startsWith("SELECT id,job_id FROM esa_cache_batches WHERE state='unknown'"))return []; // 未知提交回收：本测试不构造超时批次。
  if(sql.startsWith('SELECT j.* FROM esa_cache_jobs'))return jobs.filter(j=>(j.action==='purge'||!values[0]&&!values[1].includes(j.id))&&items.some(i=>i.job_id===j.id&&i.state==='queued'&&i.due)).sort((a,b)=>(a.action==='purge'?0:1)-(b.action==='purge'?0:1)).slice(0,1);
  if(sql.startsWith('SELECT COUNT(*) inflight')){const active=items.filter(i=>jobFor(i).site_id===values[0]&&jobFor(i).action==='preload'&&['submitting','submitted','unknown'].includes(i.state)),ids=new Set(active.map(i=>i.batch_id??i.job_id));return [{inflight:ids.size,uncertain:active.some(i=>i.state==='unknown')?1:0}];}
  if(sql.startsWith('SELECT TIMESTAMPDIFF(MICROSECOND,MAX(b.updated_at)'))return [{elapsed:trace.completionElapsed}];
  if(sql.startsWith('SELECT r.id FROM esa_cache_resources')){assert.equal(tx?.settingsLocked,true);assert(sql.includes('p.created_at>=r.last_success_at'));assert(sql.includes('INTERVAL ? SECOND'));return trace.cached.has(values[0])?[{id:values[0]}]:[];}
  if(sql.startsWith('SELECT * FROM esa_cache_items WHERE job_id='))return items.filter(i=>i.job_id===values[0]&&i.state==='queued'&&i.due).slice(0,values[1]).map(i=>({...i}));
  if(sql.startsWith("SELECT i.id FROM esa_cache_items i JOIN esa_cache_jobs j ON j.id=i.job_id WHERE j.action='preload'")){
   assert.equal(tx?.settingsLocked,true,'去重必须在已锁settings的认领事务中');
   assert.equal(state.worker_owner,tx.owner,'去重前必须确认当前租约owner');
   assert(sql.endsWith('FOR UPDATE'));assert(sql.includes("(i.state='queued' AND i.id<?)"));assert.deepEqual(values.slice(0,2),[siteId,domain]);assert.equal(values[4],values[5]);
   const [site,host,id,fp,self,earlier]=values;trace.dedupChecks.push({site,host,id,fp,self});
   return items.filter(i=>{const j=jobFor(i);return j.action==='preload'&&j.site_id===site&&j.domain===host&&i.resource_id===id&&i.fingerprint===fp&&i.id!==String(self)&&(['submitting','submitted','unknown'].includes(i.state)||i.state==='queued'&&BigInt(i.id)<BigInt(earlier));}).slice(0,1).map(i=>({id:i.id}));
  }
  if(sql.startsWith('SELECT i.id FROM esa_cache_items i JOIN esa_cache_jobs j')){
   const [ids,site,host]=values;
   return items.filter(i=>{const j=jobFor(i),purge=sql.includes("j.action='purge'");return ids.includes(i.resource_id)&&j.site_id===site&&j.domain===host&&j.action===(purge?'purge':'preload')&&(purge?['queued','submitting','submitted','unknown']:['submitting','submitted','unknown']).includes(i.state);}).slice(0,1).map(i=>({id:i.id}));
  }
  if(sql.startsWith("UPDATE esa_cache_items SET state='skipped',error_code='DUPLICATE_PENDING'")){
   assert.equal(tx?.settingsLocked,true);const i=items.find(i=>i.id===String(values[0]));assert(i);if(i.state==='queued'){i.state='skipped';i.error_code='DUPLICATE_PENDING';}return {affectedRows:1};
  }
  if(sql.startsWith("UPDATE esa_cache_items SET state='skipped',error_code='ALREADY_CACHED'")){const i=items.find(i=>i.id===String(values[0]));i.state='skipped';i.error_code='ALREADY_CACHED';return {affectedRows:1};}
  if(sql.startsWith('UPDATE esa_cache_items SET state=?,attempts=attempts+1')){const i=items.find(i=>i.id===String(values[4]));i.state=values[0];i.attempts++;i.error_code=values[1];i.due=false;trace.retryDelay=values[3];return {affectedRows:1};}
  if(sql.startsWith('UPDATE esa_cache_items SET state=?,error_code=')){const i=items.find(i=>i.id===String(values[3]));i.state=values[0];i.error_code=values[1];return {affectedRows:1};}
  if(sql.startsWith("UPDATE esa_cache_items SET error_code='WAITING_CACHE_ORDER'")){for(const i of forIds(values[0]).filter(i=>i.state==='queued')){i.error_code='WAITING_CACHE_ORDER';i.due=false;}return {affectedRows:1};}
  if(sql.startsWith("UPDATE esa_cache_items SET error_code='WAITING_PUBLIC_MUTATION'")){for(const i of forIds(values[0]).filter(i=>i.state==='queued')){i.error_code='WAITING_PUBLIC_MUTATION';i.due=false;}return {affectedRows:1};}
  if(sql.startsWith('SELECT TIMESTAMPDIFF')){trace.rateReads++;return [{elapsed:60000}];} // 不复验限速；每次提交均已过间隔。
  if(sql.startsWith('SELECT COALESCE(SUM(IF(b.sent_at')){trace.quotaReads++;return [{daily:batches.reduce((n,b)=>n+b.url_count,0),monthly:batches.reduce((n,b)=>n+b.url_count,0)}];}
  if(sql.startsWith("SELECT id FROM esa_cache_items WHERE id IN (?) AND state='queued'"))return forIds(values[0]).filter(i=>i.state==='queued').map(i=>({id:i.id}));
  if(sql.startsWith('INSERT INTO esa_cache_batches')){assert.equal(tx?.settingsLocked,true);trace.intents++;batches.push({id:values[0],job_id:values[1],state:'submitting',url_count:values[2]});return {affectedRows:1};}
  if(sql.startsWith("UPDATE esa_cache_items SET state='submitting'")){for(const i of forIds(values[1]).filter(i=>i.state==='queued')){i.state='submitting';i.batch_id=values[0];i.attempts++;i.error_code=null;}return {affectedRows:1};}
  if(sql.startsWith('UPDATE esa_cache_settings SET last_request_at=')){trace.requestWrites++;return {affectedRows:1};}
  if(sql.startsWith("UPDATE esa_cache_batches SET state='submitted'")){const b=batches.find(b=>b.id===values[2]);assert(b);b.state='submitted';b.provider_task_id=values[0];return {affectedRows:1};}
  if(sql.startsWith("UPDATE esa_cache_items SET state='submitted'")){for(const i of items.filter(i=>i.batch_id===values[0]&&i.state==='submitting'))i.state='submitted';return {affectedRows:1};}
  if(sql.startsWith('UPDATE esa_cache_settings SET worker_error='))return {affectedRows:1};
  trace.unhandled.push(sql);throw Error('替身未声明SQL：'+sql);
 }
 const db={query,async transaction(fn){const tx={settingsLocked:false,owner:null};tx.query=(sql,values)=>query(sql,values,tx);return fn(tx);}};
 const store={database:db,async settings(tx,lock){if(lock){tx.settingsLocked=true;tx.owner=state.worker_owner;}return snapshot();},async lease(owner){state.worker_owner=owner;return true;},async release(owner){if(state.worker_owner===owner)state.worker_owner=null;},async recover(){},async resourceSnapshot(){return [];},async syncResources(){return [];},async log(_tx,job,code,message){trace.logs.push({job,code,message});}};
 const provider={async discover(){return {domains:[domain],preloadSupported:true,purgeSupported:true,preloadAvailable:true,purgeAvailable:true,quotas:{preload:{remaining:10000,limit30Day:0},purge:{remaining:10000,limit30Day:0}}};},async submit(action,site,urls){trace.submissions.push({action,site,urls});return {taskId:'fixture-task-'+trace.submissions.length};}};
 const worker=createESAWorker({store,vault:{async unseal(){return {accessKeyId:'fixture-only',accessKeySecret:'fixture-only'};}},providerFactory:()=>provider,async collect(){return current;},async originProbe(){trace.originChecks++;await onOrigin?.(state);return probeResult;}});
 return {worker,state,trace,items,jobs,batches,addJob,jobItems:job=>items.filter(i=>i.job_id===job.id),makeDue(){for(const i of items)i.due=true;}};
}

test('同站点首项仍submitted时后续任务保持排队，重复不冒认成功',async()=>{
 const f=fixture(),first=f.addJob([resource(1)]),second=f.addJob([resource(1)]);
 try{
  await f.worker.tick();assert.equal(f.trace.submissions.length,1);assert.equal(f.jobItems(first)[0].state,'submitted');
  await f.worker.tick();assert.equal(f.trace.submissions.length,1);assert.equal(f.trace.intents,1);assert.equal(f.batches[0].url_count,1);assert.equal(f.trace.rateReads,1);assert.equal(f.trace.quotaReads,1);assert.equal(f.trace.requestWrites,1);
  const duplicate=f.jobItems(second)[0];assert.equal(duplicate.state,'queued');assert.equal(duplicate.attempts,0);
  const counts=jobCounts([{state:duplicate.state,n:1}]);assert.equal(counts.succeeded,0);assert.equal(counts.queued,1);assert.equal(jobStatus(counts),'queued');assert.equal(f.trace.originChecks,1);
 }finally{await f.worker.stop();}
});

test('预热每批仅一个URL，batchSize不会扩大预热并发',async()=>{
 const a=resource(1),b=resource(2),f=fixture({current:[a,b]});f.state.config.batchSize=100;const next=f.addJob([a,b]);
 try{await f.worker.tick();assert.equal(f.trace.submissions.length,1);assert.deepEqual(f.trace.submissions[0].urls,[a.url]);assert.deepEqual(f.jobItems(next).map(i=>i.state),['submitted','queued']);assert.equal(f.batches[0].url_count,1);await f.worker.tick();assert.equal(f.trace.submissions.length,1);}finally{await f.worker.stop();}
});

test('更早queued尚未到期也可去重；全重复不创建批次或变更限速配额',async()=>{
 const f=fixture(),earlier=f.addJob([resource(1)],{due:false}),next=f.addJob([resource(1)]);
 try{await f.worker.tick();assert.equal(f.jobItems(earlier)[0].state,'queued');assert.equal(f.jobItems(next)[0].state,'skipped');assert.equal(f.trace.submissions.length,0);assert.equal(f.trace.intents,0);assert.equal(f.trace.rateReads,0);assert.equal(f.trace.quotaReads,0);assert.equal(f.trace.requestWrites,0);assert.equal(f.batches.length,0);}finally{await f.worker.stop();}
});

test('submitting、submitted及unknown均占站点槽位，不重发未知任务',async()=>{
 for(const itemState of ['submitting','submitted','unknown']){const f=fixture({current:[resource(1),resource(2)]});f.addJob([resource(1)],{itemState});const next=f.addJob([resource(2)]);try{await f.worker.tick();assert.equal(f.jobItems(next)[0].state,'queued',itemState);assert.equal(f.trace.originChecks,0);assert.equal(f.trace.submissions.length,0);assert.equal(f.trace.intents,0);}finally{await f.worker.stop();}}
});

test('此前预热已终态后明确新建全量任务允许再次预热',async()=>{
 for(const itemState of ['succeeded','failed','skipped']){const f=fixture();f.addJob([resource(1)],{itemState});const next=f.addJob([resource(1)]);try{await f.worker.tick();assert.equal(f.jobItems(next)[0].state,'submitted',itemState);assert.equal(f.trace.submissions.length,1);assert.equal(f.trace.intents,1);assert.equal(f.trace.logs.some(l=>l.code==='DUPLICATE_PENDING'),false);}finally{await f.worker.stop();}}
});

test('不同指纹不能绕过同URL刷新屏障，旧任务与刷新成功后才提交新版',async()=>{
 const old=resource(1,'b'.repeat(64)),updated=resource(1,'c'.repeat(64)),f=fixture({current:[updated]});
 const prior=f.addJob([old],{itemState:'submitted'}),purge=f.addJob([old],{action:'purge',itemState:'queued',due:false}),next=f.addJob([updated]);
 try{
  await f.worker.tick();assert.equal(f.jobItems(next)[0].state,'queued');assert.equal(f.jobItems(next)[0].error_code,'WAITING_CACHE_ORDER');assert.equal(f.trace.submissions.length,0);assert.equal(f.trace.dedupChecks.length,0);
  f.jobItems(prior)[0].state='succeeded';f.jobItems(purge)[0].state='succeeded';f.makeDue();await f.worker.tick();
  assert.equal(f.jobItems(next)[0].state,'submitted');assert.equal(f.trace.submissions.length,1);assert.equal(f.trace.submissions[0].action,'preload');assert.equal(f.trace.dedupChecks[0].fp,updated.fingerprint);assert.equal(f.trace.logs.some(l=>l.code==='DUPLICATE_PENDING'),false);
 }finally{await f.worker.stop();}
});

test('其他站点不占当前站点槽位，同站点其他域名仍占槽',async()=>{
 for(const foreign of [{site:'20002'},{host:'other.example.com'}]){const f=fixture();f.addJob([resource(1)],{itemState:'submitted',...foreign});const next=f.addJob([resource(1)]);try{await f.worker.tick();assert.equal(f.jobItems(next)[0].state,foreign.site?'submitted':'queued');assert.equal(f.trace.submissions.length,foreign.site?1:0);}finally{await f.worker.stop();}}
});

test('持久公开失效门暂停新预热，不做HEAD或创建提交意图',async()=>{
 const f=fixture();f.state.config.publicMutationGate={id:'fixture-gate'};const next=f.addJob([resource(1)]);
 try{await f.worker.tick();assert.equal(f.jobItems(next)[0].state,'queued');assert.equal(f.jobItems(next)[0].error_code,'WAITING_PUBLIC_MUTATION');assert.equal(f.trace.originChecks,0);assert.equal(f.trace.intents,0);assert.equal(f.trace.submissions.length,0);}finally{await f.worker.stop();}
});

test('HEAD之后新建的失效门仍在settings认领锁内阻止预热穿越',async()=>{
 const f=fixture({onOrigin(state){state.config.publicMutationGate={id:'fixture-gate'};}}),next=f.addJob([resource(1)]);
 try{await f.worker.tick();assert.equal(f.trace.originChecks,1);assert.equal(f.jobItems(next)[0].state,'queued');assert.equal(f.jobItems(next)[0].error_code,'WAITING_PUBLIC_MUTATION');assert.equal(f.trace.intents,0);assert.equal(f.trace.rateReads,0);assert.equal(f.trace.quotaReads,0);assert.equal(f.trace.submissions.length,0);}finally{await f.worker.stop();}
});

test('持久公开失效门不阻止purge任务提交',async()=>{
 const f=fixture();f.state.config.publicMutationGate={id:'fixture-gate'};const next=f.addJob([resource(1)],{action:'purge'});
 try{await f.worker.tick();assert.equal(f.jobItems(next)[0].state,'submitted');assert.equal(f.trace.originChecks,0);assert.equal(f.trace.intents,1);assert.equal(f.trace.submissions[0].action,'purge');}finally{await f.worker.stop();}
});

test('站点并发可配置为2，但第三个不同URL必须等待',async()=>{
 const rs=[resource(1),resource(2),resource(3)],f=fixture({current:rs});f.state.config.preloadConcurrency=2;const job=f.addJob(rs);
 try{await f.worker.tick();await f.worker.tick();await f.worker.tick();assert.equal(f.trace.submissions.length,2);assert.deepEqual(f.jobItems(job).map(i=>i.state),['submitted','submitted','queued']);assert(f.trace.submissions.every(s=>s.urls.length===1));}finally{await f.worker.stop();}
});
test('站点存在未知任务时，提高并发至2也不能绕过安全屏障',async()=>{
 const f=fixture({current:[resource(1),resource(2)]});f.state.config.preloadConcurrency=2;f.addJob([resource(1)],{itemState:'unknown'});const next=f.addJob([resource(2)]);try{await f.worker.tick();assert.equal(f.jobItems(next)[0].state,'queued');assert.equal(f.trace.originChecks,0);assert.equal(f.trace.submissions.length,0);}finally{await f.worker.stop();}
});
test('任务终态后仍遵循持久完成间隔，过间隔才提交下一项',async()=>{
 const f=fixture();f.trace.completionElapsed=9;const job=f.addJob([resource(1)]);
 try{await f.worker.tick();assert.equal(f.trace.submissions.length,0);assert.equal(f.trace.originChecks,0);f.trace.completionElapsed=10;await f.worker.tick();assert.equal(f.jobItems(job)[0].state,'submitted');}finally{await f.worker.stop();}
});
test('暂停全局或单任务只挡新预热，purge仍优先且继续提交',async()=>{
 for(const global of [true,false]){const f=fixture(),job=f.addJob([resource(1)]);if(global)f.state.config.preloadPaused=true;else f.state.config.pausedPreloadJobs=[job.id];
 try{await f.worker.tick();assert.equal(f.trace.submissions.length,0);const purge=f.addJob([resource(1)],{action:'purge'});await f.worker.tick();assert.equal(f.jobItems(purge)[0].state,'submitted');assert.equal(f.jobItems(job)[0].state,'queued');}finally{await f.worker.stop();}}
});
test('源站检查期间新增占槽或暂停，settings认领锁会重新阻止提交',async()=>{
 for(const change of [state=>{state.config.preloadPaused=true;},state=>{state.config.preloadConcurrency=1;}]){let f;f=fixture({onOrigin(state){change(state);if(!state.config.preloadPaused)f.addJob([resource(2)],{itemState:'unknown'});}});const job=f.addJob([resource(1)]);
 try{await f.worker.tick();assert.equal(f.trace.originChecks,1);assert.equal(f.trace.submissions.length,0);assert.equal(f.jobItems(job)[0].state,'queued');}finally{await f.worker.stop();}}
});
test('当前版本且TTL内无后续刷新的成功记录自动跳过，失效记录不会跳过',async()=>{
 for(const valid of [true,false]){const f=fixture(),r=resource(1),job=f.addJob([r]);if(valid)f.trace.cached.add(r.id);
 try{await f.worker.tick();assert.equal(f.jobItems(job)[0].state,valid?'skipped':'submitted');assert.equal(f.jobItems(job)[0].error_code,valid?'ALREADY_CACHED':null);assert.equal(f.trace.submissions.length,valid?0:1);assert.equal(f.trace.unhandled.length,0);}finally{await f.worker.stop();}}
});
test('源站共享TTL0拒绝预热，暂态HEAD失败仅有限退避重试',async()=>{
 const off=fixture({probeResult:{ok:true,edgeCacheTtlSeconds:0}}),offJob=off.addJob([resource(1)]);try{await off.worker.tick();assert.equal(off.jobItems(offJob)[0].state,'failed');assert.equal(off.jobItems(offJob)[0].error_code,'ORIGIN_CACHE_DISABLED');assert.equal(off.trace.submissions.length,0);}finally{await off.worker.stop();}
 const transient=fixture({probeResult:{ok:false,code:'ORIGIN_TIMEOUT',message:'fixture'}}),job=transient.addJob([resource(1)]);try{for(let attempt=1;attempt<=3;attempt++){transient.makeDue();await transient.worker.tick();assert.equal(transient.jobItems(job)[0].attempts,attempt);assert.equal(transient.trace.retryDelay,30*2**(attempt-1));}assert.equal(transient.jobItems(job)[0].state,'failed');assert.equal(transient.trace.submissions.length,0);}finally{await transient.worker.stop();}
});
test('经过Caddy的暂态预检失败会退避，旧缓存表示先刷新再试，身份错误直接失败且不提交',async()=>{
 for(const [code,retry] of [['ORIGIN_RATE_LIMITED',true],['ORIGIN_BUSY',true],['INGRESS_ORIGIN_TIMEOUT',true],['INGRESS_ORIGIN_UNAVAILABLE',true],['INGRESS_ORIGIN_RATE_LIMITED',true],['INGRESS_ORIGIN_BUSY',true],['INGRESS_ORIGIN_NOT_PUBLIC',false],['INGRESS_REPRESENTATION_MISMATCH',false]]){const f=fixture({probeResult:{ok:false,code,message:'fixture'}}),job=f.addJob([resource(1)]);try{await f.worker.tick();assert.equal(f.jobItems(job)[0].state,retry||code==='INGRESS_REPRESENTATION_MISMATCH'?'queued':'failed',code);assert.equal(f.trace.submissions.length,0);assert.equal(f.jobItems(job)[0].attempts,retry?1:0);}finally{await f.worker.stop();}}
});
