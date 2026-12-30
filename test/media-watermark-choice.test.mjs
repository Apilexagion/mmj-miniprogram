import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import express from 'express';
import sharp from 'sharp';
import {createFile} from 'mp4box';
import {createMedia,contentMediaDTO} from '../src/media.js';
import {mediaWatermarkEnabled} from '../src/media-watermark-policy.js';
import {collectESAResources} from '../src/esa-resources.js';
import {defaultWatermarkRule,renderWatermarked} from '../src/watermark-renderer.js';

// 真实HTTP/Express/multipart/受限校验worker/Sharp/临时文件；SQL与身份存储为窄替身。
// 不连接生产、MySQL或ESA，不把本测试作为真实数据库迁移/云缓存验收。
const hash=value=>createHash('sha256').update(value).digest('hex');
const publicPath='/api/v1/media/154/content?ownerType=plan&ownerId=17&size=original&public=1&v=1&wmv=7';
const key='11111111-1111-4111-8111-111111111111.png';
async function fixture(t,{choice=0,watermarkEnabled=true,actor={id:'1',role:'super_admin',status:'active'}}={}){
 const parent=tmpdir(),root=await mkdtemp(path.join(parent,'mmj-watermark-choice-'));
 const input=await sharp({create:{width:1600,height:1000,channels:3,background:'#aec4d9'}}).withMetadata().png().toBuffer();
 const template=await sharp({create:{width:24,height:12,channels:4,background:'#ed4228'}}).png().toBuffer();
 const snapshot={version:7,templateHash:hash(template),templateBuffer:template,rule:{...defaultWatermarkRule,position:'custom',x:45,y:65,opacity:100,scale:35},fingerprint:'watermark-v7-'+hash(template)};
 const state={actor,plan:'normal',reference:true,cover:true,scope:true,grant:false,webChecks:0,renders:0,registrations:[],queries:[],uploads:[],receipts:new Map(),audits:[],last:null,sequence:154};
 const source={id:'154',storage_key:key,original_name:'夹具原图.png',kind:'image',mime_type:'image/png',size_bytes:input.length,purpose:'business',state:'ready',uploaded_by:'1',...(choice===undefined?{}:{watermark_enabled:choice})};
 await writeFile(path.join(root,key),input);
 const query=async(sql,args=[])=>{
  state.queries.push({sql,args});
  if(sql.startsWith('SELECT details FROM audit_logs')){const receipt=state.receipts.get(args[0]+':'+args[1]+':'+args[2]);return receipt?[{details:receipt}]:[];}
  if(sql.startsWith('INSERT INTO audit_logs')){const details=JSON.parse(args.at(-1));if(sql.includes("'operation.receipt'"))state.receipts.set(args[0]+':'+args[1]+':'+details.key,details);else state.audits.push(details);return {};}
  if(sql.startsWith('INSERT INTO media_files')){const [storage_key,original_name,kind,mime_type,size_bytes,video_codec,audio_codec,uploaded_by,watermark_enabled]=args;state.last={id:String(++state.sequence),storage_key,original_name,kind,mime_type,size_bytes,video_codec,audio_codec,uploaded_by,watermark_enabled,purpose:'business',state:'ready'};state.uploads.push(state.last);return {};}
  if(sql==='SELECT * FROM media_files WHERE id=LAST_INSERT_ID()')return [state.last];
  if(sql.startsWith('SELECT * FROM media_files'))return args[0]==='154'?[source]:state.uploads.filter(row=>row.id===args[0]);
  if(sql.startsWith('SELECT * FROM design_plans'))return state.plan?[{id:'17',state:state.plan,version:1}]:[];
  if(sql.startsWith('SELECT id,owner_account_id FROM design_plan_drafts'))return [{id:'23',owner_account_id:state.actor?.id}];
  if(sql.startsWith('SELECT id FROM design_plan_work_refs'))return state.reference?[{id:'1'}]:[];
  if(sql.startsWith('SELECT f.id FROM media_files')&&sql.includes('f.uploaded_by=?'))return state.scope?[{id:'154'}]:[];
  if(sql.startsWith('SELECT f.id FROM media_files'))return [{id:'154'}];
  if(sql.startsWith('SELECT id FROM design_plans'))return [{id:'17'}];
  if(sql.startsWith('SELECT id FROM media_refs'))return state.reference?[{id:'1'}]:[];
  if(sql.startsWith('SELECT p.id,r.is_cover'))return state.plan==='normal'&&state.reference&&state.cover?[{id:'17',is_cover:1}]:[];
  throw Error('未识别的夹具SQL：'+sql);
 };
 const database={query,transaction:async work=>{const before={uploads:state.uploads.slice(),receipts:new Map(state.receipts),audits:state.audits.slice(),last:state.last};try{return await work({query});}catch(e){Object.assign(state,before);e.transactionOutcome='rolled_back';throw e;}}};
 const identity=()=>{state.webChecks++;if(!state.actor)throw Object.assign(Error('登录失效'),{status:401,code:'UNAUTHORIZED'});return state.actor;};
 const auth={requireIdentity:()=>async(_req,_res,next)=>next(),recheckWeb:async()=>identity(),recheckWrite:async()=>identity(),recheckCustomer:async()=>{throw Object.assign(Error('未授权'),{status:403,code:'PLAN_ACCESS_REQUIRED'});},watermark:{snapshot:async()=>snapshot,cleanAccess:async()=>({allowed:state.grant}),render:async(bytes,options)=>{state.renders++;return renderWatermarked(bytes,options);}},esaCache:{publicPolicy:async()=>({enabled:true,ttlSeconds:2592000}),registerPublic:async(_tx,resource)=>state.registrations.push(resource),notify(){}}};
 const app=express();app.disable('etag');app.use((req,res,next)=>{res.locals.requestId=randomUUID();res.set({'Cache-Control':'private, no-store','Vary':'Authorization, Cookie'});next();});
 if(!watermarkEnabled)delete auth.watermark;
 const media=createMedia({watermarkEnabled,designerWorkflowEnabled:true,logDir:root,media:{dir:root,uploadDir:root,imageMaxBytes:15000000,videoMaxBytes:200000000,maxConcurrent:2,timeoutSeconds:600}},database,auth);app.use('/api/v1',media.router);
 app.use((error,_req,res,_next)=>res.status(error.status??500).json({error:{code:error.code??'FIXTURE_ERROR',message:error.message}}));
 const server=await new Promise(resolve=>{const value=app.listen(0,'127.0.0.1',()=>resolve(value));});
 t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections?.();});const resolved=path.resolve(root);assert.equal(path.dirname(resolved),path.resolve(parent));assert.match(path.basename(resolved),/^mmj-watermark-choice-/);await rm(resolved,{recursive:true,force:true});});
 const request=(url=publicPath,{headers={},method='GET',body}={})=>new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port:server.address().port,path:url,headers:{...headers,Connection:'close'},method,agent:false},res=>{const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));res.on('error',reject);});req.on('error',reject);req.end(body);});
 async function upload(fields=[],{operation=randomUUID(),url='/api/v1/admin/media',bytes=input,name='choice.png',mime='image/png'}={}){
  const boundary='mmj-'+randomUUID(),parts=[];
  for(const [field,value]of fields)parts.push(Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="'+field+'"\r\n\r\n'+value+'\r\n'));
  parts.push(Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="'+name+'"\r\nContent-Type: '+mime+'\r\n\r\n'),bytes,Buffer.from('\r\n--'+boundary+'--\r\n'));
  return request(url,{method:'POST',headers:{'Content-Type':'multipart/form-data; boundary='+boundary,'Idempotency-Key':operation},body:Buffer.concat(parts)});
 }
 return {state,source,input,snapshot,root,request,upload};
}
const json=response=>JSON.parse(response.body.toString('utf8'));
function privateOriginal(response,status=200){assert.equal(response.status,status);assert.equal(response.headers['cache-control'],'private, no-store');assert.equal(response.headers.vary,'Authorization, Cookie');assert.equal(response.headers['x-mmj-cache-scope'],undefined);}

test('上传缺省/显式true保持带水印，false逐图持久化并返真实DTO',async t=>{
 const f=await fixture(t);
 for(const [fields,expected,url]of [[[],true,'/api/v1/admin/media'],[[['watermarkEnabled','true']],true,'/api/v1/admin/media'],[[['watermarkEnabled','false']],false,'/api/v1/admin/designer/media']]){
  const response=await f.upload(fields,{url});assert.equal(response.status,201,JSON.stringify(json(response)));const result=json(response).data;
  assert.equal(result.watermarkEnabled,expected);assert.equal(f.state.uploads.at(-1).watermark_enabled,expected?1:0);assert.equal(f.state.audits.at(-1).watermarkEnabled,expected);assert.deepEqual(await readFile(path.join(f.root,f.state.uploads.at(-1).storage_key)),f.input);
 }
});

test('上传未知/重复/空/非严格布尔字段全部拒绝且不遗留新媒体文件',async t=>{
 const f=await fixture(t);
 for(const fields of [[['watermarkEnabled','0']],[['watermarkEnabled','False']],[['watermarkEnabled','']],[['watermarkEnabled','false ' ]],[['unknown','false']],[['watermarkEnabled','true'],['watermarkEnabled','false']]]){
  const response=await f.upload(fields);assert.equal(response.status,400,JSON.stringify(json(response)));assert.equal(f.state.uploads.length,0);
  assert.deepEqual((await readdir(f.root)).filter(name=>name!=='temp'),[key]);
 }
});

test('上传幂等摘要纳入false选择，旧缺省true指纹兼容且同号改选择冲突',async t=>{
 const f=await fixture(t),operation=randomUUID(),first=await f.upload([],{operation});assert.equal(first.status,201);
 const receipt=[...f.state.receipts.values()][0];assert.equal(receipt.fingerprint,hash(Buffer.concat([f.input,Buffer.from('choice.png')])));
 delete receipt.result.watermarkEnabled; // 模拟升级前的真实默认水印回执字段。
 const retry=await f.upload([['watermarkEnabled','true']],{operation});assert.equal(retry.status,201);assert.equal(json(retry).data.id,json(first).data.id);assert.equal(json(retry).data.watermarkEnabled,true);assert.equal(f.state.uploads.length,1);
 const conflict=await f.upload([['watermarkEnabled','false']],{operation});assert.equal(conflict.status,409);assert.equal(json(conflict).error.code,'OPERATION_CONFLICT');assert.equal(f.state.uploads.length,1);
 const changed=await f.upload([['watermarkEnabled','false']]);assert.equal(changed.status,201);assert.equal(json(changed).data.watermarkEnabled,false);assert.notEqual([...f.state.receipts.values()].at(-1).fingerprint,receipt.fingerprint);
 const falseKey=[...f.state.receipts.values()].at(-1).key;assert.equal((await f.upload([['watermarkEnabled','false']],{operation:falseKey})).status,201);assert.equal(f.state.uploads.length,2);
});

test('视频上传不保存关闭水印，旧视频上传继续默认1且DTO不带图片选项',async t=>{
 const mp4=createFile(),track=mp4.addTrack({type:'avc1',width:16,height:16,timescale:1});mp4.addSample(track,new Uint8Array([0,0,0,1,0x65,0x88]),{duration:1,is_sync:true});const video=Buffer.from(mp4.getBuffer().buffer);
 const f=await fixture(t),disabled=await f.upload([['watermarkEnabled','false']],{bytes:video,name:'choice.mp4',mime:'video/mp4'});assert.equal(disabled.status,400,JSON.stringify(json(disabled)));assert.equal(json(disabled).error.code,'WATERMARK_IMAGE_ONLY');assert.equal(f.state.uploads.length,0);
 const enabled=await f.upload([],{bytes:video,name:'choice.mp4',mime:'video/mp4'});assert.equal(enabled.status,201,JSON.stringify(json(enabled)));assert.equal(f.state.uploads[0].watermark_enabled,1);assert.equal(Object.hasOwn(json(enabled).data,'watermarkEnabled'),false);
});

test('自带水印方案图（关闭服务端叠加）的规范原图可公开共享并预热登记，去元数据且源文件保持',async t=>{
 const f=await fixture(t),response=await f.request();
 assert.equal(response.status,200);assert.equal(response.headers['cache-control'],'public, max-age=0, s-maxage=2592000, must-revalidate');assert.equal(response.headers.vary,undefined);assert.equal(response.headers['x-mmj-cache-scope'],'public-source-plan-original');assert.equal(response.headers['x-mmj-media-protection'],'original');assert.equal(response.headers['x-mmj-watermark-version'],undefined);assert.equal(response.headers.etag,'"plan-source-sha256-v2-154-'+hash(response.body)+'"');assert.equal(f.state.renders,0);assert.deepEqual(f.state.registrations,[{mediaId:'154',planId:'17',planVersion:'1',watermarkVersion:'7'}]);
 const metadata=await sharp(response.body).metadata();assert.equal(metadata.width,1600);assert.equal(metadata.height,1000);assert.equal(metadata.exif,undefined);assert.equal(metadata.xmp,undefined);assert.equal(metadata.iptc,undefined);assert.deepEqual(await sharp(response.body).raw().toBuffer(),await sharp(f.input).raw().toBuffer());assert.deepEqual(await readFile(path.join(f.root,key)),f.input);
 const conditional=await f.request(publicPath,{headers:{'If-None-Match':response.headers.etag}});assert.equal(conditional.status,304);assert.equal(conditional.body.length,0);
 for(const headers of [{Cookie:'fixture-admin=1',Authorization:'Bearer synthetic'},{Range:'bytes=0-31'}]){const r=await f.request(publicPath,{headers});if(headers.Range)privateOriginal(r,206);else assert.equal(r.headers['cache-control'],response.headers['cache-control']);}
});

test('自带水印方案图的封面与screen公开共享且生成正确缩略图、后台和设计师读取策略一致',async t=>{
 const f=await fixture(t),base='/api/v1/media/154/content?ownerType=plan&ownerId=17';
 for(const [url,width]of [[base,480],[base+'&size=screen',1280]]){
  const response=await f.request(url);assert.equal(response.status,200);assert.equal(response.headers['cache-control'],'public, max-age=0, s-maxage=2592000, must-revalidate');assert.equal(response.headers.vary,undefined);assert.equal(response.headers['x-mmj-cache-scope'],'public-media-library');assert.equal(response.headers['x-mmj-media-protection'],'original');assert.equal(response.headers.etag,'"media-sha256-v1-154-'+hash(response.body)+'"');const metadata=await sharp(response.body).metadata();assert.equal(metadata.width,width);assert.equal(metadata.exif,undefined);
  for(const headers of [{Cookie:'fixture-admin=1'},{Authorization:'Bearer synthetic'},{Range:'bytes=0-31'}])privateOriginal(await f.request(url,{headers}),headers.Range?206:200);
 }
 for(const [url,width]of [['/api/v1/admin/media/154/preview',1600],['/api/v1/admin/contents/plans/17/media/154/preview',1600],['/api/v1/admin/designer/media/154/preview?draftId=23',1600]]){
  const response=await f.request(url);privateOriginal(response);assert.equal(response.headers['x-mmj-media-protection'],'original');const metadata=await sharp(response.body).metadata();assert.equal(metadata.width,width);assert.equal(metadata.exif,undefined);
 }
 assert.equal(f.state.renders,0);
});

test('关闭水印保持精确方案/引用/设计师范围及独立无水印授权门禁',async t=>{
 const f=await fixture(t),clean='/api/v1/admin/media/154/unwatermarked';privateOriginal(await f.request(clean),403);f.state.grant=true;privateOriginal(await f.request(clean));
 f.state.actor={id:'9',role:'designer',status:'active'};f.state.scope=false;privateOriginal(await f.request('/api/v1/admin/designer/media/154/preview'),404);
 f.state.scope=true;privateOriginal(await f.request('/api/v1/admin/designer/media/154/preview'));
 f.state.reference=false;privateOriginal(await f.request(publicPath),404);f.state.reference=true;f.state.plan='archived';privateOriginal(await f.request(publicPath,{headers:{Cookie:'fixture-admin=1',Authorization:'Bearer fixture'}}),404);
 assert.equal(f.state.registrations.length,0);
});

test('自带水印原图Range维持私有头并隔离ETag，切换叠加水印后隔离ETag且历史字段缺省继续水印共享',async t=>{
 const f=await fixture(t),first=await f.request(),ranged=await f.request(publicPath,{headers:{Range:'bytes=0-31','If-Range':first.headers.etag}});privateOriginal(ranged,206);assert.deepEqual(ranged.body,first.body.subarray(0,32));
 const head=await f.request(publicPath,{method:'HEAD'});assert.equal(head.status,200);assert.equal(head.headers['cache-control'],'public, max-age=0, s-maxage=2592000, must-revalidate');assert.equal(head.headers.etag,first.headers.etag);assert.equal(head.body.length,0);
 f.source.watermark_enabled=1;const marked=await f.request();assert.equal(marked.status,200);assert.equal(marked.headers['x-mmj-media-protection'],'watermarked');assert.equal(marked.headers['x-mmj-cache-scope'],'public-watermarked-plan-original');assert.notEqual(marked.headers.etag,first.headers.etag);assert.notDeepEqual(marked.body,first.body);
 delete f.source.watermark_enabled;const historical=await f.request();assert.equal(historical.headers['x-mmj-media-protection'],'watermarked');assert.deepEqual(historical.body,marked.body);assert.equal(historical.headers['cache-control'],'public, max-age=0, s-maxage=2592000, must-revalidate');
});

test('全局关闭水印保持原有默认媒体语义，逐图原图仍私有且不共享',async t=>{
 const historical=await fixture(t,{choice:1,watermarkEnabled:false}),admin='/api/v1/admin/media/154/preview';
 const legacy=await historical.request(admin);privateOriginal(legacy);assert.equal(legacy.headers['x-mmj-media-protection'],undefined);assert.deepEqual(legacy.body,historical.input);assert.equal(historical.state.renders,0);assert.equal(historical.state.registrations.length,0);
 const disabled=await fixture(t,{choice:0,watermarkEnabled:false}),source=await disabled.request(admin);privateOriginal(source);assert.equal(source.headers['x-mmj-media-protection'],'original');assert.equal((await sharp(source.body).metadata()).exif,undefined);assert.equal(disabled.state.renders,0);assert.equal(disabled.state.registrations.length,0);
});

test('媒体DTO逐图返回选择，缺失字段默认true，视频不附加图片选项',async()=>{
 for(const value of [undefined,null,true,1,'1','false','invalid'])assert.equal(mediaWatermarkEnabled({watermark_enabled:value}),true);
 for(const value of [false,0,'0'])assert.equal(mediaWatermarkEnabled({watermark_enabled:value}),false);
 const rows=[{id:'1',kind:'image',mime_type:'image/png',size_bytes:12,watermark_enabled:0,is_cover:1},{id:'2',kind:'image',mime_type:'image/png',size_bytes:12},{id:'3',kind:'video',mime_type:'video/mp4',size_bytes:12}];
 const dto=await contentMediaDTO({query:async()=>{throw Error('不应重新查询预加载数据');}},'plans','17',true,rows,true,1,{snapshot:async()=>({version:7})});assert.equal(dto.cover.watermarkEnabled,false);assert.deepEqual(dto.media.map(item=>item.watermarkEnabled),[false,true,undefined]);assert.equal(dto.media[0].originalUrl,'/api/v1/media/1/content?ownerType=plan&ownerId=17&size=original&public=1&v=1&wmv=7');
});

test('ESA收集器接受自带水印方案图资格，开启/历史图片指纹与资格保持',async()=>{
 const policy={version:7,templateHash:'a'.repeat(64),fingerprint:'watermark-v7-'+'a'.repeat(64)},base={plan_id:'17',plan_title:'虚构方案',plan_version:1,plan_state:'normal',media_id:'154',storage_key:key,kind:'image',mime_type:'image/png',size_bytes:1200,media_state:'ready',purpose:'business',is_cover:1,owner_type:'plan',owner_id:'17',owner_version:1,owner_state:'normal'};
 async function collect(choice){return (await collectESAResources({watermarkEnabled:true},{transaction:async work=>work({query:async sql=>{assert.match(sql,/f\.watermark_enabled/);return [{...base,...(choice===undefined?{}:{watermark_enabled:choice})}];}})},{watermark:{snapshot:async()=>policy},media:{businessAvailable:async()=>true}},{domain:'esa-fixture.example.com',siteId:'183889904230616'}))[0];}
 const old=await collect(),enabled=await collect(1),disabled=await collect(0);assert.equal(old.eligible,true);assert.equal(enabled.eligible,true);assert.equal(enabled.fingerprint,old.fingerprint);assert.equal(disabled.eligible,true);assert.equal(disabled.reason,null);assert.notEqual(disabled.fingerprint,old.fingerprint);assert.equal(disabled.url,old.url);
});
