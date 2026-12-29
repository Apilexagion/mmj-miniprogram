import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,readFile,writeFile,unlink,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import express from 'express';
import sharp from 'sharp';
import {createMedia} from '../src/media.js';
import {defaultWatermarkRule,renderWatermarked} from '../src/watermark-renderer.js';

// 真实 Express/Sharp/本地临时文件；SQL、身份及水印快照存储为窄替身。
// 不连接 MySQL、ESA 或生产媒体，不证明云端逐次重验证/缓存复用。
const hash=value=>createHash('sha256').update(value).digest('hex');
const policy='public, no-cache, max-age=0, s-maxage=0, must-revalidate';
const target='/api/v1/media/154/content?ownerType=plan&ownerId=17&size=original&public=1&v=1&wmv=7';
const fixtureParent=tmpdir();
async function fixture(t,{watermarkEnabled=true,watermarkService=true,cachePolicy}={}){
 const root=await mkdtemp(path.join(fixtureParent,'media-cache-fixture-'));
 const key='11111111-1111-4111-8111-111111111111.png',file=path.join(root,key);
 const input=await sharp({create:{width:96,height:64,channels:3,background:'#bacae4'}}).withMetadata().png().toBuffer();
 const template=await sharp({create:{width:24,height:8,channels:4,background:'#f35040'}}).png().toBuffer();
 await writeFile(file,input);
 const state={plan:'normal',reference:true,cover:true,media:'ready',purpose:'business',protected:true,kind:'image',mime:'image/png',bytes:input.length,version:7,snapshotError:false,renderError:false,rule:{...defaultWatermarkRule,position:'custom',x:23.45,y:72.34,scale:150,opacity:60},queries:[],snapshots:0,webChecks:0,events:[],registrations:[]};
 const snapshot=()=>({version:state.version,templateHash:hash(template),templateBuffer:template,rule:{...state.rule}});
 const database={transaction:async work=>work({query:async(sql)=>{
  state.queries.push(sql);state.events.push('query');assert.match(sql,/^SELECT /,'夹具禁止写入SQL');
  if(/^SELECT \* FROM design_plans/.test(sql))return state.plan?[{id:'17',state:state.plan,version:1}]:[];
  if(/^SELECT \* FROM materials/.test(sql))return [{id:'11',state:'normal'}];
  if(/^SELECT \* FROM media_files/.test(sql))return [{id:'154',storage_key:key,purpose:state.purpose,state:state.media,kind:state.kind,mime_type:state.mime,size_bytes:state.bytes,uploaded_by:'1'}];
  if(/^SELECT id FROM media_refs/.test(sql))return state.reference?[{id:'1'}]:[];
  if(/^SELECT f\.id FROM media_files/.test(sql))return state.protected?[{id:'154'}]:[];
  if(/^SELECT p\.id,r\.is_cover/.test(sql))return state.plan==='normal'&&state.reference&&state.cover&&state.media==='ready'&&state.purpose==='business'?[{id:'17',is_cover:state.kind==='image'}]:[];
  throw Error('夹具未识别SQL：'+sql);
 }})};
 const auth={requireIdentity:()=>async(_req,_res,next)=>next(),recheckWeb:async()=>{state.webChecks++;return {id:'1',role:'super_admin'};},recheckCustomer:async()=>{throw Object.assign(Error('fixture unauthorized'),{status:401});},watermark:{snapshot:async()=>{state.snapshots++;if(state.snapshotError)throw Object.assign(Error('fixture unavailable'),{status:503,code:'WATERMARK_UNAVAILABLE'});return snapshot();},render:async(bytes,options)=>{await state.beforeRender?.();if(state.renderError)throw Error('fixture render failed');return renderWatermarked(bytes,options);},cleanAccess:async()=>({allowed:true})}};
 if(cachePolicy!==undefined)auth.esaCache={publicPolicy:async(_tx,options)=>{state.events.push('public-policy:'+options.mediaId);if(state.policyError)throw state.policyError;return cachePolicy;},registerPublic:async(_tx,resource)=>{state.events.push('register-public');state.registrations.push(resource);}};
 const app=express();app.disable('etag');app.use((_req,res,next)=>{res.set({'Cache-Control':'private, no-store','Vary':'Authorization, Cookie'});next();});
 if(!watermarkService)delete auth.watermark;
 const media=createMedia({watermarkEnabled,media:{dir:root,uploadDir:root,imageMaxBytes:15000000,videoMaxBytes:200000000,maxConcurrent:2,timeoutSeconds:600}},database,auth);app.use('/api/v1',media.router);
 app.use((error,_req,res,_next)=>{if(res.headersSent||res.destroyed){res.destroy();return;}res.status(error.status??500).json({error:{code:error.code??'FIXTURE_ERROR'}});});
 const server=await new Promise(resolve=>{const value=app.listen(0,'127.0.0.1',()=>resolve(value));});
 t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections?.();});const resolved=path.resolve(root);assert.equal(path.dirname(resolved),path.resolve(fixtureParent));assert.match(path.basename(resolved),/^media-cache-fixture-/);await rm(resolved,{recursive:true,force:true});});
 const request=(headers={},url=target,method='GET')=>new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port:server.address().port,path:url,headers:{...headers,Connection:'close'},method,agent:false},res=>{const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,rawHeaders:res.rawHeaders,body:Buffer.concat(chunks)}));res.on('error',reject);});req.on('error',reject);req.end();});
 return {state,snapshot,request,file,input,media};
}
const headerValues=(result,name)=>result.rawHeaders.filter((value,index)=>index%2===0&&value.toLowerCase()===name.toLowerCase()).length;
function privateResponse(result,status=200){assert.equal(result.status,status);assert.equal(result.headers['cache-control'],'private, no-store');assert.equal(result.headers['x-mmj-cache-scope'],undefined);assert.equal(headerValues(result,'cache-control'),1);assert.equal(headerValues(result,'vary'),1);}

