import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {createESAPublicCache} from '../src/esa-public-cache.js';
import {esaDefaults} from '../src/esa-config.js';

// 事务/保存点为可回滚内存替身，执行真实持久门模块；不访问生产或ESA。
// settings行的真实共享/排他锁由独立MySQL组合验收覆盖。
const domain='static.example.com',siteId='10001',states=['queued','submitting','submitted','succeeded','failed','unknown','skipped'];
const clone=value=>structuredClone(value);
const sha=value=>createHash('sha256').update(value).digest('hex');
const publicURL=(media='1',plan='10')=>'https://'+domain+'/api/v1/media/'+media+'/content?ownerType=plan&ownerId='+plan+'&size=original&public=1&v=3&wmv=7';
const resource=(media='1',plan='10')=>({url:publicURL(media,plan),site_id:siteId,domain,media_id:media,plan_id:plan,publicIssued:true,active:1});
function fixture({resources=[resource()],enabled=true,guardEnabled=true}={}){
 let live={business:'before',settings:{version:4,credentials:'fixture-sealed-only',config:{...esaDefaults,publicMutationGuardEnabled:guardEnabled,siteId,domain,publicCacheEnabled:true,publicCacheMediaIds:[],edgeCacheTtlSeconds:2592000}},resources:clone(resources),jobs:[],preloads:[],logs:[]};
 const trace={sql:[],locks:[],revokes:0,creates:0,commits:0,rollbacks:0};
 const database={async transaction(work){const before=clone(live),tx={settingsLocked:false,savepoint:null,async query(sql,values=[]){
  trace.sql.push({sql,values:clone(values)});
  if(sql==='SAVEPOINT mmj_public_business'){assert(tx.settingsLocked);assert.equal(tx.savepoint,null);tx.savepoint=clone(live);return [];}
  if(sql==='ROLLBACK TO SAVEPOINT mmj_public_business'){assert(tx.savepoint);live=clone(tx.savepoint);return [];}
  if(sql==='RELEASE SAVEPOINT mmj_public_business'){assert(tx.savepoint);tx.savepoint=null;return [];}
  if(sql==='UPDATE fixture_business SET value=?'){live.business=values[0];return {affectedRows:1};}
  if(sql==='SELECT id FROM esa_cache_jobs WHERE operation_id=?'){const job=live.jobs.find(j=>j.operationId===values[0]);return job?[{id:job.id}]:[];}
  if(sql.startsWith('SELECT url,site_id,domain FROM esa_cache_resources')){assert(sql.endsWith('LIMIT 1001'));return live.resources.filter(r=>r.publicIssued&&(!sql.includes(' AND plan_id=')||r.plan_id===values[0])&&(!sql.includes(' AND media_id=')||r.media_id===values[0])).slice(0,1001).map(r=>({url:r.url,site_id:r.site_id,domain:r.domain}));}
  if(sql.startsWith('SELECT i.id FROM esa_cache_items i JOIN esa_cache_jobs'))return live.preloads.filter(i=>['submitting','submitted','unknown'].includes(i.state)&&(!values.length||values[0].includes(i.url))).slice(0,1).map(()=>({id:'fixture-inflight'}));
  if(sql.startsWith('SELECT url FROM esa_cache_items WHERE job_id='))return live.jobs.find(j=>j.id===values[0])?.items.map(i=>({url:i.url}))??[];
  if(sql.startsWith('UPDATE esa_cache_settings SET config=JSON_SET')){live.settings.config.publicMutationGate=JSON.parse(values[0]);return {affectedRows:1};}
  if(sql.startsWith('UPDATE esa_cache_settings SET config=JSON_REMOVE')){delete live.settings.config.publicMutationGate;return {affectedRows:1};}
  if(sql.startsWith('UPDATE esa_cache_resources SET metadata=JSON_SET')){assert(sql.includes("CAST('false' AS JSON)"));for(const r of live.resources)if(values[0].includes(r.url))r.publicIssued=false;return {affectedRows:1};}
  if(sql.startsWith('INSERT INTO esa_cache_resources')){assert(sql.includes("CAST('true' AS JSON)"));const [id,site,host,url,plan,media,,,,]=values;let existing=live.resources.find(r=>r.url===url);if(existing){existing.publicIssued=true;existing.active=1;}else live.resources.push({id,site_id:site,domain:host,url,plan_id:String(plan),media_id:String(media),publicIssued:true,active:1});return {affectedRows:1};}
  throw Error('未声明SQL：'+sql);
 }};try{const result=await work(tx);trace.commits++;return result;}catch(error){live=before;trace.rollbacks++;throw error;}}};
 const snapshot=()=>clone(live.settings);
 const store={async settings(tx,lock){assert(tx);trace.locks.push(lock);if(lock===true)tx.settingsLocked=true;assert(lock===true||lock==='share');return snapshot();},async createJob(tx,args){assert(tx.settingsLocked);assert.equal(live.business,'before','建失效队列前业务必须回滚');assert.equal(args.action,'purge');assert.equal(args.source,'automatic');assert.equal(args.scope,'resources');assert(args.resources.length);for(const r of args.resources){assert.equal(r.id,sha(r.url));assert.equal(r.fingerprint,sha(r.url));}trace.creates++;const job={id:randomUUID(),operationId:args.operationId,action:args.action,siteId:args.settings.config.siteId,domain:args.settings.config.domain,items:args.resources.map(r=>({...r,state:'queued'}))};live.jobs.push(job);return store.info(job.id);},async info(id){const job=live.jobs.find(j=>j.id===id);if(!job)throw Error('missing');const counts=Object.fromEntries(states.map(s=>[s,0]));for(const item of job.items)counts[item.state]++;counts.total=job.items.length;return {...clone(job),counts};},async log(_tx,jobId,code,message){live.logs.push({jobId,code,message});}};
 const auth={media:{revokePublic(){trace.revokes++;}}};
 const make=()=>createESAPublicCache({config:{esaEnabled:enabled},store,auth,now:()=>Date.UTC(2026,11,3,8)});let cache=make();
 async function change(scope={planId:'10'},value='after'){return database.transaction(async tx=>{const gate=await cache.begin(tx,scope);await tx.query('UPDATE fixture_business SET value=?',[value]);return cache.finish(tx,gate);});}
 return {database,store,trace,get cache(){return cache;},get state(){return live;},change,restart(){cache=make();},complete(state='succeeded',jobId=live.jobs[0].id){for(const item of live.jobs.find(job=>job.id===jobId).items)item.state=state;}};
}
const rejectsCode=(promise,code,status=409)=>assert.rejects(promise,error=>error.code===code&&error.status===status);

