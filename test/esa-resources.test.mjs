import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {collectESAResources,normalizeESAUrl} from '../src/esa-resources.js';
import {contentMediaDTO} from '../src/media.js';

// 这些测试调用真实提取器，SQL替身只提供业务元数据，不代表正式数据库或ESA联调。
const domain='esa-fixture.example.com',settings={siteId:'183889904230616',domain};
const policy={version:7,templateHash:'a'.repeat(64),fingerprint:'watermark-v7-'+'a'.repeat(64)};
const config={watermarkEnabled:true};
const row=(values={})=>({plan_id:'17',plan_title:'虚构已发布方案',plan_version:3,plan_state:'normal',media_id:'101',storage_key:'11111111-1111-4111-8111-111111111111.jpg',kind:'image',mime_type:'image/jpeg',size_bytes:1200,media_state:'ready',purpose:'business',is_cover:1,owner_type:'plan',owner_id:'17',owner_version:3,owner_state:'normal',...values});
function fixture(direct=[row()],linked=[],options={}){
 const queries=[],checks=[];
 const tx={query:async(sql,args)=>{queries.push({sql,args});return sql.includes('JOIN plan_materials pm')?linked:direct;}};
 const db={transaction:async work=>work(tx)};
 const auth={watermark:{snapshot:async received=>{assert.equal(received,tx);if(options.snapshotError)throw Error('虚构水印存储故障');return options.policy??policy;}},media:{businessAvailable:async file=>{checks.push(file);if(options.fileError)throw Error('虚构文件故障');return options.fileAvailable!==false;}}};
 return {db,auth,queries,checks};
}
const collect=(f,options={},cfg=config)=>collectESAResources(cfg,f.db,f.auth,settings,options);

test('ESA预热URL规范化仅接受公开方案原图且保留水印版本查询键',()=>{
 const path='/api/v1/media/101/content?wmv=7&v=3&public=1&size=original&ownerId=17&ownerType=plan';
 assert.equal(normalizeESAUrl('https://ESA-FIXTURE.EXAMPLE.COM'+path,domain),'https://'+domain+'/api/v1/media/101/content?ownerType=plan&ownerId=17&size=original&public=1&v=3&wmv=7');
 const invalid=[
  'http://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2',
  'https://'+domain+'.evil.example/api/v1/media/1/content?ownerType=plan&ownerId=2',
  'https://sub.'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2',
  'https://user@'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2',
  'https://'+domain+':443/api/v1/media/1/content?ownerType=plan&ownerId=2',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2#x',
  'https://'+domain+'/api/v1/admin/media/1/unwatermarked?ownerType=plan&ownerId=2',
  'https://'+domain+'/api/v1/me/avatar?ownerType=plan&ownerId=2',
  'https://'+domain+'/api/v1/media/1/content?ownerType=material&ownerId=2&size=original',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2&size=screen',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2&size=original&public=1&v=3',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2&AccessKeySecret=x',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2&ownerId=3',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2&size=original&public=1&v=3&wmv=4294967296',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2&size=original&public=1&v=3',
  'https://'+domain+'/api/v1/media/18446744073709551616/content?ownerType=plan&ownerId=2',
  'https://'+domain+'/api/v1/media/01/content?ownerType=plan&ownerId=2',
  'https://'+domain+'/api/v1/media/%31/content?ownerType=plan&ownerId=2',
  'https://'+domain+'/api/v1/media/%2531/content?ownerType=plan&ownerId=2',
  'https://'+domain+'/api/v1/media/%ZZ/content?ownerType=plan&ownerId=2',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=%32',
  'https://'+domain+'/api/v1/other/../media/1/content?ownerType=plan&ownerId=2',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2&',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&&ownerId=2',
  'https://'+domain+'/api/v1/media/1/content?ownerType=case&ownerId=2',
 ];
 for(const value of invalid)assert.throws(()=>normalizeESAUrl(value,domain),{code:'ESA_URL_INVALID'});
 for(const bad of ['http://'+domain,'https://'+domain+':443','https://'+domain+'/x','127.0.0.1','localhost',domain+'.',domain+'@evil.example'])assert.throws(()=>normalizeESAUrl('https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2',bad),{code:'ESA_URL_INVALID'});
});

