import test from 'node:test';
import assert from 'node:assert/strict';
import {createESAWorker} from '../src/esa-worker.js';
import {esaDefaults} from '../src/esa-config.js';

// 执行真实worker；SQL、store持久化、ESA和源站均为窄替身。
// 本文件验证调度分支、绑定的站点范围及集合调用次数，不证明真实MySQL锁、事务或SQL执行计划。
function deferred(){let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};}
const siteId='10001',domain='cdn.example.com';
function resource(index,overrides={}){
 return {id:index.toString(16).padStart(64,'0'),planId:String(index),planIds:[String(index)],planTitle:'fixture-plan',mediaId:String(index),kind:'image',variant:'original',url:'https://'+domain+'/api/v1/media/'+index+'/content?ownerType=plan&ownerId='+index,bytes:32,fingerprint:'a'.repeat(64),eligible:true,reason:null,...overrides};
}
function fixture({current=[],previous=[],autoPreload=false,onCollect,pollBatch=null,queuedJob=null,queuedItems=[],barrier=false,done=[],dependencies=[]}={}){
 const state={version:1,credentials:'fixture-only-encrypted-value',worker_owner:null,config:{...esaDefaults,siteId,domain,autoPreload,workerEnabled:true,publicCacheEnabled:true}};
 const trace={sql:[],collects:0,syncs:0,recoveries:0,polls:0,jobSelections:0,descriptions:0,submissions:0,originChecks:0,jobs:[],errors:[],logs:[]};
 let collectHook=onCollect;
 const snapshot=()=>({...state,config:{...state.config}});
 async function query(sql,values=[]){
  trace.sql.push({sql,values});
  if(sql.startsWith('SELECT DISTINCT i.resource_id,i.fingerprint')){
   assert.equal(values[1],siteId);assert.equal(values[2],domain);assert.ok(values[0].length<=1000);
   return done.filter(r=>values[0].includes(r.resource_id));
  }
  if(sql.startsWith('SELECT COUNT(*) n FROM esa_cache_items'))return [{n:0}];
  if(sql.startsWith('SELECT COUNT(*) inflight'))return [{inflight:0}];
  if(sql.startsWith('SELECT TIMESTAMPDIFF(MICROSECOND,MAX(b.updated_at)'))return [{elapsed:null}];
  if(sql.startsWith('SELECT b.*,j.action')){trace.polls++;return pollBatch?[pollBatch]:[];}
  if(sql.startsWith("SELECT id,job_id FROM esa_cache_batches WHERE state='unknown'"))return []; // 未知提交回收：本测试不构造超时批次。
  if(sql.startsWith('SELECT * FROM esa_cache_items WHERE batch_id='))return [{id:'900',url:resource(1).url,resource_id:resource(1).id,fingerprint:resource(1).fingerprint}];
  if(sql.startsWith('SELECT state,COUNT(*) n FROM esa_cache_items WHERE batch_id='))return [{state:'submitted',n:1}];
  if(sql.startsWith('SELECT j.* FROM esa_cache_jobs')){trace.jobSelections++;return queuedJob?[queuedJob]:[];}
  if(sql.startsWith('SELECT * FROM esa_cache_items WHERE job_id='))return queuedItems;
  if(sql.startsWith('SELECT j.id,j.action,j.site_id,j.domain,j.dependency_id,EXISTS('))return dependencies.filter(job=>job.id===values[0]);
  if(sql.startsWith('SELECT i.id FROM esa_cache_items i JOIN esa_cache_jobs j ON j.id=i.job_id WHERE i.job_id=?')){
   assert.ok(sql.includes("i.state IN ('queued','submitting','submitted','unknown')"));assert.ok(sql.includes("newer.state='succeeded'"));
   return dependencies.some(job=>job.id===values[0]&&job.blocked)?[{id:'fixture-unconfirmed'}]:[];
  }
  if(sql.startsWith('SELECT i.id FROM esa_cache_items i JOIN esa_cache_jobs j')){
   assert.equal(values[1],siteId);assert.equal(values[2],domain);return barrier?[{id:'800'}]:[];
  }
  if(sql.startsWith('UPDATE esa_cache_settings SET worker_error=?')){trace.errors.push(values[0]);return {affectedRows:1};}
  if(sql.startsWith('UPDATE esa_cache_settings SET worker_error=NULL')||sql.startsWith('UPDATE esa_cache_batches SET ')||sql.startsWith('UPDATE esa_cache_items SET '))return {affectedRows:1};
  throw Error('替身未声明此SQL分支：'+sql);
 }
 const db={query,async transaction(work){return work({query});}};
 const store={
  database:db,
  async lease(owner){state.worker_owner=owner;return true;},
  async release(owner){if(state.worker_owner===owner)state.worker_owner=null;},
  async recover(){trace.recoveries++;},
  async settings(){return snapshot();},
  async resourceSnapshot(s){assert.equal(s.config.siteId,siteId);assert.equal(s.config.domain,domain);return previous;},
  async syncResources(s,items,prev){assert.equal(s.config.siteId,siteId);assert.equal(s.config.domain,domain);assert.equal(items,current);assert.equal(prev,previous);trace.syncs++;},
  async createJob(_tx,job){assert.ok(job.resources.length>0&&job.resources.length<=10000);trace.jobs.push(job);return {id:'fixture-job-'+trace.jobs.length};},
  async log(_tx,_job,code){trace.logs.push(code);},
  async info(){throw Error('本场景不应读取整任务依赖');},
 };
 const provider={
  async describe(){trace.descriptions++;return [{url:resource(1).url,status:'submitted',progress:40,reasonCode:'ESA_PROCESSING'}];},
  async discover(){throw Error('本场景不应调用站点提交能力');},
  async submit(){trace.submissions++;throw Error('本场景禁止真实提交');},
 };
 const worker=createESAWorker({store,vault:{async unseal(){return {accessKeyId:'fixture-id',accessKeySecret:'fixture-secret'};}},providerFactory:()=>provider,
  async collect(config){assert.equal(config.siteId,siteId);assert.equal(config.domain,domain);trace.collects++;if(collectHook)await collectHook({state,trace});return current;},
  async originProbe(){trace.originChecks++;throw Error('本场景不应探测源站');},
 });
 return {worker,state,trace,setCollectHook(value){collectHook=value;}};
}

