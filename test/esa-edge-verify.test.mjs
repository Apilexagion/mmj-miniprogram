import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createHash} from 'node:crypto';
import {verifyESAEdge} from '../src/esa-edge-verify.js';

const body=Buffer.alloc(2*1024*1024,42),sha256=createHash('sha256').update(body).digest('hex'),etag='"plan-watermarked-sha256-v2-1-'+sha256+'"';
const resource={url:'https://cdn.example.com/api/v1/media/1/content?ownerType=plan&ownerId=1&size=original&public=1&v=3&wmv=7',kind:'image'};
const expected={etag,sha256,contentLength:body.length};
const headers={'cache-control':'public, max-age=0, s-maxage=2592000, must-revalidate','content-length':String(body.length),etag,'x-site-cache-status':'HIT',age:'15','x-swift-cachetime':'2592000','x-swift-savetime':'Thu, 03 Dec 2026 06:59:43 GMT',via:'fixture-edge,fixture-regional','set-cookie':['acw_tc=PRIVATE_TEST_VALUE; HttpOnly','cdn_sec_tc=PRIVATE_TEST_VALUE; Secure']};
function fixture(responses=[{}]){
 let time=0;const calls=[],channels=[];
 return {calls,channels,options:{expected,now:()=>time,resolver:async()=>[{address:'8.8.8.8',family:4}],request:(url,options,callback)=>{
  const config=responses[calls.length]??{},req=new EventEmitter();calls.push({url:url.href,options});channels.push(req);req.destroyCalls=0;req.destroy=()=>{req.destroyCalls++;req.emit('close');};
  req.end=()=>queueMicrotask(()=>{
   if(config.hang)return;time+=config.ttfb??20;const res=new EventEmitter();res.statusCode=config.status??200;res.headers={...headers,...config.headers};if(config.distinct)res.headersDistinct=config.distinct;res.complete=false;res.destroy=()=>{};callback(res);
   if(req.destroyCalls)return;time+=config.bodyMs??200;res.emit('data',config.body??body);res.complete=config.complete??true;res.emit(config.event??'end');
  });return req;
 }}};
}

