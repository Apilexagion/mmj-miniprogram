import test from 'node:test';
import assert from 'node:assert/strict';
import {createESAWorker} from '../src/esa-worker.js';
import {esaDefaults} from '../src/esa-config.js';

const domain='cdn.example.com',siteId='10001',fingerprint='a'.repeat(64),sha256='b'.repeat(64);
const resource=n=>({id:String(n).padStart(64,'0'),fingerprint,url:'https://'+domain+'/api/v1/media/'+n+'/content?ownerType=plan&ownerId=1&size=original&public=1&v=3&wmv=7',kind:'image',eligible:true});
const expected={etag:'"plan-watermarked-sha256-v2-1-'+sha256+'"',contentLength:2000000,sha256};
const metric={attempt:1,status:200,cacheStatus:'HIT',bytes:2000000,sha256,etag:expected.etag,ttfbMs:20,bodyMs:100,totalMs:120,bytesPerSecond:20000000,age:'50',cachetime:'2592000',savetime:'Thu, 03 Dec 2026 06:59:43 GMT',via:'fixture-edge,fixture-regional',node:'fixture'};
function fixture({action='preload',resources=[resource(1)],verifyResult={ok:true,attempts:[metric]},probeResult={ok:true,expected,edgeCacheTtlSeconds:2592000},providerStatus='succeeded',providerReasonCode,providerRetryable=false,afterVerify}={}){
 const state={version:1,credentials:'fixture-only',worker_owner:null,config:{...esaDefaults,siteId,domain,autoPreload:false,publicCacheEnabled:true}},items=resources.map((r,index)=>({id:String(index+1),resource_id:r.id,fingerprint:r.fingerprint,url:r.url,state:'submitted',attempts:1})),batch={id:'fixture-batch',job_id:'fixture-job',action,site_id:siteId,domain,provider_task_id:'fixture-task',sent_at:new Date(),state:'submitted'},trace={describes:0,verifies:0,probes:0,submissions:0,successWrites:0,successClears:0,logs:[],transactionDepth:0,locks:0,unhandled:[]};
 let current=resources;
 const snapshot=()=>({...state,config:{...state.config}});
 async function query(sql,values=[]){
  if(sql.startsWith('SELECT b.*,j.action'))return ['submitted','unknown'].includes(batch.state)?[{...batch}]:[];
  if(sql.startsWith("SELECT id,job_id FROM esa_cache_batches WHERE state='unknown'"))return []; // 未知提交回收：本测试不构造超时批次。
  if(sql.startsWith('SELECT * FROM esa_cache_items WHERE batch_id='))return items.filter(item=>['submitted','unknown'].includes(item.state)).map(item=>({...item}));
  if(sql.startsWith('SELECT j.* FROM esa_cache_jobs'))return [];
  if(sql.startsWith('SELECT i.id FROM esa_cache_items i JOIN esa_cache_jobs j'))return [];
  if(sql.startsWith('UPDATE esa_cache_items SET state=?')){assert(trace.transactionDepth>0);const item=items.find(item=>item.id===values[4]);if(item&&['submitted','unknown'].includes(item.state)){item.state=values[0];item.error_code=values[2];item.error_message=values[3];}return {affectedRows:1};}
  if(sql.startsWith("UPDATE esa_cache_items SET state='queued',next_attempt_at=")){const item=items.find(item=>item.id===values[1]);assert.equal(item.state,'failed');item.state='queued';trace.retryDelay=values[0];return {affectedRows:1};}
  if(sql.startsWith('UPDATE esa_cache_resources SET last_success_fingerprint=NULL')){trace.successClears++;assert(trace.transactionDepth>0);assert.deepEqual(values,[items[0].resource_id,siteId,domain]);return {affectedRows:1};}
  if(sql.startsWith('UPDATE esa_cache_resources SET last_success_fingerprint=')||sql.startsWith('INSERT INTO esa_cache_resources')){trace.successWrites++;assert(trace.transactionDepth>0);return {affectedRows:1};}
  if(sql.startsWith('SELECT state,COUNT(*) n')){const groups=new Map();for(const item of items)groups.set(item.state,(groups.get(item.state)??0)+1);return [...groups].map(([state,n])=>({state,n}));}
  if(sql.startsWith('UPDATE esa_cache_batches SET state=?')){batch.state=values[0];return {affectedRows:1};}
  if(sql.startsWith('UPDATE esa_cache_settings SET worker_error='))return {affectedRows:1};
  trace.unhandled.push(sql);throw Error('未声明SQL');
 }
 const db={query,async transaction(fn){trace.transactionDepth++;try{return await fn(db);}finally{trace.transactionDepth--;}}};
 const store={database:db,async lease(owner){state.worker_owner=owner;return true;},async release(owner){if(state.worker_owner===owner)state.worker_owner=null;},async recover(){},async settings(_tx,lock){if(lock){trace.locks++;assert(trace.transactionDepth>0);}return snapshot();},async resourceSnapshot(){return [];},async syncResources(){return [];},async log(_tx,_job,code,message,level){assert(message.length<=255);trace.logs.push({code,message,level});}};
 const provider={async describe(){trace.describes++;assert.equal(trace.transactionDepth,0);return items.map(item=>({url:item.url,status:providerStatus,progress:100,reasonCode:providerReasonCode,retryable:providerRetryable}));},async submit(){trace.submissions++;throw Error('轮询正文核验不得重复提交云预热');}};
 const worker=createESAWorker({store,vault:{async unseal(){return {};}},providerFactory:()=>provider,async collect(){return current;},async originProbe(r){trace.probes++;assert.equal(trace.transactionDepth,0);assert(resources.some(item=>item.id===r.id));return probeResult;},async edgeVerifier(r,options){trace.verifies++;assert.equal(trace.transactionDepth,0);assert.deepEqual(options.expected,expected);if(afterVerify)await afterVerify({state,setCurrent:items=>{current=items;}});return verifyResult;}});
 return {worker,state,trace,items,batch,setCurrent:items=>{current=items;}};
}