test('扫描期间配置版本冲突：保留wake，不提交；下一轮立即重新扫描',{timeout:2000},async()=>{
 const f=fixture({current:[resource(1)],onCollect({state}){state.version++;}});
 try{
  await f.worker.tick();
  assert.equal(f.trace.collects,1);assert.equal(f.trace.syncs,0);assert.equal(f.trace.jobs.length,0);
  assert.equal(f.trace.polls,1);assert.equal(f.trace.jobSelections,0);assert.equal(f.trace.submissions,0);
  f.setCollectHook(null);await f.worker.tick();
  assert.equal(f.trace.collects,2,'版本冲突不能吞掉wake并等一分钟');assert.equal(f.trace.syncs,1);assert.equal(f.trace.jobSelections,1);
  assert.equal(f.trace.recoveries,2,'每次持有租约均应恢复遗留意图');
 }finally{await f.worker.stop();}
});

test('扫描事务发现租约已被接管：不写清单、不提交，并保留下一轮扫描',{timeout:2000},async()=>{
 const f=fixture({current:[resource(1)],onCollect({state}){state.worker_owner='fixture-other-owner';}});
 try{
  await f.worker.tick();assert.equal(f.trace.syncs,0);assert.equal(f.trace.jobSelections,0);assert.equal(f.trace.jobs.length,0);
  f.setCollectHook(null);await f.worker.tick();assert.equal(f.trace.collects,2);assert.equal(f.trace.syncs,1);
 }finally{await f.worker.stop();}
});

test('扫描等待期间的新wake不会被成功扫描覆盖',{timeout:2000},async()=>{
 const entered=deferred(),resume=deferred();let first=true;
 const f=fixture({onCollect:async()=>{if(first){first=false;entered.resolve();await resume.promise;}}});
 try{
  const running=f.worker.tick();await entered.promise;f.worker.wake();resume.resolve();await running;
  await f.worker.tick();assert.equal(f.trace.collects,2);assert.equal(f.trace.syncs,2);
 }finally{resume.resolve();await f.worker.stop();}
});

