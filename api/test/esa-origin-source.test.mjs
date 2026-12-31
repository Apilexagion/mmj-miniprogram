import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {EventEmitter} from 'node:events';
import {checkESAOrigin} from '../src/esa-origin.js';

// 只监听临时loopback端口或使用窄传输替身，不访问生产、ESA或公网。
const path='/api/v1/media/154/content?ownerType=plan&ownerId=17&size=original&public=1&v=3&wmv=7';
const resource={url:'https://cdn.example.com'+path,kind:'image',planVersion:3,watermarkVersion:7};
const etag='"plan-watermarked-sha256-v2-154-'+'a'.repeat(64)+'"';
const headers={'Cache-Control':'public, no-cache, max-age=0, s-maxage=0, must-revalidate','Content-Type':'image/png','Content-Length':'1234','ETag':etag,'X-MMJ-Cache-Scope':'public-watermarked-plan-original','X-MMJ-Media-Protection':'watermarked','X-MMJ-Watermark-Version':'7'};
const success={ok:true,expected:{etag,contentLength:1234,sha256:'a'.repeat(64)},edgeCacheTtlSeconds:0};
function channel(){const req=new EventEmitter();req.destroyCalls=0;req.end=()=>{};req.destroy=()=>{req.destroyCalls++;req.emit('close');};return req;}
async function serverFixture(t,handler){
 const server=http.createServer(handler);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
 return 'http://127.0.0.1:'+server.address().port;
}