test('匿名公开原图精确版本URL使用共享缓存，实际水印像素强SHA且移除元数据',async t=>{
 const f=await fixture(t),r=await f.request();assert.equal(r.status,200);assert.equal(r.headers['cache-control'],policy);assert.equal(headerValues(r,'cache-control'),1);assert.equal(headerValues(r,'vary'),0);assert.equal(r.headers['x-mmj-cache-scope'],'public-watermarked-plan-original');assert.equal(r.headers['x-mmj-media-protection'],'watermarked');assert.equal(r.headers.etag,'"plan-watermarked-sha256-v2-154-'+hash(r.body)+'"');assert.equal(r.headers.vary,undefined);assert.equal(r.headers['last-modified'],undefined);assert.equal(r.headers['content-length'],String(r.body.length));
 assert.deepEqual(r.body,await renderWatermarked(f.input,{mimeType:'image/png',quality:94,snapshot:f.snapshot()}));assert.equal((await sharp(r.body).metadata()).exif,undefined);assert.notDeepEqual(await sharp(r.body).raw().toBuffer(),await sharp(f.input).raw().toBuffer());assert.deepEqual(await readFile(f.file),f.input);
});
test('旧规范公开原图临时跳转到当前版本表示，跳转私有且缺参公开别名拒绝',async t=>{
 const f=await fixture(t),legacy=target.replace('&public=1&v=1&wmv=7','');
 for(const headers of [{},{Cookie:'acw_tc=one; cdn_sec_tc=two'},{Cookie:'cdn_sec_tc=changed; acw_tc=changed'},{Cookie:'fixture=valid-admin-cookie',Authorization:'Bearer synthetic'}]){
  const redirect=await f.request(headers,legacy);privateResponse(redirect,307);assert.equal(redirect.headers.location,target);assert.equal(redirect.body.length,0);
  const followed=await f.request(headers,redirect.headers.location);assert.equal(followed.status,200);assert.equal(followed.headers['cache-control'],policy);assert.equal(followed.headers.vary,undefined);assert.deepEqual(followed.body,await renderWatermarked(f.input,{mimeType:'image/png',quality:94,snapshot:f.snapshot()}));
 }
 assert.equal(f.state.webChecks,0,'独立公开跳转和目标不得解析后台身份');
 const head=await f.request({},legacy,'HEAD');privateResponse(head,307);assert.equal(head.headers.location,target);assert.equal(head.body.length,0);
 privateResponse(await f.request({},target.replace('&wmv=7','')),404);
});
test('旧URL仅在当前匿名公开资格成立时跳转，管理身份不提升公开范围',async t=>{
 const f=await fixture(t),legacy=target.replace('&public=1&v=1&wmv=7','');
 for(const [key,value]of [['plan','archived'],['plan','draft'],['cover',false],['reference',false],['media','deleted'],['purpose','avatar']]){
  const previous=f.state[key];f.state[key]=value;
  const anonymous=await f.request({},legacy);assert.equal(anonymous.headers.location,undefined);privateResponse(anonymous,404);
  const privileged=await f.request({Cookie:'fixture=valid-admin-cookie'},legacy);assert.equal(privileged.headers.location,undefined);privateResponse(privileged,['reference','media','purpose'].includes(key)?404:200);
  privateResponse(await f.request({Cookie:'fixture=valid-admin-cookie'},target),404);f.state[key]=previous;
 }
 await unlink(f.file);const missing=await f.request({Cookie:'fixture=valid-admin-cookie'},legacy);assert.equal(missing.headers.location,undefined);privateResponse(missing,404);
});
test('旧URL的Range和参数顺序编码及版本别名保留原私有逻辑',async t=>{
 const f=await fixture(t),legacy=target.replace('&public=1&v=1&wmv=7','');
 const bytes=await f.request({Range:'bytes=0-31'},legacy);privateResponse(bytes,206);assert.equal(bytes.headers.location,undefined);assert.equal(bytes.body.length,32);
 const emptyRange=await f.request({Range:''},legacy);privateResponse(emptyRange);assert.equal(emptyRange.headers.location,undefined);
 for(const url of [legacy.replace('ownerType=plan&ownerId=17','ownerId=17&ownerType=plan'),legacy.replace('ownerId=17','ownerId=%31%37'),legacy+'&wmv=7']){const r=await f.request({},url);privateResponse(r);assert.equal(r.headers.location,undefined);}
});
test('旧URL跳转同样先取失效门且只登记最终公开正文，不登记跳转',async t=>{
 const f=await fixture(t,{cachePolicy:{enabled:true,ttlSeconds:2592000}}),legacy=target.replace('&public=1&v=1&wmv=7',''),r=await f.request({},legacy);privateResponse(r,307);assert.equal(f.state.events[0],'public-policy:154');assert.equal(f.state.registrations.length,0);
 f.state.version=8;const next=await f.request({},legacy);privateResponse(next,307);assert.equal(next.headers.location,target.replace('&wmv=7','&wmv=8'));privateResponse(await f.request({},r.headers.location),404);
 const followed=await f.request({},next.headers.location);assert.equal(followed.status,200);assert.equal(f.state.registrations.length,1);assert.equal(f.state.registrations[0].watermarkVersion,'8');
});
test('旧规范URL与显式公开URL遇待失效门均失败关闭，不能用管理Cookie绕过',async t=>{
 const f=await fixture(t,{cachePolicy:{enabled:true,ttlSeconds:2592000}}),legacy=target.replace('&public=1&v=1&wmv=7','');f.state.policyError=Object.assign(Error('该公开图片正在安全失效'),{status:503,code:'ESA_PUBLIC_FILL_BLOCKED'});
 for(const url of [legacy,target])for(const headers of [{},{Cookie:'fixture=valid-admin-cookie',Authorization:'Bearer synthetic'}]){const r=await f.request(headers,url);privateResponse(r,503);assert.equal(r.headers.location,undefined);assert.equal(JSON.parse(r.body).error.code,'ESA_PUBLIC_FILL_BLOCKED');}
 assert.equal(f.state.webChecks,0);assert.equal(f.state.queries.length,0);assert.equal(f.state.registrations.length,0);
});
test('强ETag、弱If-None-Match和星号均在重新查询资格与水印后才304',async t=>{
 const f=await fixture(t),first=await f.request();
 for(const value of [first.headers.etag,'W/'+first.headers.etag,'"unrelated", '+first.headers.etag,'*']){const before=f.state.queries.length,snapshots=f.state.snapshots,r=await f.request({'If-None-Match':value});assert.equal(r.status,304);assert.equal(r.body.length,0);assert.equal(r.headers['cache-control'],policy);assert.equal(headerValues(r,'cache-control'),1);assert.equal(headerValues(r,'vary'),0);assert.ok(f.state.queries.length>before);assert.ok(f.state.snapshots>snapshots);assert.ok(f.state.queries.slice(before).some(sql=>sql.includes('p.state=\'normal\'')&&sql.includes('r.is_cover=1')));}
});
test('冷HEAD生成真实当前ETag和长度，公开HEAD忽略Range',async t=>{
 const f=await fixture(t),head=await f.request({},target,'HEAD');assert.equal(head.status,200);assert.equal(head.headers['cache-control'],policy);assert.equal(headerValues(head,'cache-control'),1);assert.equal(headerValues(head,'vary'),0);assert.equal(head.body.length,0);const get=await f.request();assert.equal(head.headers.etag,get.headers.etag);assert.equal(head.headers['content-length'],String(get.body.length));
 const rangedHead=await f.request({Range:'bytes=0-31'},target,'HEAD');privateResponse(rangedHead,200);assert.equal(rangedHead.body.length,0);assert.equal(rangedHead.headers.etag,get.headers.etag);assert.equal(rangedHead.headers['last-modified'],undefined);assert.equal(rangedHead.headers['content-length'],String(get.body.length));
});
test('显式公开URL与Cookie值数量顺序及Authorization无关，始终相同水印像素',async t=>{
 const f=await fixture(t),first=await f.request();
 for(const headers of [{Authorization:''},{AUTHORIZATION:'Bearer synthetic'},{Cookie:''},{cookie:'acw_tc=one; cdn_sec_tc=two'},{cookie:'cdn_sec_tc=two; acw_tc=one'},{cookie:'acw_tc=changed; cdn_sec_tc=changed; extra_security=three'},{cookie:'fixture=valid-admin-cookie'},{Authorization:'',Cookie:''}]){
  const r=await f.request(headers);assert.equal(r.status,200);assert.equal(r.headers['cache-control'],policy);assert.equal(headerValues(r,'cache-control'),1);assert.equal(headerValues(r,'vary'),0);assert.equal(r.headers.etag,first.headers.etag);assert.deepEqual(r.body,first.body);
  const conditional=await f.request({...headers,'If-None-Match':first.headers.etag});assert.equal(conditional.status,304);assert.equal(conditional.headers.etag,first.headers.etag);assert.equal(headerValues(conditional,'vary'),0);
 }
 assert.equal(f.state.webChecks,0,'公开URL不应解析任何后台Cookie身份');
 f.state.plan='archived';privateResponse(await f.request({Cookie:'fixture=valid-admin-cookie'}),404);
});
test('公开URL仅接受规范完整查询串，拒绝排序编码重复及缺参别名',async t=>{
 const f=await fixture(t);
 for(const url of [target.replace('ownerType=plan&ownerId=17','ownerId=17&ownerType=plan'),target.replace('v=1&wmv=7','v=%31&wmv=7'),target+'&v=1',target+'&unused=1',target.replace('&wmv=7','')]){const r=await f.request({},url);assert.ok([400,404].includes(r.status));assert.equal(r.headers['cache-control'],'private, no-store');assert.equal(r.headers['x-mmj-cache-scope'],undefined);}
});
test('公开读先取策略共享门再查资格，成功后登记精确公开URL版本',async t=>{
 const f=await fixture(t,{cachePolicy:{enabled:true,ttlSeconds:2592000}}),r=await f.request({Cookie:'acw_tc=one; cdn_sec_tc=two'});assert.equal(r.status,200);assert.equal(r.headers['cache-control'],'public, max-age=0, s-maxage=2592000, must-revalidate');assert.equal(f.state.events[0],'public-policy:154');assert.equal(f.state.events.at(-1),'register-public');assert.deepEqual(f.state.registrations,[{mediaId:'154',planId:'17',planVersion:'1',watermarkVersion:'7'}]);
 f.state.plan='archived';privateResponse(await f.request(),404);assert.equal(f.state.registrations.length,1);
});
test('策略关闭或TTL无效时仍共享同一公开表示但不给新鲜期',async t=>{
 for(const cachePolicy of [{enabled:false,ttlSeconds:2592000},{enabled:true,ttlSeconds:0},{enabled:true,ttlSeconds:Infinity},{enabled:true,ttlSeconds:-1}]){const f=await fixture(t,{cachePolicy}),r=await f.request({Cookie:'acw_tc=one'});assert.equal(r.status,200);assert.equal(r.headers['cache-control'],policy);assert.equal(headerValues(r,'vary'),0);}
});
test('失效屏障可取消已经登记但仍在渲染的公开响应',async t=>{
 const f=await fixture(t);let started,release;const entered=new Promise(resolve=>{started=resolve;}),resume=new Promise(resolve=>{release=resolve;});f.state.beforeRender=async()=>{started();await resume;};
 const pending=f.request().then(response=>({response}),error=>({error}));await entered;f.media.revokePublic();release();const outcome=await pending;assert.ok(outcome.error,'不能在失效后继续交付旧公开正文');
});
test('下架、未发布、无封面、精确引用移除、非ready和非业务均拒绝旧ETag',async t=>{
 const f=await fixture(t),first=await f.request();
 for(const [key,value]of [['plan','archived'],['plan','draft'],['plan',null],['cover',false],['reference',false],['media','deleted'],['purpose','avatar']]){const previous=f.state[key];f.state[key]=value;const r=await f.request({'If-None-Match':first.headers.etag});privateResponse(r,404);assert.notDeepEqual(r.body,first.body);f.state[key]=previous;}
});
test('带旧wmv的URL先拒绝，当前wmv新URL返回新正文和强ETag',async t=>{
 const f=await fixture(t),first=await f.request();assert.equal(first.status,200);f.state.version=8;f.state.rule={...f.state.rule,scale:300,x:80};
 const old=await f.request({'If-None-Match':first.headers.etag},target);privateResponse(old,404);const updated=await f.request({'If-None-Match':first.headers.etag},target.replace('&wmv=7','&wmv=8'));assert.equal(updated.status,200);assert.equal(updated.headers['cache-control'],policy);assert.notEqual(updated.headers.etag,first.headers.etag);assert.notDeepEqual(updated.body,first.body);assert.equal(updated.headers['x-mmj-watermark-version'],'8');
});
test('同URL母本变化必须返回新像素强ETag，文件缺失拒绝旧正文',async t=>{
 const f=await fixture(t),first=await f.request(),replacement=await sharp({create:{width:96,height:64,channels:3,background:'#58631a'}}).png().toBuffer();await writeFile(f.file,replacement);f.state.bytes=replacement.length;
 const changed=await f.request({'If-None-Match':first.headers.etag});assert.equal(changed.status,200);assert.notEqual(changed.headers.etag,first.headers.etag);assert.equal(changed.headers.etag,'"plan-watermarked-sha256-v2-154-'+hash(changed.body)+'"');await unlink(f.file);privateResponse(await f.request({'If-None-Match':changed.headers.etag}),404);
});
test('水印快照或渲染异常失败闭锁，不能回退母本或返回旧304',async t=>{
 const f=await fixture(t),first=await f.request();f.state.snapshotError=true;privateResponse(await f.request({'If-None-Match':first.headers.etag}),503);f.state.snapshotError=false;f.state.version++;f.state.renderError=true;const broken=await f.request({'If-None-Match':first.headers.etag});privateResponse(broken,404);assert.notDeepEqual(broken.body,first.body);
});
test('Range内容正确，If-Range仅当前强ETag；非法Range不允许共享缓存',async t=>{
 const f=await fixture(t),first=await f.request(),partial=await f.request({Range:'bytes=0-31','If-Range':first.headers.etag});privateResponse(partial,206);assert.deepEqual(partial.body,first.body.subarray(0,32));
 for(const value of ['W/'+first.headers.etag,new Date().toUTCString(),'"old"']){const r=await f.request({Range:'bytes=0-31','If-Range':value});privateResponse(r,200);assert.deepEqual(r.body,first.body);}
 for(const value of ['bytes=999999999-','bytes=3-1','bytes=','bytes=-0','z'.repeat(257)]){const r=await f.request({Range:value});privateResponse(r,416);assert.equal(r.body.length,0);}
});
test('方案媒体匿名公开图片与视频使用独立共享缓存范围，材料与非方案及身份请求保持私有',async t=>{
 const f=await fixture(t);
 const cases=[
  ['/api/v1/media/154/content?ownerType=plan&ownerId=17','cover-thumbnail'],
  ['/api/v1/media/154/content?ownerType=plan&ownerId=17&size=screen','screen-thumbnail'],
 ];
 for(const [url,variant]of cases){
  f.state.protected=true;
  const r=await f.request({},url);
  assert.equal(r.status,200);assert.equal(r.headers['cache-control'],policy);assert.equal(r.headers['x-mmj-cache-scope'],'public-media-library');assert.equal(r.headers['x-mmj-media-protection'],'watermarked');assert.equal(r.headers.etag,'"media-sha256-v1-154-'+hash(r.body)+'"');assert.equal(r.headers['x-mmj-media-variant'],variant);assert.equal(r.headers.vary,undefined);assert.equal(r.headers['last-modified'],undefined);assert.equal(r.headers['content-length'],String(r.body.length));
  for(const headers of [{Cookie:'fixture=valid-admin-cookie'},{Authorization:'Bearer synthetic'}])privateResponse(await f.request(headers,url));
  privateResponse(await f.request({Range:'bytes=0-31'},url),206);
 }
 // 材料图片不再进入公开共享缓存，始终按私有响应返回
 f.state.protected=false;
 for(const url of ['/api/v1/media/154/content?ownerType=material&ownerId=11','/api/v1/media/154/content?ownerType=material&ownerId=11&size=screen'])privateResponse(await f.request({},url));
 f.state.protected=true;
 for(const url of ['/api/v1/admin/media/154/preview','/api/v1/admin/media/154/unwatermarked'])privateResponse(await f.request({},url));
 f.state.kind='video';f.state.mime='video/mp4';
 const video=await f.request({},'/api/v1/media/154/content?ownerType=plan&ownerId=17');
 assert.equal(video.status,200);assert.equal(video.headers['cache-control'],policy);assert.equal(video.headers['x-mmj-cache-scope'],'public-media-library');assert.match(video.headers.etag,/^"media-file-v1-154-\d+-\d+"$/);assert.equal(video.headers.vary,undefined);assert.equal(video.headers['last-modified'],undefined);
 privateResponse(await f.request({Cookie:'fixture=valid-admin-cookie'},'/api/v1/media/154/content?ownerType=plan&ownerId=17'));
});
test('现行文字/粗斜体/自由坐标渲染与图片150%及300%在公共原图中保持一致',async t=>{
 const f=await fixture(t);
 for(const rule of [{...f.state.rule,scale:300,x:77.77,y:22.22},{...f.state.rule,type:'text',text:'美美佳\n真实水印',textBold:true,textItalic:true,textColor:'#c73845',textSize:6,scale:150,x:13.13,y:83.83}]){f.state.version++;f.state.rule=rule;const r=await f.request({},target.replace(/wmv=\d+$/,'wmv='+f.state.version));assert.equal(r.status,200);assert.equal(r.headers['cache-control'],policy);assert.deepEqual(r.body,await renderWatermarked(f.input,{mimeType:'image/png',quality:94,snapshot:f.snapshot()}));assert.equal(r.headers.etag,'"plan-watermarked-sha256-v2-154-'+hash(r.body)+'"');}
});
test('关闭水印或缺失水印服务均不能进入公开共享缓存',async t=>{
 const disabled=await fixture(t,{watermarkEnabled:false});privateResponse(await disabled.request({},target.replace('&public=1&v=1&wmv=7','')));const unavailable=await fixture(t,{watermarkService:false});privateResponse(await unavailable.request(),503);
});