test('官方Complete之后先验证完整正文，再写成功指纹，日志保留实际SHA与计时',async()=>{
 const f=fixture();try{await f.worker.tick();assert.equal(f.items[0].state,'succeeded');assert.equal(f.trace.verifies,1);assert.equal(f.trace.probes,1);assert.equal(f.trace.successWrites,1);assert.equal(f.trace.submissions,0);assert.equal(f.trace.unhandled.length,0);assert(f.trace.logs.some(log=>log.code==='EDGE_BODY_METRICS'&&log.message.includes(sha256)&&log.message.includes('正文=100ms')));assert(f.trace.logs.some(log=>log.code==='EDGE_BODY_VERIFIED'));}finally{await f.worker.stop();}
});
test('官方Complete但慢HIT/正文失败均不计成功，不写增量成功指纹或重提云预热',async()=>{
 for(const code of ['EDGE_BODY_NOT_FAST','EDGE_BODY_HASH_MISMATCH','EDGE_BODY_TIMEOUT']){const f=fixture({verifyResult:{ok:false,code,message:'夹具未就绪',attempts:[metric]}});try{await f.worker.tick();assert.equal(f.items[0].state,'failed');assert.equal(f.items[0].error_code,code);assert.equal(f.trace.successWrites,0);assert.equal(f.trace.submissions,0);assert(f.trace.logs.some(log=>log.code==='EDGE_BODY_NOT_VERIFIED'));await f.worker.tick();assert.equal(f.trace.verifies,1,'终态失败不会自动重复正文核验或云预热');}finally{await f.worker.stop();}}
});
test('源站资格或可信表示预检失败时不读边缘旧正文',async()=>{
 const f=fixture({probeResult:{ok:false,code:'ORIGIN_CACHE_DISABLED',message:'源站资格不符'}});try{await f.worker.tick();assert.equal(f.items[0].state,'failed');assert.equal(f.items[0].error_code,'ORIGIN_CACHE_DISABLED');assert.equal(f.trace.verifies,0);assert.equal(f.trace.successWrites,0);}finally{await f.worker.stop();}
});
test('每轮最多验证一个公开资源，其他Complete保持处理中，下一轮再验证',async()=>{
 const f=fixture({resources:[resource(1),resource(2)]});try{await f.worker.tick();assert.deepEqual(f.items.map(item=>item.state),['succeeded','submitted']);assert.equal(f.trace.verifies,1);assert.equal(f.batch.state,'submitted');await f.worker.tick();assert.deepEqual(f.items.map(item=>item.state),['succeeded','succeeded']);assert.equal(f.trace.verifies,2);assert.equal(f.trace.successWrites,2);}finally{await f.worker.stop();}
});
test('待验证资源已下架或换版，不触碰旧URL且拒绝成功',async()=>{
 const f=fixture();f.setCurrent([]);try{await f.worker.tick();assert.equal(f.items[0].state,'failed');assert.equal(f.items[0].error_code,'RESOURCE_CHANGED');assert.equal(f.trace.probes,0);assert.equal(f.trace.verifies,0);assert.equal(f.trace.successWrites,0);}finally{await f.worker.stop();}
});
test('正文读取中公开资格变化，读完仍不能计当前缓存成功',async()=>{
 const f=fixture({afterVerify({setCurrent}){setCurrent([]);}});try{await f.worker.tick();assert.equal(f.items[0].state,'failed');assert.equal(f.items[0].error_code,'RESOURCE_CHANGED');assert.equal(f.trace.successWrites,0);}finally{await f.worker.stop();}
});
test('验证期间设置版本变化或租约接管，不提交过期核验结论',async()=>{
 for(const change of [({state})=>{state.version++;},({state})=>{state.worker_owner='other-worker';}]){const f=fixture({afterVerify:change});try{await f.worker.tick();assert.equal(f.items[0].state,'submitted');assert.equal(f.trace.successWrites,0);}finally{await f.worker.stop();}}
});
test('刷新purge的官方成功无需图片GET，预热官方仍处理中也不读取正文',async()=>{
 const purge=fixture({action:'purge'});try{await purge.worker.tick();assert.equal(purge.items[0].state,'succeeded');assert.equal(purge.trace.probes,0);assert.equal(purge.trace.verifies,0);assert.equal(purge.trace.successWrites,0);assert.equal(purge.trace.successClears,1,'刷新终态确认后清成功记录，允许增量重新预热');}finally{await purge.worker.stop();}
 const preload=fixture({providerStatus:'submitted'});try{await preload.worker.tick();assert.equal(preload.items[0].state,'submitted');assert.equal(preload.trace.probes,0);assert.equal(preload.trace.verifies,0);assert.equal(preload.trace.successWrites,0);}finally{await preload.worker.stop();}
});