test('固定本服务loopback源站使用HTTP且保留精确媒体路径和完整查询串',async t=>{
 let requests=0;const sourceOrigin=await serverFixture(t,(req,res)=>{
  requests++;assert.equal(req.method,'HEAD');assert.equal(req.url,path);assert.equal(req.headers.authorization,undefined);assert.equal(req.headers.cookie,undefined);assert.equal(req.headers['accept-encoding'],'identity');
  res.writeHead(200,headers);res.end();
 });
 assert.deepEqual(await checkESAOrigin(resource,{sourceOrigin,resolver:async()=>{throw Error('固定loopback不应进行DNS解析');}}),success);assert.equal(requests,1);
});
test('固定源站仍拒绝自身Set-Cookie，不以忽略边缘安全Cookie放宽源站标准',async t=>{
 const sourceOrigin=await serverFixture(t,(_req,res)=>{res.writeHead(200,{...headers,'Set-Cookie':'fixture-only=1; HttpOnly'});res.end();});
 assert.equal((await checkESAOrigin(resource,{sourceOrigin})).code,'ORIGIN_CACHE_DISABLED');
});
test('公开入口只允许ESA安全Cookie且不记录值，业务Cookie与身份Vary仍拒绝',async()=>{
 for(const [extra,allowed]of [[{'set-cookie':['acw_tc=fixture-only','cdn_sec_tc=fixture-only']},true],[{'set-cookie':['session=fixture-only']},false],[{'set-cookie':['acw_tc=fixture-only'],vary:'Cookie'},false]]){
  const req=channel(),result=await checkESAOrigin(resource,{allowESASecurityCookies:true,resolver:async()=>[{address:'8.8.8.8',family:4}],request:(_url,_options,callback)=>{queueMicrotask(()=>callback({statusCode:200,headers:{...Object.fromEntries(Object.entries(headers).map(([name,value])=>[name.toLowerCase(),value])),...extra},resume(){},destroy(){}}));return req;}});
  assert.equal(result.ok,allowed);assert(!JSON.stringify(result).includes('fixture-only'));
 }
});
test('本服务源站只接受无路径查询的精确127.0.0.1和1至65535端口',async()=>{
 let requests=0,resolutions=0;
 for(const sourceOrigin of [null,'','http://localhost:13102','https://127.0.0.1:13102','http://[::1]:13102','http://127.0.0.2:13102','http://10.0.0.1:13102','http://cdn.example.com:13102','http://2130706433:13102','http://127.0.0.1:0','http://127.0.0.1:65536','http://127.0.0.1:013102','http://127.0.0.1:13102/','http://127.0.0.1:13102/path','http://127.0.0.1:13102?x=1','http://127.0.0.1:13102#hash','http://user@127.0.0.1:13102','http://127.0.0.1:13102@other.example.com','http://127.0.0.1:NaN']){
  const result=await checkESAOrigin(resource,{sourceOrigin,resolver:async()=>{resolutions++;},request:()=>{requests++;}});assert.equal(result.code,'ORIGIN_SOURCE_INVALID',String(sourceOrigin));
 }
 assert.equal(requests,0);assert.equal(resolutions,0);
});
test('固定源站预检不能改读后台、健康、任意文件或非HTTPS公开地址',async()=>{
 let requests=0;
 for(const url of ['https://cdn.example.com/api/v1/admin/esa/settings','https://cdn.example.com/health/ready','https://cdn.example.com/.env','https://cdn.example.com/api/v1/media/%31/content?x=1','http://cdn.example.com'+path,'https://user:pass@cdn.example.com'+path,resource.url+'#fragment'])assert.equal((await checkESAOrigin({...resource,url},{sourceOrigin:'http://127.0.0.1:13102',request:()=>{requests++;}})).code,'ORIGIN_SOURCE_INVALID');
 assert.equal(requests,0);
});
test('loopback模式保留注入传输、端口边界、硬超时和连接清理',{timeout:2000},async()=>{
 for(const port of [1,65535]){
  const req=channel();const result=await checkESAOrigin(resource,{sourceOrigin:'http://127.0.0.1:'+port,timeoutMs:20,request:(url,options)=>{
   assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');assert.equal(url.port,String(port));assert.equal(url.pathname+url.search,path);assert.equal(options.method,'HEAD');return req;
  }});assert.equal(result.code,'ORIGIN_TIMEOUT');assert.equal(req.destroyCalls,1);
 }
});
test('自带水印方案图源图公开范围与强ETag契约通过预检，且拒绝混用叠加水印头',async t=>{
 const sourceEtag='"plan-source-sha256-v2-154-'+'a'.repeat(64)+'"';
 const sourceHeaders={'Cache-Control':'public, no-cache, max-age=0, s-maxage=0, must-revalidate','Content-Type':'image/png','Content-Length':'1234','ETag':sourceEtag,'X-MMJ-Cache-Scope':'public-source-plan-original','X-MMJ-Media-Protection':'original'};
 const sourceSuccess={ok:true,expected:{etag:sourceEtag,contentLength:1234,sha256:'a'.repeat(64)},edgeCacheTtlSeconds:0};
 const sourceOrigin=await serverFixture(t,(req,res)=>{res.writeHead(200,sourceHeaders);res.end();});
 assert.deepEqual(await checkESAOrigin(resource,{sourceOrigin,resolver:async()=>{throw Error('固定loopback不应进行DNS解析');}}),sourceSuccess);
 const req=()=>{const channelReq=channel();return channelReq;};
 const probe=extra=>checkESAOrigin(resource,{allowESASecurityCookies:true,resolver:async()=>[{address:'8.8.8.8',family:4}],request:(_url,_options,callback)=>{queueMicrotask(()=>callback({statusCode:200,headers:{...Object.fromEntries(Object.entries(sourceHeaders).map(([name,value])=>[name.toLowerCase(),value])),...extra},resume(){},destroy(){}}));return req();}});
 assert.equal((await probe({'x-mmj-watermark-version':'7'})).code,'ORIGIN_WATERMARK_UNCONFIRMED','自带水印源图不得同时声明叠加水印版本');
 assert.equal((await probe({'x-mmj-cache-scope':'public-watermarked-plan-original'})).code,'ORIGIN_CACHE_DISABLED');
 assert.equal((await probe({'etag':etag})).code,'ORIGIN_CACHE_DISABLED');
 const libraryEtag='"media-sha256-v1-154-'+'a'.repeat(64)+'"';
 const libraryResource={url:'https://cdn.example.com/api/v1/media/154/content?ownerType=plan&ownerId=17&size=screen',kind:'image',variant:'screen',ownerType:'plan',ownerId:'17',watermarkVersion:7};
 const libraryHeaders={'cache-control':'public, no-cache, max-age=0, s-maxage=0, must-revalidate','content-type':'image/png','content-length':'1234','etag':libraryEtag,'x-mmj-cache-scope':'public-media-library','x-mmj-media-protection':'original'};
 const libraryOrigin=await serverFixture(t,(_req,res)=>{res.writeHead(200,libraryHeaders);res.end();});
 assert.deepEqual(await checkESAOrigin(libraryResource,{sourceOrigin:libraryOrigin,resolver:async()=>{throw Error('固定loopback不应进行DNS解析');}}),{ok:true,expected:{etag:libraryEtag,contentLength:1234,sha256:'a'.repeat(64)},edgeCacheTtlSeconds:0});
});
test('未指定固定源站时仍使用原HTTPS地址并拒绝公网DNS解析至内网',async()=>{
 let requests=0;const req=channel();
 const result=await checkESAOrigin(resource,{resolver:async host=>{assert.equal(host,'cdn.example.com');return [{address:'8.8.8.8',family:4}];},request:(url,_options,callback)=>{
  requests++;assert.equal(url.href,resource.url);queueMicrotask(()=>callback({statusCode:200,headers:Object.fromEntries(Object.entries(headers).map(([name,value])=>[name.toLowerCase(),value])),resume(){},destroy(){}}));return req;
 }});assert.deepEqual(result,success);assert.equal(requests,1);
 assert.equal((await checkESAOrigin(resource,{resolver:async()=>[{address:'127.0.0.1',family:4}],request:()=>{requests++;}})).code,'ORIGIN_DNS_UNSAFE');assert.equal(requests,1);
 assert.equal((await checkESAOrigin({...resource,url:resource.url.replace('https:','http:')},{request:()=>{requests++;}})).code,'ORIGIN_SOURCE_INVALID');assert.equal(requests,1);
});