test('扫描故障保留告警并阻止新提交，但仍核查已提交云任务',{timeout:2000},async()=>{
 const batch={id:'fixture-batch',job_id:'fixture-old-job',action:'preload',site_id:siteId,domain,provider_task_id:'fixture-cloud-task',sent_at:new Date()};
 const f=fixture({pollBatch:batch,onCollect(){throw Object.assign(Error('fixture-only'),{code:'ESA_SCAN_FIXTURE'});}});
 try{
  await f.worker.tick();
  assert.equal(f.trace.collects,1);assert.equal(f.trace.syncs,0);assert.equal(f.trace.polls,1);assert.equal(f.trace.descriptions,1);
  assert.equal(f.trace.jobSelections,0);assert.equal(f.trace.submissions,0);assert.deepEqual(f.trace.errors,['ESA_SCAN_FIXTURE']);
  assert.ok(f.trace.sql.some(r=>r.sql.startsWith('UPDATE esa_cache_items SET state=')&&r.values[0]==='submitted'&&r.values[1]==='40'));
  assert.equal(f.trace.sql.some(r=>r.sql.startsWith('UPDATE esa_cache_settings SET worker_error=NULL')),false);
 }finally{await f.worker.stop();}
});

test('12005条增量预热使用有界集合查询并分块，不逐URL查询历史',{timeout:3000},async()=>{
 const current=Array.from({length:12005},(_,i)=>resource(i+1)),f=fixture({current,autoPreload:true});
 try{
  await f.worker.tick();
  assert.equal(f.trace.syncs,1);assert.deepEqual(f.trace.jobs.map(j=>j.resources.length),Array.from({length:24},()=>500).concat(5));
  assert.ok(f.trace.jobs.every(j=>j.action==='preload'&&j.settings.config.siteId===siteId&&j.settings.config.domain===domain));
  const lookups=f.trace.sql.filter(r=>r.sql.startsWith('SELECT DISTINCT i.resource_id,i.fingerprint'));
  assert.equal(lookups.length,13);assert.equal(lookups.reduce((n,r)=>n+r.values[0].length,0),12005);
  assert.ok(f.trace.sql.length<25,'集合扫描不应对12005个URL分别执行SQL');
  assert.equal(f.trace.errors.length,0);assert.equal(f.trace.jobSelections,1);
 }finally{await f.worker.stop();}
});

test('12005条旧公开URL退出集合时全部分块刷新，不依赖预热历史',{timeout:3000},async()=>{
 const previous=Array.from({length:12005},(_,i)=>{const r=resource(i+1);return {id:r.id,fingerprint:r.fingerprint,metadata:JSON.stringify(r)};}),f=fixture({previous});
 try{
  await f.worker.tick();
  assert.deepEqual(f.trace.jobs.map(j=>j.resources.length),Array.from({length:24},()=>500).concat(5));assert.ok(f.trace.jobs.every(j=>j.action==='purge'&&j.source==='automatic'));
  assert.deepEqual(f.trace.jobs.map(j=>j.dependencyId),[null,...Array.from({length:24},(_,i)=>'fixture-job-'+(i+1))]);
  assert.equal(new Set(f.trace.jobs.flatMap(j=>j.resources.map(r=>r.id))).size,12005);
  assert.equal(f.trace.sql.some(r=>r.sql.includes("j.action='preload'")&&r.sql.includes('i.resource_id=?')),false);
  assert.ok(f.trace.sql.length<10);assert.equal(f.trace.errors.length,0);
 }finally{await f.worker.stop();}
});

test('公开资格丢失即使指纹未变也刷新旧URL',{timeout:2000},async()=>{
 const old=resource(1),current=[{...old,eligible:false,reason:'MEDIA_FILE_UNAVAILABLE'}],f=fixture({current,previous:[{id:old.id,fingerprint:old.fingerprint,metadata:old}]});
 try{
  await f.worker.tick();assert.equal(f.trace.jobs.length,1);assert.equal(f.trace.jobs[0].action,'purge');assert.equal(f.trace.jobs[0].resources[0].url,old.url);
 }finally{await f.worker.stop();}
});

test('SQL返回同站点刷新屏障时不探测源站、不向ESA提交',{timeout:2000},async()=>{
 const r=resource(1),job={id:'fixture-preload-job',action:'preload',site_id:siteId,domain,dependency_id:null};
 const f=fixture({current:[r],queuedJob:job,queuedItems:[{id:'701',resource_id:r.id,fingerprint:r.fingerprint,url:r.url,state:'queued'}],barrier:true});
 try{
  await f.worker.tick();assert.equal(f.trace.jobSelections,1);assert.equal(f.trace.originChecks,0);assert.equal(f.trace.submissions,0);
  assert.ok(f.trace.sql.some(r=>r.sql.includes("error_code='WAITING_CACHE_ORDER'")&&r.values[0].includes('701')));
 }finally{await f.worker.stop();}
});