test('官方明确暂态失败有限退避重试，耗尽次数或未知状态不重发',async()=>{
 for(const attempts of [1,3]){const f=fixture({providerStatus:'failed',providerReasonCode:'ESA_ORIGIN_TRANSIENT',providerRetryable:true});f.items[0].attempts=attempts;
 try{await f.worker.tick();assert.equal(f.items[0].state,attempts===1?'queued':'failed');assert.equal(f.batch.state,'failed');assert.equal(f.trace.verifies,0);assert.equal(f.trace.submissions,0);assert.equal(f.trace.retryDelay,attempts===1?30:undefined);}finally{await f.worker.stop();}}
 const unknown=fixture({providerStatus:'submitted',providerReasonCode:'ESA_TASK_STATE_CONFLICT',providerRetryable:true});try{await unknown.worker.tick();assert.equal(unknown.items[0].state,'unknown');assert.equal(unknown.batch.state,'unknown');assert.equal(unknown.trace.retryDelay,undefined);}finally{await unknown.worker.stop();}
});
test('官方Complete但当前共享TTL0，不读取或宣布正文成功',async()=>{
 const f=fixture({probeResult:{ok:true,expected,edgeCacheTtlSeconds:0}});try{await f.worker.tick();assert.equal(f.items[0].state,'failed');assert.equal(f.items[0].error_code,'ORIGIN_CACHE_DISABLED');assert.equal(f.trace.verifies,0);assert.equal(f.trace.successWrites,0);}finally{await f.worker.stop();}
});
