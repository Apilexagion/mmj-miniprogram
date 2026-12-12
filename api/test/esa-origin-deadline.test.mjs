import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setTimeout as delay,setImmediate as immediate} from 'node:timers/promises';
import {checkESAOrigin} from '../src/esa-origin.js';

// 执行真实核验模块，DNS与HTTPS传输使用可控替身；不访问正式源站。
const resource={url:'https://cdn.example.com/api/v1/media/1/content?ownerType=plan&ownerId=1&size=original&public=1&v=3&wmv=7',kind:'image',planVersion:3,watermarkVersion:7};
const addresses=[{address:'8.8.8.8',family:4}];
const headers={'cache-control':'public, no-cache, max-age=0, s-maxage=0, must-revalidate','content-type':'image/jpeg','content-length':'1234','etag':'"plan-watermarked-sha256-v2-1-'+'a'.repeat(64)+'"','x-mmj-cache-scope':'public-watermarked-plan-original','x-mmj-media-protection':'watermarked','x-mmj-watermark-version':'7'};
const success={ok:true,expected:{etag:headers.etag,contentLength:1234,sha256:'a'.repeat(64)},edgeCacheTtlSeconds:0};
function channel(){
 const req=new EventEmitter();req.destroyCalls=0;req.endCalls=0;
 req.end=()=>{req.endCalls++;};
 req.destroy=()=>{req.destroyCalls++;req.emit('close');return req;};
 return req;
}

test('硬截止覆盖永不完成的DNS，不发送HTTPS请求',{timeout:1000},async()=>{
 let calls=0;
 const result=await checkESAOrigin(resource,{resolver:()=>new Promise(()=>{}),request:()=>{calls++;},timeoutMs:20});
 assert.equal(result.code,'ORIGIN_TIMEOUT');assert.equal(calls,0);
});

test('DNS超过硬截止后迟到，不重新打开请求',{timeout:1000},async()=>{
 let resolveDNS,calls=0;
 const pending=checkESAOrigin(resource,{resolver:()=>new Promise(resolve=>{resolveDNS=resolve;}),request:()=>{calls++;},timeoutMs:20});
 assert.equal((await pending).code,'ORIGIN_TIMEOUT');
 resolveDNS(addresses);await immediate();assert.equal(calls,0);
});

test('无响应头的连接受硬截止约束并销毁socket',{timeout:1000},async()=>{
 const req=channel();
 const result=await checkESAOrigin(resource,{resolver:async()=>addresses,request:()=>req,timeoutMs:20});
 assert.equal(result.code,'ORIGIN_TIMEOUT');assert.equal(req.endCalls,1);assert.equal(req.destroyCalls,1);
});

test('持续socket活动不能重置整体硬截止',{timeout:1000},async()=>{
 const req=channel();let interval;
 try{
  const result=await checkESAOrigin(resource,{resolver:async()=>addresses,request:()=>{interval=setInterval(()=>req.emit('information',{statusCode:103}),2);return req;},timeoutMs:25});
  assert.equal(result.code,'ORIGIN_TIMEOUT');assert.equal(req.destroyCalls,1);
 }finally{clearInterval(interval);}
});

test('socket空闲超时立即失败并销毁连接，后续事件不改变结果',{timeout:1000},async()=>{
 const req=channel();
 const pending=checkESAOrigin(resource,{resolver:async()=>addresses,request:()=>req,timeoutMs:100});
 await immediate();req.emit('timeout');
 assert.equal((await pending).code,'ORIGIN_TIMEOUT');assert.equal(req.destroyCalls,1);
 req.emit('error',Error('fixture-only'));await immediate();assert.equal(req.destroyCalls,1);
});

test('成功HEAD清理连接及计时器，保留匿名固定DNS与水印规则',{timeout:1000},async()=>{
 const req=channel();let responseDestroyed=0;
 const result=await checkESAOrigin(resource,{resolver:async()=>addresses,request:(_u,options,callback)=>{
  assert.equal(options.method,'HEAD');assert.equal(options.agent,false);assert.equal(options.timeout,20);
  assert.equal(options.headers['Accept-Encoding'],'identity');
  assert.equal(options.headers.Authorization,undefined);assert.equal(options.headers.Cookie,undefined);
  options.lookup('cdn.example.com',{all:true},(error,result)=>{assert.equal(error,null);assert.deepEqual(result,addresses);});
  queueMicrotask(()=>callback({statusCode:200,headers,resume(){},destroy(){responseDestroyed++;}}));
  return req;
 },timeoutMs:20});
 assert.deepEqual(result,success);assert.equal(req.endCalls,1);assert.equal(req.destroyCalls,1);assert.equal(responseDestroyed,1);
 await delay(35);assert.equal(req.destroyCalls,1);assert.equal(responseDestroyed,1);
});