test('完整GET核对可信长度/强ETag/SHA及热对象速度，不携带任何Cookie和刷新头',async()=>{
 const f=fixture(),result=await verifyESAEdge(resource,f.options);assert.equal(result.ok,true);assert.equal(f.calls.length,1);assert.equal(f.calls[0].url,resource.url);
 const options=f.calls[0].options;assert.equal(options.method,'GET');assert.equal(options.agent,false);assert.equal(options.headers['Accept-Encoding'],'identity');
 for(const name of ['Cookie','Authorization','Range','Cache-Control','Pragma'])assert.equal(options.headers[name],undefined);
 assert.equal(result.attempts[0].bytes,body.length);assert.equal(result.attempts[0].sha256,sha256);assert.equal(result.attempts[0].cacheStatus,'HIT');assert.equal(result.attempts[0].bodyMs,200);assert.equal(result.attempts[0].ttfbMs,20);assert.equal(result.attempts[0].totalMs,220);
 assert(!JSON.stringify(result).includes('PRIVATE_TEST_VALUE'),'ESA安全Set-Cookie不影响正文资格，也不进入结果或日志');assert.equal(f.channels[0].destroyCalls,1);
});
test('慢HIT正文完整后最多重读一次，第二次快速完整才能成功',async()=>{
 const f=fixture([{bodyMs:5000},{bodyMs:100}]),result=await verifyESAEdge(resource,f.options);assert.equal(result.ok,true);assert.equal(f.calls.length,2);assert.equal(result.attempts.length,2);assert(result.attempts[0].bytesPerSecond<1024*1024);assert(result.attempts[1].bytesPerSecond>=1024*1024);
});
test('首遍MISS只完成填充，下一遍完整快速HIT才计成功',async()=>{
 const f=fixture([{headers:{'x-site-cache-status':'MISS'}},{}]),result=await verifyESAEdge(resource,f.options);assert.equal(result.ok,true);assert.deepEqual(result.attempts.map(row=>row.cacheStatus),['MISS','HIT']);
});
test('两次仍慢或两次仍MISS均失败，不进入第三次读取',async()=>{
 for(const config of [{bodyMs:5000},{headers:{'x-site-cache-status':'MISS'}}]){const f=fixture([config,config,{}]),result=await verifyESAEdge(resource,f.options);assert.equal(result.ok,false);assert.equal(f.calls.length,2);assert.equal(result.attempts.length,2);}
});
test('错SHA、截断、未完整结束及多余正文立即失败，不用重读掩盖完整性问题',async()=>{
 for(const [config,code]of [[{body:Buffer.alloc(body.length,43)},'EDGE_BODY_HASH_MISMATCH'],[{body:body.subarray(0,100)},'EDGE_BODY_INCOMPLETE'],[{complete:false},'EDGE_BODY_INCOMPLETE'],[{body:Buffer.concat([body,Buffer.from('x')])},'EDGE_BODY_TOO_LARGE']]){const f=fixture([config,{}]),result=await verifyESAEdge(resource,f.options);assert.equal(result.code,code);assert.equal(f.calls.length,1);}
});
test('非200、重复强ETag、错长度、压缩/Range及身份Vary拒绝',async()=>{
 for(const config of [{status:302},{status:206},{headers:{etag:'W/'+etag}},{headers:{'content-length':'1'}},{headers:{'content-encoding':'gzip'}},{headers:{'content-range':'bytes 0-1/2'}},{headers:{vary:'Authorization, Cookie'}},{headers:{vary:'*'}},{distinct:{etag:[etag,etag]}}]){const f=fixture([config]),result=await verifyESAEdge(resource,f.options);assert.equal(result.ok,false);assert.equal(f.calls.length,1);}
});
test('边缘HIT不能绕过单条正共享TTL契约，重复或private缓存头拒绝',async()=>{
 for(const config of [{headers:{'cache-control':'private, no-store'}},{headers:{'cache-control':'public, max-age=0, s-maxage=0, must-revalidate'}},{distinct:{'cache-control':[headers['cache-control'],'private, no-store']}}]){const f=fixture([config]),result=await verifyESAEdge(resource,f.options);assert.equal(result.code,'EDGE_CACHE_CONTRACT_INVALID');assert.equal(f.calls.length,1);}
});
test('没有可信源站预期或URL越界时不发正文请求',async()=>{
 const f=fixture();for(const value of [undefined,{}, {...expected,etag:'W/'+etag},{...expected,contentLength:0},{...expected,sha256:'bad'}])assert.equal((await verifyESAEdge(resource,{...f.options,expected:value})).code,'EDGE_EXPECTATION_REQUIRED');
 for(const url of [resource.url.replace('https:','http:'),'https://cdn.example.com/api/v1/admin/esa/settings',resource.url+'&ignored=1','https://user:pass@cdn.example.com'+new URL(resource.url).pathname])assert.equal((await verifyESAEdge({...resource,url},f.options)).code,'EDGE_URL_INVALID');assert.equal(f.calls.length,0);
});
test('公网DNS固定且私网解析失败闭锁，不访问内部节点',async()=>{
 const f=fixture(),result=await verifyESAEdge(resource,{...f.options,resolver:async()=>[{address:'127.0.0.1',family:4}]});assert.equal(result.code,'EDGE_DNS_UNSAFE');assert.equal(f.calls.length,0);
 const ready=fixture();await verifyESAEdge(resource,ready.options);ready.calls[0].options.lookup('cdn.example.com',{all:true},(error,addresses)=>{assert.equal(error,null);assert.deepEqual(addresses,[{address:'8.8.8.8',family:4}]);});
});
test('DNS和无响应连接都有硬截止，不延迟重开或自动重试',{timeout:1000},async()=>{
 const f=fixture([{hang:true}]);assert.equal((await verifyESAEdge(resource,{...f.options,timeoutMs:20})).code,'EDGE_BODY_TIMEOUT');assert.equal(f.calls.length,1);assert.equal(f.channels[0].destroyCalls,1);
 let resolveDNS;const delayed=fixture(),pending=verifyESAEdge(resource,{...delayed.options,timeoutMs:20,resolver:()=>new Promise(resolve=>{resolveDNS=resolve;})});assert.equal((await pending).code,'EDGE_BODY_TIMEOUT');resolveDNS([{address:'8.8.8.8',family:4}]);await new Promise(resolve=>setImmediate(resolve));assert.equal(delayed.calls.length,0);
});
test('小图使用总耗时界限，短正文不能因HIT标识绕过慢读判定',async()=>{
 const small=Buffer.from('fixture-image'),smallSHA=createHash('sha256').update(small).digest('hex'),smallETag='"sha256-'+smallSHA+'"',config={body:small,bodyMs:11000,headers:{etag:smallETag,'content-length':String(small.length)}};
 const f=fixture([config,config]),result=await verifyESAEdge(resource,{...f.options,expected:{etag:smallETag,sha256:smallSHA,contentLength:small.length}});assert.equal(result.code,'EDGE_BODY_NOT_FAST');assert.equal(result.attempts.length,2);
});