test('首次变更只提交持久门和purge；业务work及业务审计随保存点回滚',async()=>{
 const f=fixture(),pending=await f.change();assert.equal(pending.pending,true);assert.equal(f.state.business,'before');assert.equal(f.state.settings.version,4);assert.equal(f.state.resources[0].publicIssued,true);assert.equal(f.trace.creates,1);assert.equal(f.trace.revokes,1);assert.deepEqual(f.state.settings.config.publicMutationGate.urls,[publicURL()]);assert.equal(f.state.settings.config.publicMutationGate.jobId,pending.jobId);assert(f.trace.sql.some(q=>q.sql==='ROLLBACK TO SAVEPOINT mmj_public_business'));assert.equal(f.trace.commits,1);
});

test('无发行URL的变更直接提交，不建云任务、不创建门、不撤流',async()=>{
 const f=fixture({resources:[]});assert.equal(await f.change(),null);assert.equal(f.state.business,'after');assert.equal(f.trace.creates,0);assert.equal(f.trace.revokes,0);assert.equal(f.state.settings.config.publicMutationGate,undefined);
});

test('业务验证失败整笔回滚，不生成失效任务或持久门',async()=>{
 const f=fixture();await assert.rejects(f.database.transaction(async tx=>{await f.cache.begin(tx,{planId:'10'});await tx.query('UPDATE fixture_business SET value=?',['invalid']);throw Error('业务字段无效');}),/业务字段无效/);assert.equal(f.state.business,'before');assert.equal(f.state.jobs.length,0);assert.equal(f.trace.creates,0);assert.equal(f.state.settings.config.publicMutationGate,undefined);
});

test('进程重启后未完成任务仍阻挡同scope重试，且绝不重复排队',async()=>{
 const f=fixture();await f.change();f.restart();await rejectsCode(f.change(),'ESA_PUBLIC_CHANGE_PENDING');assert.equal(f.state.business,'before');assert.equal(f.trace.creates,1);assert.equal(f.state.jobs.length,1);
});

