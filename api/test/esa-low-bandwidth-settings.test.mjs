import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeESASettings,esaDefaults,esaResourcePolicy} from '../src/esa-config.js';
import {checkESAPreflight} from '../src/esa-origin.js';
import {createESAStore} from '../src/esa-store.js';

test('低带宽默认值保守，接口限制并发、间隔和总尝试数，内部暂停名单不可覆盖',()=>{
 const defaults=normalizeESASettings({}).config;assert.equal(defaults.preloadConcurrency,1);assert.equal(defaults.preloadIntervalSeconds,10);assert.equal(defaults.maxAttempts,3);assert.equal(defaults.preloadPaused,false);
 for(const body of [{preloadConcurrency:0},{preloadConcurrency:3},{preloadConcurrency:'1'},{preloadIntervalSeconds:-1},{preloadIntervalSeconds:3601},{preloadPaused:1},{pausedPreloadJobs:[]}])assert.throws(()=>normalizeESASettings(body));
 const current={...esaDefaults,pausedPreloadJobs:['existing']};assert.deepEqual(normalizeESASettings({preloadConcurrency:2,preloadIntervalSeconds:30,preloadPaused:true},current).config.pausedPreloadJobs,['existing']);
});

test('业务公开资格与实际共享开关/试点范围一致，空名单只开放已有业务合格表示',()=>{
 const r={mediaId:'291',eligible:true,reason:null};
 assert.equal(esaResourcePolicy(r,esaDefaults).eligible,true);
 assert.equal(esaResourcePolicy(r,{...esaDefaults,publicCacheEnabled:false}).reason,'PUBLIC_CACHE_DISABLED');
 assert.equal(esaResourcePolicy(r,{...esaDefaults,publicCacheMediaIds:['243']}).reason,'PUBLIC_CACHE_OUTSIDE_SCOPE');
 assert.equal(esaResourcePolicy(r,{...esaDefaults,publicCacheEnabled:true}).eligible,true);
 assert.equal(esaResourcePolicy({...r,eligible:false,reason:'PRIVATE'},{...esaDefaults,publicCacheEnabled:true}).reason,'PRIVATE');
});

test('预热前分别核对本机表示和公开入口，TTL0、Caddy冲突及正文预期变化均禁止提交',async()=>{
 const expected={etag:'"fixture"',contentLength:123,sha256:'a'.repeat(64)},valid={ok:true,expected,edgeCacheTtlSeconds:2592000};
 for(const ingress of [{ok:false,code:'ORIGIN_CACHE_DISABLED'},{...valid,edgeCacheTtlSeconds:0},{...valid,expected:{...expected,contentLength:124}}]){let n=0;const r=await checkESAPreflight({},{sourceOrigin:'http://127.0.0.1:8080',probe:async(_r,options)=>{n++;if(n===1){assert(options.sourceOrigin);return valid;}assert.equal(options.allowESASecurityCookies,true);return ingress;}});assert.equal(n,2);assert.equal(r.ok,false);}
 let n=0;assert.equal((await checkESAPreflight({},{probe:async()=>{n++;return {...valid,edgeCacheTtlSeconds:0};}})).code,'ORIGIN_SHARED_CACHE_DISABLED');assert.equal(n,1);
 assert.equal((await checkESAPreflight({},{probe:async()=>valid})).ok,true);
});

test('单任务暂停持久化且幂等，刷新不可暂停，DTO区分暂停和仍在途',async()=>{
 let state={version:5,config:{...esaDefaults}},action='preload',writes=0,logs=0;const counts=[{state:'queued',n:2}];
 const db={async query(sql,v){
  if(sql.startsWith('SELECT * FROM esa_cache_settings'))return [state];
  if(sql.startsWith('SELECT id,action'))return [{id:'job',action}];
  if(sql.startsWith('SELECT * FROM esa_cache_jobs'))return [{id:'job',action,created_at:new Date()}];
  if(sql.startsWith('SELECT state,COUNT'))return counts;
  if(sql.startsWith('UPDATE esa_cache_settings SET version=version+1')){state={...state,version:state.version+1,config:JSON.parse(v[0])};writes++;return {affectedRows:1};}
  if(sql.startsWith('INSERT INTO esa_cache_logs')){logs++;return {affectedRows:1};}
  throw Error('未预期SQL：'+sql);
 }};const store=createESAStore(db);
 assert.equal((await store.pauseJob(db,'job',true)).status,'paused');assert.deepEqual(state.config.pausedPreloadJobs,['job']);await store.pauseJob(db,'job',true);assert.equal(writes,1);assert.equal(logs,1);
 counts.push({state:'submitted',n:1});const current=await store.info('job');assert.equal(current.paused,true);assert.equal(current.status,'running');
 await store.pauseJob(db,'job',false);assert.deepEqual(state.config.pausedPreloadJobs,[]);action='purge';await assert.rejects(store.pauseJob(db,'job',true),e=>e.code==='PURGE_CANNOT_PAUSE');assert.equal(writes,2);
});