test('多批旧URL刷新完整串链，新URL预热依赖刷新链尾',{timeout:3000},async()=>{
 const previous=Array.from({length:12005},(_,i)=>{const r=resource(i+1);return {id:r.id,fingerprint:r.fingerprint,metadata:r};});
 const f=fixture({previous,current:[resource(15000)],autoPreload:true});
 try{
  await f.worker.tick();assert.deepEqual(f.trace.jobs.map(j=>j.action),Array.from({length:25},()=>'purge').concat('preload'));
  assert.deepEqual(f.trace.jobs.map(j=>j.dependencyId),[null,...Array.from({length:25},(_,i)=>'fixture-job-'+(i+1))]);
  assert.equal(new Set(f.trace.jobs.map(j=>j.operationId)).size,26);
 }finally{await f.worker.stop();}
});

const dependency=(id,next=null,patch={})=>({id,action:'purge',site_id:siteId,domain,dependency_id:next,has_items:1,...patch});
function dependencyFixture(dependencies,action='preload'){
 const r=resource(15000),job={id:'fixture-dependent-job',action,site_id:siteId,domain,dependency_id:'purge-3'};
 return fixture({current:[r],queuedJob:job,queuedItems:[{id:'701',resource_id:r.id,fingerprint:r.fingerprint,url:r.url,state:'queued'}],dependencies});
}
test('即使刷新链尾成功，任意祖先未确认仍阻止新版预热和下一批刷新',{timeout:2000},async()=>{
 for(const action of ['preload','purge'])for(const at of ['purge-1','purge-2','purge-3']){
  const dependencies=[dependency('purge-3','purge-2'),dependency('purge-2','purge-1'),dependency('purge-1')].map(job=>({...job,blocked:job.id===at}));
  const f=dependencyFixture(dependencies,action);
  try{await f.worker.tick();assert.equal(f.trace.originChecks,0);assert.equal(f.trace.submissions,0);assert.ok(f.trace.sql.some(r=>r.sql.includes("error_code='WAITING_CACHE_ORDER'")));assert.equal(f.trace.errors.length,0);}finally{await f.worker.stop();}
 }
});
test('完整刷新祖先链全部确认后，才允许新版预热进入源站资格核验',{timeout:2000},async()=>{
 const f=dependencyFixture([dependency('purge-3','purge-2'),dependency('purge-2','purge-1'),dependency('purge-1')]);
 try{
  await f.worker.tick();assert.equal(f.trace.originChecks,1);
  assert.deepEqual(f.trace.sql.filter(r=>r.sql.startsWith('SELECT j.id,j.action,')).map(r=>r.values[0]),['purge-3','purge-2','purge-1']);
  assert.equal(f.trace.sql.some(r=>r.sql.includes("error_code='WAITING_CACHE_ORDER'")),false);assert.equal(f.trace.errors.length,0);
 }finally{await f.worker.stop();}
});
test('缺失、空项、跨站点、非刷新和成环依赖全部失败闭锁',{timeout:2000},async()=>{
 for(const dependencies of [[],[dependency('purge-3',null,{has_items:0})],[dependency('purge-3',null,{site_id:'20002'})],[dependency('purge-3',null,{domain:'other.example.com'})],[dependency('purge-3',null,{action:'preload'})],[dependency('purge-3','missing')],[dependency('purge-3','purge-3')],[dependency('purge-3','purge-2'),dependency('purge-2','purge-3')]]){
  const f=dependencyFixture(dependencies);
  try{await f.worker.tick();assert.equal(f.trace.originChecks,0);assert.equal(f.trace.submissions,0);assert.ok(f.trace.sql.some(r=>r.sql.includes("error_code='WAITING_CACHE_ORDER'")));assert.equal(f.trace.errors.length,0);}finally{await f.worker.stop();}
 }
});
test('超深刷新依赖链有界停止，不跳过安全屏障',{timeout:3000},async()=>{
 const dependencies=Array.from({length:1024},(_,index)=>dependency(index===0?'purge-3':'depth-'+index,'depth-'+(index+1))),f=dependencyFixture(dependencies);
 try{await f.worker.tick();assert.equal(f.trace.originChecks,0);assert.equal(f.trace.submissions,0);assert.equal(f.trace.sql.filter(r=>r.sql.startsWith('SELECT j.id,j.action,')).length,1023);assert.ok(f.trace.sql.some(r=>r.sql.includes("error_code='WAITING_CACHE_ORDER'")));}finally{await f.worker.stop();}
});