test('queued/submitting/submitted及失败、unknown、skipped均不能当作刷新成功',async()=>{
 for(const state of states.filter(s=>s!=='succeeded')){const f=fixture();await f.change();f.complete(state);await rejectsCode(f.change(),['failed','unknown','skipped'].includes(state)?'ESA_PUBLIC_INVALIDATION_UNCONFIRMED':'ESA_PUBLIC_CHANGE_PENDING');assert.equal(f.state.business,'before',state);assert.equal(f.trace.creates,1);assert(f.state.settings.config.publicMutationGate);}
});

test('官方全成功且精确覆盖发行URL后同scope重试才提交业务并清门',async()=>{
 const f=fixture({resources:[resource(),resource('2')]});await f.change();f.complete();f.restart();assert.equal(await f.change(),null);assert.equal(f.state.business,'after');assert.equal(f.state.settings.config.publicMutationGate,undefined);assert(f.state.resources.every(r=>r.publicIssued===false));assert.equal(f.trace.creates,1);assert.equal(f.trace.revokes,1);assert.equal(f.state.settings.version,4);
});

test('成功计数不足、重复URL或任务实际URL与门不符均保持原业务',async()=>{
 for(const mutate of [f=>f.state.jobs[0].items.pop(),f=>{f.state.jobs[0].items[1].url=f.state.jobs[0].items[0].url;},f=>{f.state.jobs[0].items[1].url=publicURL('99');}]){const f=fixture({resources:[resource(),resource('2')]});await f.change();f.complete();mutate(f);await assert.rejects(f.change(),error=>error.status===409);assert.equal(f.state.business,'before');assert(f.state.settings.config.publicMutationGate);assert.equal(f.trace.creates,1);}
});

test('跨站点、跨域或错误action的旧任务不被认可',async()=>{
 for(const mutate of [j=>{j.siteId='20002';},j=>{j.domain='other.example.com';},j=>{j.action='preload';}]){const f=fixture();await f.change();f.complete();mutate(f.state.jobs[0]);await rejectsCode(f.change(),'ESA_PUBLIC_GATE_UNVERIFIED');assert.equal(f.state.business,'before');}
});

test('已有门期间拒绝其他scope，即使旧任务已经完成',async()=>{
 const f=fixture();await f.change();f.complete();for(const scope of [{planId:'11'},{mediaId:'1'},{all:true}])await rejectsCode(f.change(scope),'ESA_PUBLIC_CHANGE_CONFLICT');assert.equal(f.state.business,'before');assert.equal(f.trace.creates,1);
});

test('保护关闭时不建门、不回滚业务，跨scope保存直接提交',async()=>{
 const f=fixture({guardEnabled:false});assert.equal(await f.change(),null);assert.equal(f.state.business,'after');assert.equal(f.trace.creates,0);assert.equal(f.trace.revokes,0);assert.equal(f.state.settings.config.publicMutationGate,undefined);assert.equal(f.trace.sql.filter(q=>q.sql.startsWith('SAVEPOINT ')).length,0);
 const g=fixture({guardEnabled:false});await g.change();for(const scope of [{planId:'11'},{mediaId:'1'},{all:true}])assert.equal(await g.change(scope),null);assert.equal(g.state.business,'after');assert.equal(g.trace.creates,0);
});

test('保护关闭时policy不再因残留门阻断回源填充',async()=>{
 const f=fixture();await f.change();assert(f.state.settings.config.publicMutationGate);
 f.state.settings.config.publicMutationGuardEnabled=false;
 for(const scope of [{planId:'10'},{mediaId:'1'},{all:true},{}]){const p=await f.database.transaction(tx=>f.cache.policy(tx,scope));assert.equal(p.enabled,true);assert.equal(p.ttlSeconds,2592000);}
});

test('scope细化只设一次保存点；隐式finish读取同一事务门',async()=>{
 const f=fixture();const pending=await f.database.transaction(async tx=>{const first=await f.cache.begin(tx,{});await tx.query('UPDATE fixture_business SET value=?',['after']);assert.equal(await f.cache.begin(tx,{planId:'10'}),first);assert.equal(await f.cache.begin(tx,{planId:'10'}),first);return f.cache.finish(tx);});assert(pending.pending);assert.equal(f.state.business,'before');assert.equal(f.trace.sql.filter(q=>q.sql.startsWith('SAVEPOINT ')).length,1);
});