test('公开方案图片仅生成与小程序原图请求一致的计划及水印版本URL',async()=>{
 const f=fixture([row(),row({media_id:'102',is_cover:0})]);
 const result=await collect(f,{planId:'17'});
 assert.equal(result.length,2);assert.equal(new Set(result.map(x=>x.url)).size,2);
 assert.deepEqual(result.map(x=>x.url),['https://'+domain+'/api/v1/media/101/content?ownerType=plan&ownerId=17&size=original&public=1&v=3&wmv=7','https://'+domain+'/api/v1/media/102/content?ownerType=plan&ownerId=17&size=original&public=1&v=3&wmv=7']);
 for(const item of result){assert.equal(item.variant,'original');assert.equal(item.eligible,true);assert.equal(item.reason,null);assert.equal(item.bytes,1200);assert.equal(item.planVersion,3);assert.equal(item.watermarkVersion,7);assert.equal(item.id,createHash('sha256').update(item.url).digest('hex'));assert.match(item.fingerprint,/^[a-f0-9]{64}$/);assert.ok(item.url.includes('ownerType=plan&ownerId=17&size=original&public=1&v=3&wmv=7'));}
 assert.equal(f.checks.length,2);assert.equal(f.queries.length,1);
 const query=f.queries[0];assert.deepEqual(query.args,[]);assert.match(query.sql,/p\.state='normal'/);assert.match(query.sql,/r\.is_cover=1/);assert.match(query.sql,/f\.purpose='business'/);assert.match(query.sql,/f\.state='ready'/);
});
test('公开DTO与预热清单共用同一个规范URL合同而非各自拼接',async()=>{
 const rows=[row(),row({media_id:'102',is_cover:0})],f=fixture(rows),resources=await collect(f);
 const dto=await contentMediaDTO({query:async()=>{throw Error('使用已加载媒体时不应再查SQL');}},'plans','17',true,rows.map(r=>({id:r.media_id,kind:r.kind,mime_type:r.mime_type,size_bytes:r.size_bytes,sort_order:0,is_cover:r.is_cover})),true,3,{snapshot:async()=>policy});
 assert.deepEqual(dto.media.map(item=>'https://'+domain+item.originalUrl),resources.map(resource=>resource.url));
});

test('材料、封面预览、screen及视频不会被误列为共享原图预热目标',async()=>{
 const f=fixture([row({media_id:'201',kind:'video',mime_type:'video/mp4',is_cover:0,storage_key:'video.mp4',size_bytes:10000})],[row({media_id:'301',owner_type:'material',owner_id:'33',owner_version:8,is_cover:1})]);
 const result=await collect(f);
 assert.deepEqual(result,[]);assert.equal(f.queries.length,1);assert.ok(f.queries.every(q=>!q.sql.includes('JOIN plan_materials pm')));
});

test('SQL过滤外再防御排除非公开、非业务、坏格式、坏归属和越界媒体',async()=>{
 const bad=[{plan_state:'archived'},{plan_state:'deleted'},{owner_state:'archived'},{media_state:'deleted'},{purpose:'avatar'},{purpose:'unclassified'},{owner_id:'18'},{owner_type:'draft'},{kind:'document',mime_type:'application/pdf'},{mime_type:'image/svg+xml'},{size_bytes:15000001},{media_id:'0'},{plan_version:0},{storage_key:'../private.jpg'}];
 const result=await collect(fixture(bad.map(values=>row(values))));assert.deepEqual(result,[]);
 assert.deepEqual(await collect(fixture(),{planId:'18'}),[]);
 await assert.rejects(collect(fixture(),{planId:'0'}),{code:'ESA_PLAN_INVALID'});
 await assert.rejects(collectESAResources(config,fixture().db,fixture().auth,{domain}),{code:'ESA_SITE_REQUIRED'});
});

test('水印关闭、缺失或读取失败均使图片失败闭锁，文件不可用不能预热',async()=>{
 for(const options of [{snapshotError:true},{policy:{...policy,fingerprint:'错误指纹'}},{policy:{...policy,version:0}}]){
  const result=await collect(fixture(undefined,[],options));assert.equal(result.length,0);
 }
 const missing=fixture();delete missing.auth.watermark;assert.equal((await collect(missing)).length,0);
 const disabled=await collect(fixture(),{},{});assert.equal(disabled.length,0);
 for(const options of [{fileAvailable:false},{fileError:true}])assert.ok((await collect(fixture(undefined,[],options))).every(x=>!x.eligible&&x.reason==='MEDIA_FILE_UNAVAILABLE'));
});

test('实际文件检查可选、重复行按精确URL稳定去重且方案过滤一致',async()=>{
 const duplicate=row(),f=fixture([duplicate,{...duplicate}]);
 const result=await collect(f);assert.equal(result.length,1);assert.equal(f.checks.length,1);assert.ok(result.every(x=>x.planIds.length===1&&x.planIds[0]==='17'));
 const targeted=await collect(f,{planId:'17'});assert.deepEqual(targeted,result);
 const noCheck=fixture();delete noCheck.auth.media.businessAvailable;assert.ok((await collect(noCheck)).every(x=>x.eligible));
});

test('源文件、水印、封面及方案版本均参与增量指纹而不暴露存储键',async()=>{
 const first=(await collect(fixture()))[0];
 for(const patch of [{storage_key:'other.jpg'},{size_bytes:1201},{is_cover:0},{plan_version:4}]){
  const next=(await collect(fixture([row(patch)])))[0];assert.notEqual(first.fingerprint,next.fingerprint);
 }
 const changedPolicy={version:8,templateHash:'b'.repeat(64),fingerprint:'watermark-v8-'+'b'.repeat(64)};
 assert.notEqual(first.fingerprint,(await collect(fixture(undefined,[],{policy:changedPolicy})))[0].fingerprint);
 assert.ok(!JSON.stringify(first).includes('storage_key'));assert.ok(!JSON.stringify(first).includes('11111111-1111'));
 assert.equal(first.fingerprint,(await collect(fixture()))[0].fingerprint);
});