test('公开预热源站核验兼容严格零TTL与受控共享TTL，拒绝冲突指令和非公开表示',async()=>{
 const run=async(overrides={},headersDistinct)=>{
  const req=channel();
  return checkESAOrigin(resource,{resolver:async()=>addresses,request:(_u,_options,callback)=>{callback({statusCode:200,headers:{...headers,...overrides},...(headersDistinct?{headersDistinct}:{}),resume(){},destroy(){}});return req;},timeoutMs:100});
 };
 for(const override of [
  {'cache-control':'public, max-age=0, s-maxage=0, must-revalidate'},
  {'cache-control':'public, no-cache, max-age=0, no-cache, s-maxage=0, must-revalidate'},
  {'cache-control':'public, max-age=60, s-maxage=60, must-revalidate'},
  {'cache-control':'public, max-age=0, s-maxage=59, must-revalidate'},
  {'cache-control':'public, max-age=0, s-maxage=31536001, must-revalidate'},
  {'cache-control':'public, max-age=0, s-maxage=060, must-revalidate'},
  {'cache-control':'public, max-age=0, max-age=600, s-maxage=60, must-revalidate'},
  {'cache-control':'public, no-cache, max-age=0, s-maxage=60, must-revalidate'},
  {'cache-control':'public, max-age=0, must-revalidate'},
  {'cache-control':'public, no-cache, max-age=0, s-maxage=0, must-revalidate, stale-if-error=60'},
  {'cache-control':'private, no-store'},
  {vary:'Accept-Language'},
  {pragma:'no-cache'},
  {expires:'Thu, 01 Jan 1970 00:00:00 GMT'},
  {'content-encoding':'gzip'}
 ])assert.deepEqual(await run(override),{ok:false,code:'ORIGIN_CACHE_DISABLED',message:'源站缓存头、公开范围或可信正文校验信息不符合公开缓存契约；未预热该资源'});
 for(const ttl of [60,600,2592000,31536000])assert.deepEqual(await run({'cache-control':'public, max-age=0, s-maxage='+ttl+', must-revalidate'}),{...success,edgeCacheTtlSeconds:ttl});
 const repeated=await run({}, {'cache-control':['public, no-cache, max-age=0, must-revalidate','private, no-store']});
 assert.equal(repeated.code,'ORIGIN_CACHE_DISABLED');
 assert.equal((await run({}, {'cache-control':[headers['cache-control'],'public']})).code,'ORIGIN_CACHE_DISABLED');
 assert.equal((await run({'x-mmj-watermark-version':'6'})).code,'ORIGIN_WATERMARK_UNCONFIRMED');
 assert.equal((await run({'x-mmj-watermark-version':''})).code,'ORIGIN_WATERMARK_UNCONFIRMED');
 assert.equal((await run({etag:'W/'+headers.etag})).code,'ORIGIN_CACHE_DISABLED');
 for(const override of [
  {'x-mmj-cache-scope':undefined},{'x-mmj-cache-scope':'public'},
  {'content-length':undefined},{'content-length':'0'},{'content-length':'01234'},{'content-length':'1.5'},{'content-length':'9007199254740992'},
  {etag:'"arbitrary-strong-etag"'},{etag:headers.etag.replace('v2-1-','v2-2-')},{etag:headers.etag.replace('a'.repeat(64),'a'.repeat(63))}
 ])assert.equal((await run(override)).code,'ORIGIN_CACHE_DISABLED');
 assert.equal((await run({}, {'content-length':['1234','1234']})).code,'ORIGIN_CACHE_DISABLED');
 assert.equal((await run({}, {'x-mmj-cache-scope':['public-watermarked-plan-original','public-watermarked-plan-original']})).code,'ORIGIN_CACHE_DISABLED');
});

test('只接受实际签发的计划版和水印版URL；旧无wmv地址不会进入预热',async()=>{
 const run=async(url,watermarkVersion)=>{
  const req=channel();
  return checkESAOrigin({...resource,url},{resolver:async()=>addresses,request:(_u,_options,callback)=>{
   callback({statusCode:200,headers:{...headers,'x-mmj-watermark-version':watermarkVersion},resume(){},destroy(){}});return req;
  },timeoutMs:100});
 };
 const compatible='https://cdn.example.com/api/v1/media/1/content?ownerType=plan&ownerId=1&size=original&public=1&v=3';
 assert.deepEqual(await run(compatible+'&wmv=7','7'),success);
 assert.equal((await run(compatible,'7')).code,'ORIGIN_WATERMARK_UNCONFIRMED');
 assert.equal((await run(compatible+'&wmv=6','7')).code,'ORIGIN_WATERMARK_UNCONFIRMED');
 assert.equal((await run(compatible+'&wmv=7&v=2','7')).code,'ORIGIN_WATERMARK_UNCONFIRMED');
 assert.equal((await run(compatible.replace('&public=1',''),'7')).code,'ORIGIN_WATERMARK_UNCONFIRMED');
 assert.equal((await run(compatible+'&wmv=7','invalid')).code,'ORIGIN_WATERMARK_UNCONFIRMED');
});

test('同步返回HEAD响应与请求抛错也清理完成，不遗留硬截止事件',{timeout:1000},async()=>{
 const req=channel();
 const result=await checkESAOrigin(resource,{resolver:async()=>addresses,request:(_u,_options,callback)=>{
  callback({statusCode:200,headers,resume(){},destroy(){}});return req;
 },timeoutMs:20});
 assert.deepEqual(result,success);assert.equal(req.endCalls,0);assert.equal(req.destroyCalls,1);
 assert.equal((await checkESAOrigin(resource,{resolver:async()=>addresses,request:()=>{throw Error('fixture-only');},timeoutMs:20})).code,'ORIGIN_UNAVAILABLE');
});

test('DNS记录非法或解析失败维持失败闭锁，不发请求',{timeout:1000},async()=>{
 let calls=0;
 for(const resolver of [async()=>[{address:'8.8.8.8',family:6}],async()=>[{address:'127.0.0.1',family:4}],async()=>{throw Error('fixture-only');}]){
  assert.equal((await checkESAOrigin(resource,{resolver,request:()=>{calls++;},timeoutMs:20})).code,'ORIGIN_DNS_UNSAFE');
 }
 assert.equal(calls,0);
});