test('同事务scope冲突与其他事务的门均不能继续提交',async()=>{
 const f=fixture();await rejectsCode(f.database.transaction(async tx=>{await f.cache.begin(tx,{planId:'10'});await f.cache.begin(tx,{mediaId:'1'});}), 'ESA_PUBLIC_SCOPE_CONFLICT');await rejectsCode(f.database.transaction(async tx=>{const gate=await f.cache.begin(tx,{planId:'10'});return f.cache.finish({},gate);}), 'ESA_PUBLIC_GATE_INVALID');assert.equal(f.state.jobs.length,0);
});

test('同事务finish幂等，不重复purge或撤流',async()=>{
 const f=fixture();await f.database.transaction(async tx=>{const gate=await f.cache.begin(tx,{planId:'10'});await tx.query('UPDATE fixture_business SET value=?',['after']);const first=await f.cache.finish(tx,gate);assert.equal(await f.cache.finish(tx,gate),first);});assert.equal(f.trace.creates,1);assert.equal(f.trace.revokes,1);
});

test('policy阻止受影响plan/media/all新fill，未受影响scope正常',async()=>{
 for(const scope of [{planId:'10'},{mediaId:'1'},{all:true}]){const f=fixture();await f.change(scope);await rejectsCode(f.database.transaction(tx=>f.cache.policy(tx,{mediaId:'1',planId:'10'})),'ESA_PUBLIC_FILL_BLOCKED',503);await rejectsCode(f.database.transaction(tx=>f.cache.policy(tx,{})),'ESA_PUBLIC_FILL_BLOCKED',503);if(!scope.all){const p=await f.database.transaction(tx=>f.cache.policy(tx,{mediaId:'2',planId:'11'}));assert.equal(p.enabled,true);assert.equal(p.ttlSeconds,2592000);}}
});

test('取消门保留原业务、公开发行标记与已排队purge，重复取消无副作用',async()=>{
 const f=fixture();const pending=await f.change();const result=await f.database.transaction(tx=>f.cache.cancel(tx));assert.deepEqual(result,{cancelled:true,jobId:pending.jobId});assert.equal(f.state.business,'before');assert.equal(f.state.resources[0].publicIssued,true);assert.equal(f.state.jobs.length,1);assert.equal(f.state.jobs[0].items[0].state,'queued');assert.equal(f.state.settings.config.publicMutationGate,undefined);assert.deepEqual(await f.database.transaction(tx=>f.cache.cancel(tx)),{cancelled:false,jobId:null});
});

test('在途或未知preload阻止初次失效与取消；queued不被误判为云在途',async()=>{
 for(const state of ['submitting','submitted','unknown']){const f=fixture();f.state.preloads.push({state,url:publicURL()});await rejectsCode(f.change(),'ESA_PRELOAD_IN_FLIGHT');assert.equal(f.state.jobs.length,0);assert.equal(f.state.business,'before');const cancel=fixture();await cancel.change();cancel.state.preloads.push({state,url:publicURL('99')});await rejectsCode(cancel.database.transaction(tx=>cancel.cache.cancel(tx)),'ESA_PRELOAD_IN_FLIGHT');assert(cancel.state.settings.config.publicMutationGate);}const queued=fixture();queued.state.preloads.push({state:'queued',url:publicURL()});assert((await queued.change()).pending);
});

test('非法、跨域、超量门与失效发行集合失败闭锁，不回退无门模式',async()=>{
 for(const mutate of [g=>{g.id='invalid';},g=>{g.urls=[publicURL().replace(domain,'other.example.com')];},g=>{g.urls.push(g.urls[0]);},g=>{g.createdAt='invalid';},g=>{g.urls=Array.from({length:1001},(_,i)=>publicURL(String(i+1)));}]){const f=fixture();await f.change();mutate(f.state.settings.config.publicMutationGate);await rejectsCode(f.change(),'ESA_PUBLIC_GATE_INVALID');assert.equal(f.state.business,'before');assert.equal(f.trace.creates,1);}for(const resources of [[{...resource(),domain:'other.example.com'}],[{...resource(),site_id:'2'}],[{...resource(),url:publicURL()+'&unexpected=1'}],Array.from({length:1001},(_,i)=>resource(String(i+1)))]){const f=fixture({resources});await rejectsCode(f.change(),'ESA_INVALIDATION_REQUIRED');assert.equal(f.state.jobs.length,0);}
});

test('register保留精确公开URL并用JSON布尔标记发行，随后才能受门保护',async()=>{
 const f=fixture({resources:[]});await f.database.transaction(tx=>f.cache.register(tx,{mediaId:'1',planId:'10',planVersion:3,watermarkVersion:7}));assert.equal(f.state.resources[0].url,publicURL());assert.equal(f.state.resources[0].publicIssued,true);assert((await f.change()).pending);await rejectsCode(f.database.transaction(tx=>f.cache.register(tx,{mediaId:'1',planId:'10',planVersion:3,watermarkVersion:7})),'ESA_PUBLIC_FILL_BLOCKED',503);
});

test('停用发行开关仍失效历史公开URL，完全关闭模块则不创建新门',async()=>{
 const f=fixture();f.state.settings.config.publicCacheEnabled=false;assert((await f.change()).pending);const disabled=fixture({enabled:false});assert.equal(await disabled.change(),null);assert.equal(disabled.state.business,'after');assert.equal(disabled.state.jobs.length,0);
});

test('门purge失败后重排整组URL并迁移jobId，全成功后同scope重新保存才改变业务',async()=>{
 const f=fixture({resources:[resource(),resource('2')]}),first=await f.change(),before=clone(f.state.settings.config.publicMutationGate);f.complete('failed');const op=randomUUID();
 const retry=await f.database.transaction(tx=>f.cache.retry(tx,{previousJobId:first.jobId,operationId:op,actorId:'9'}));
 assert.notEqual(retry.id,first.jobId);assert.equal(retry.counts.queued,2);assert.equal(f.state.business,'before');assert(f.state.resources.every(r=>r.publicIssued));
 const next=f.state.settings.config.publicMutationGate;assert.equal(next.jobId,retry.id);assert.equal(next.id,before.id);assert.deepEqual(next.scope,before.scope);assert.deepEqual(next.urls,before.urls);assert.equal(next.createdAt,before.createdAt);assert.equal(next.retryOfJobId,first.jobId);assert.equal(next.retryOperationId,op);assert.equal(f.state.settings.version,4);
 await rejectsCode(f.change(),'ESA_PUBLIC_CHANGE_PENDING');f.complete('succeeded',retry.id);f.restart();assert.equal(await f.change(),null);assert.equal(f.state.business,'after');assert.equal(f.state.settings.config.publicMutationGate,undefined);assert(f.state.resources.every(r=>!r.publicIssued));assert.equal(f.trace.creates,2);
});

test('门purge部分明确失败也重刷全部URL，既有成功项不能遗漏',async()=>{
 const f=fixture({resources:[resource(),resource('2')]}),first=await f.change();f.state.jobs[0].items[0].state='succeeded';f.state.jobs[0].items[1].state='failed';
 const retry=await f.database.transaction(tx=>f.cache.retry(tx,{previousJobId:first.jobId,operationId:randomUUID(),actorId:'9'}));assert.equal(retry.counts.total,2);assert.equal(retry.counts.queued,2);assert.deepEqual(retry.items.map(i=>i.url),[publicURL(),publicURL('2')]);assert.equal(f.state.jobs[0].items[0].state,'succeeded');assert.equal(f.state.jobs[0].items[1].state,'failed');assert.equal(f.state.business,'before');
});

test('门purge未知或在途均禁止重发，没有明确失败项也不生成新任务',async()=>{
 for(const state of ['queued','submitting','submitted','unknown','succeeded','skipped']){
  const f=fixture({resources:[resource(),resource('2')]}),first=await f.change();f.complete(state);if(['queued','submitting','submitted','unknown'].includes(state))f.state.jobs[0].items[0].state='failed';
  await rejectsCode(f.database.transaction(tx=>f.cache.retry(tx,{previousJobId:first.jobId,operationId:randomUUID(),actorId:'9'})),'ESA_PUBLIC_RETRY_UNCONFIRMED');assert.equal(f.state.jobs.length,1);assert.equal(f.state.settings.config.publicMutationGate.jobId,first.jobId);assert.equal(f.state.business,'before');
 }
});

test('门重试同operationId幂等且不将其他成功任务复用为失效证明',async()=>{
 const f=fixture(),first=await f.change();f.complete('failed');const op=randomUUID(),args={previousJobId:first.jobId,operationId:op,actorId:'9'};
 const one=await f.database.transaction(tx=>f.cache.retry(tx,args));f.restart();for(const state of ['queued','submitted','unknown','succeeded','failed']){f.complete(state,one.id);const same=await f.database.transaction(tx=>f.cache.retry(tx,args));assert.equal(same.id,one.id);assert.equal(f.trace.creates,2);assert.equal(f.state.jobs.length,2);}
 const collision=fixture(),initial=await collision.change();collision.complete('failed');const reused=randomUUID(),foreign={...clone(collision.state.jobs[0]),id:randomUUID(),operationId:reused};foreign.items.forEach(i=>{i.state='succeeded';});collision.state.jobs.push(foreign);
 await rejectsCode(collision.database.transaction(tx=>collision.cache.retry(tx,{previousJobId:initial.jobId,operationId:reused,actorId:'9'})),'OPERATION_CONFLICT');assert.equal(collision.state.settings.config.publicMutationGate.jobId,initial.jobId);assert.equal(collision.trace.creates,1);
});

test('门重试对站点action与精确URL集合再次核验，损坏任务保持失败关闭',async()=>{
 for(const mutate of [j=>{j.siteId='20002';},j=>{j.domain='other.example.com';},j=>{j.action='preload';},j=>{j.items.pop();},j=>{j.items[1].url=j.items[0].url;},j=>{j.items[1].url=publicURL('99');}]){
  const f=fixture({resources:[resource(),resource('2')]}),first=await f.change();f.complete('failed');mutate(f.state.jobs[0]);await rejectsCode(f.database.transaction(tx=>f.cache.retry(tx,{previousJobId:first.jobId,operationId:randomUUID(),actorId:'9'})),'ESA_PUBLIC_GATE_UNVERIFIED');assert.equal(f.state.jobs.length,1);assert.equal(f.state.business,'before');
 }
});

test('门迁移后过期jobId不能取消，新jobId取消仍不改变业务或已排队刷新',async()=>{
 const f=fixture(),first=await f.change();f.complete('failed');const retry=await f.database.transaction(tx=>f.cache.retry(tx,{previousJobId:first.jobId,operationId:randomUUID(),actorId:'9'}));
 await rejectsCode(f.database.transaction(tx=>f.cache.cancel(tx,{jobId:first.jobId})),'ESA_PUBLIC_CHANGE_CONFLICT');assert.equal(f.state.settings.config.publicMutationGate.jobId,retry.id);
 const cancelled=await f.database.transaction(tx=>f.cache.cancel(tx,{jobId:retry.id}));assert.deepEqual(cancelled,{cancelled:true,jobId:retry.id});assert.equal(f.state.jobs.length,2);assert.equal(f.state.jobs[1].items[0].state,'queued');assert.equal(f.state.business,'before');assert.equal(f.state.resources[0].publicIssued,true);
});

test('门重试提交失败整笔回滚，普通非门任务返回null继续原重试流程',async()=>{
 const f=fixture(),first=await f.change();f.complete('failed');const before=clone(f.state.settings.config.publicMutationGate),original=f.store.log;f.store.log=async()=>{throw Error('夹具模拟审计写入失败');};
 await assert.rejects(f.database.transaction(tx=>f.cache.retry(tx,{previousJobId:first.jobId,operationId:randomUUID(),actorId:'9'})),/夹具模拟审计写入失败/);assert.deepEqual(f.state.settings.config.publicMutationGate,before);assert.equal(f.state.jobs.length,1);assert.equal(f.state.business,'before');f.store.log=original;
 assert.equal(await f.database.transaction(tx=>f.cache.retry(tx,{previousJobId:randomUUID(),operationId:randomUUID(),actorId:'9'})),null);const fresh=fixture({resources:[]});assert.equal(await fresh.database.transaction(tx=>fresh.cache.retry(tx,{previousJobId:randomUUID(),operationId:randomUUID(),actorId:'9'})),null);
});
