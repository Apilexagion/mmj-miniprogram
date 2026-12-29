import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {collectESAResources,normalizeESAUrl} from '../src/esa-resources.js';
import {contentMediaDTO} from '../src/media.js';

// 这些测试调用真实提取器，SQL替身只提供业务元数据，不代表正式数据库或ESA联调。
const domain='esa-fixture.example.com',settings={siteId:'183889904230616',domain};
const policy={version:7,templateHash:'a'.repeat(64),fingerprint:'watermark-v7-'+'a'.repeat(64)};
const config={watermarkEnabled:true};
const row=(values={})=>({plan_id:'17',plan_title:'虚构已发布方案',plan_version:3,plan_state:'normal',media_id:'101',storage_key:'11111111-1111-4111-8111-111111111111.jpg',kind:'image',mime_type:'image/jpeg',size_bytes:1200,media_state:'ready',purpose:'business',watermark_enabled:1,is_cover:1,owner_type:'plan',owner_id:'17',owner_version:3,owner_state:'normal',owner_title:'虚构已发布方案',...values});
const materialRow=(values={})=>row({owner_type:'material',owner_id:'33',owner_version:8,owner_state:'normal',owner_title:'虚构材料',plan_id:undefined,plan_title:undefined,plan_version:undefined,plan_state:undefined,media_id:'301',storage_key:'22222222-2222-4222-8222-222222222222.jpg',is_cover:1,...values});
const caseRow=(values={})=>row({owner_type:'case',owner_id:'44',owner_version:5,owner_state:'normal',owner_title:'虚构案例',plan_id:undefined,plan_title:undefined,plan_version:undefined,plan_state:undefined,media_id:'401',storage_key:'33333333-3333-4333-8333-333333333333.jpg',is_cover:1,...values});
const homeRow=(values={})=>row({owner_type:'home',owner_id:'55',owner_version:1,owner_state:'normal',owner_title:'虚构首页',plan_id:undefined,plan_title:undefined,plan_version:undefined,plan_state:undefined,media_id:'501',storage_key:'44444444-4444-4444-8444-444444444444.jpg',linked_material_id:null,linked_material_state:null,linked_plan_id:null,linked_plan_state:null,linked_case_id:null,linked_case_state:null,...values});
function fixture({plans=[row()],materials=[],cases=[],home=[]}={},options={}){
 const queries=[],checks=[];
 const tx={query:async(sql,args)=>{queries.push({sql,args});
  if(sql.includes('FROM design_plans p'))return plans;
  if(sql.includes('FROM materials m'))return materials;
  if(sql.includes('FROM renovation_cases c'))return cases;
  if(sql.includes('FROM home_items h'))return home;
  throw Error('未识别查询：'+sql);
 }};
 const db={transaction:async work=>work(tx)};
 const auth={watermark:{snapshot:async received=>{assert.equal(received,tx);if(options.snapshotError)throw Error('虚构水印存储故障');return options.policy===undefined?policy:options.policy;}},media:{businessAvailable:async file=>{checks.push(file);if(options.fileError)throw Error('虚构文件故障');return options.fileAvailable!==false;}}};
 return {db,auth,queries,checks};
}
const collect=(f,options={},cfg=config)=>collectESAResources(cfg,f.db,f.auth,settings,options);
const byVariant=(list,variant)=>list.filter(x=>x.variant===variant);

test('ESA地址规范化接受方案公开原图与媒体库规范公开地址并拒绝别名',()=>{
 const base='https://esa-fixture.example.com';
 assert.equal(normalizeESAUrl(base+'/api/v1/media/101/content?wmv=7&v=3&public=1&size=original&ownerId=17&ownerType=plan',domain),'https://'+domain+'/api/v1/media/101/content?ownerType=plan&ownerId=17&size=original&public=1&v=3&wmv=7');
 assert.equal(normalizeESAUrl(base+'/api/v1/media/301/content?ownerType=material&ownerId=33',domain),base+'/api/v1/media/301/content?ownerType=material&ownerId=33');
 assert.equal(normalizeESAUrl(base+'/api/v1/media/301/content?size=screen&ownerId=33&ownerType=material',domain),base+'/api/v1/media/301/content?ownerType=material&ownerId=33&size=screen');
 assert.equal(normalizeESAUrl(base+'/api/v1/media/401/content?ownerType=case&ownerId=44&size=screen',domain),base+'/api/v1/media/401/content?ownerType=case&ownerId=44&size=screen');
 assert.equal(normalizeESAUrl(base+'/api/v1/media/501/content?ownerType=home&ownerId=55',domain),base+'/api/v1/media/501/content?ownerType=home&ownerId=55');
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
  'https://'+domain+'/api/v1/media/1/content?ownerType=material&ownerId=2&size=original&public=1&v=3&wmv=7',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2&size=screen&public=1',
  'https://'+domain+'/api/v1/media/1/content?ownerType=home&ownerId=2&size=screen',
  'https://'+domain+'/api/v1/media/1/content?ownerType=material&ownerId=2&v=3',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2&size=original&public=1&v=3',
  'https://'+domain+'/api/v1/media/1/content?ownerType=unknown&ownerId=2',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2&ownerId=3',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2&AccessKeySecret=x',
  'https://'+domain+'/api/v1/media/1/content?ownerType=plan&ownerId=2&size=original&public=1&v=3&wmv=4294967296',
  'https://'+domain+'/api/v1/media/18446744073709551616/content?ownerType=plan&ownerId=2',
  'https://'+domain+'/api/v1/media/01/content?ownerType=plan&ownerId=2',
  'https://'+domain+'/api/v1/media/%31/content?ownerType=material&ownerId=2',
  'https://'+domain+'/api/v1/media/%2531/content?ownerType=material&ownerId=2',
  'https://'+domain+'/api/v1/media/%ZZ/content?ownerType=material&ownerId=2',
  'https://'+domain+'/api/v1/media/1/content?ownerType=material&ownerId=%32',
  'https://'+domain+'/api/v1/other/../media/1/content?ownerType=material&ownerId=2',
  'https://'+domain+'/api/v1/media/1/content?ownerType=material&ownerId=2&',
  'https://'+domain+'/api/v1/media/1/content?ownerType=material&&ownerId=2',
 ];
 for(const value of invalid)assert.throws(()=>normalizeESAUrl(value,domain),{code:'ESA_URL_INVALID'},value);
 for(const bad of ['http://'+domain,'https://'+domain+':443','https://'+domain+'/x','127.0.0.1','localhost',domain+'.',domain+'@evil.example'])assert.throws(()=>normalizeESAUrl('https://'+domain+'/api/v1/media/1/content?ownerType=material&ownerId=2',bad),{code:'ESA_URL_INVALID'});
});

test('公开方案生成版本化原图与小程序实际使用的screen/封面地址',async()=>{
 const f=fixture({plans:[row(),row({media_id:'102',is_cover:0})]});
 const result=await collect(f),original=byVariant(result,'original'),screen=byVariant(result,'screen'),cover=byVariant(result,'cover');
 assert.equal(result.length,5);assert.equal(new Set(result.map(x=>x.url)).size,5);
 assert.deepEqual(original.map(x=>x.url),['https://'+domain+'/api/v1/media/101/content?ownerType=plan&ownerId=17&size=original&public=1&v=3&wmv=7','https://'+domain+'/api/v1/media/102/content?ownerType=plan&ownerId=17&size=original&public=1&v=3&wmv=7']);
 assert.deepEqual(screen.map(x=>x.url),['https://'+domain+'/api/v1/media/101/content?ownerType=plan&ownerId=17&size=screen','https://'+domain+'/api/v1/media/102/content?ownerType=plan&ownerId=17&size=screen']);
 assert.deepEqual(cover.map(x=>x.url),['https://'+domain+'/api/v1/media/101/content?ownerType=plan&ownerId=17']);
 for(const item of original){assert.equal(item.eligible,true);assert.equal(item.reason,null);assert.equal(item.bytes,1200);assert.equal(item.planVersion,3);assert.equal(item.watermarkVersion,7);assert.equal(item.ownerType,'plan');assert.equal(item.ownerId,'17');assert.equal(item.planId,'17');assert.deepEqual(item.planIds,['17']);assert.equal(item.id,createHash('sha256').update(item.url).digest('hex'));assert.match(item.fingerprint,/^[a-f0-9]{64}$/);}
 for(const item of [...screen,...cover]){assert.equal(item.eligible,true);assert.equal(item.watermarkVersion,7);assert.equal(item.planVersion,3);}
 assert.equal(f.checks.length,2);assert.equal(f.queries.length,4);
 const sql=f.queries.map(q=>q.sql).join('\n');assert.match(sql,/p\.state='normal'/);assert.match(sql,/r\.is_cover=1/);assert.match(sql,/f\.purpose='business'/);assert.match(sql,/f\.state='ready'/);assert.match(sql,/NOT EXISTS\(SELECT 1 FROM media_refs pr/);
});

test('材料、案例、首页与视频纳入媒体库自动缓存并生成匿名公开URL',async()=>{
 const f=fixture({plans:[],materials:[materialRow()],cases:[caseRow()],home:[homeRow()]});
 const result=await collect(f),material=result.filter(x=>x.ownerType==='material'),cases=result.filter(x=>x.ownerType==='case'),home=result.filter(x=>x.ownerType==='home');
 assert.equal(result.length,5);
 assert.deepEqual(material.map(x=>[x.variant,x.url]),[['full','https://'+domain+'/api/v1/media/301/content?ownerType=material&ownerId=33'],['screen','https://'+domain+'/api/v1/media/301/content?ownerType=material&ownerId=33&size=screen']]);
 assert.deepEqual(cases.map(x=>[x.variant,x.url]),[['full','https://'+domain+'/api/v1/media/401/content?ownerType=case&ownerId=44'],['screen','https://'+domain+'/api/v1/media/401/content?ownerType=case&ownerId=44&size=screen']]);
 assert.deepEqual(home.map(x=>[x.variant,x.url]),[['full','https://'+domain+'/api/v1/media/501/content?ownerType=home&ownerId=55']]);
 for(const item of result){assert.equal(item.eligible,true);assert.equal(item.reason,null);assert.equal(item.watermarkVersion,7);assert.equal(item.planId,item.ownerType==='plan'?'17':'0');assert.deepEqual(item.planIds,item.ownerType==='plan'?['17']:[]);}
 assert.equal(byVariant(result,'original').length,0);
});

test('视频按原始mp4直出缓存且无需水印版本',async()=>{
 const f=fixture({plans:[row({media_id:'201',kind:'video',mime_type:'video/mp4',is_cover:0,storage_key:'55555555-5555-4555-8555-555555555555.mp4',size_bytes:10000})],materials:[materialRow({media_id:'202',kind:'video',mime_type:'video/mp4',storage_key:'66666666-6666-4666-8666-666666666666.mp4',size_bytes:20000})]});
 const result=await collect(f);
 assert.deepEqual(result.map(x=>[x.ownerType,x.variant,x.kind,x.url]),[['material','video','video','https://'+domain+'/api/v1/media/202/content?ownerType=material&ownerId=33'],['plan','video','video','https://'+domain+'/api/v1/media/201/content?ownerType=plan&ownerId=17']]);
 for(const item of result){assert.equal(item.watermarkVersion,null);assert.equal(item.eligible,true);}
});

test('公开DTO与预热清单共用同一个规范原图URL合同而非各自拼接',async()=>{
 const rows=[row(),row({media_id:'102',is_cover:0})],f=fixture({plans:rows}),resources=byVariant(await collect(f),'original');
 const dto=await contentMediaDTO({query:async()=>{throw Error('使用已加载媒体时不应再查SQL');}},'plans','17',true,rows.map(r=>({id:r.media_id,kind:r.kind,mime_type:r.mime_type,size_bytes:r.size_bytes,sort_order:0,is_cover:r.is_cover})),true,3,{snapshot:async()=>policy});
 assert.deepEqual(dto.media.map(item=>'https://'+domain+item.originalUrl),resources.map(resource=>resource.url));
});

test('SQL过滤外再防御排除非公开、非业务、坏格式、坏归属和越界媒体',async()=>{
 const badPlan=[row({plan_state:'archived'}),row({plan_state:'deleted'}),row({owner_state:'archived'}),row({media_state:'deleted'}),row({purpose:'avatar'}),row({purpose:'unclassified'}),row({owner_id:'18'}),row({owner_type:'draft'}),row({kind:'document',mime_type:'application/pdf'}),row({mime_type:'image/svg+xml'}),row({size_bytes:15000001}),row({media_id:'0'}),row({plan_version:0}),row({storage_key:'../private.jpg'})];
 assert.deepEqual(await collect(fixture({plans:badPlan})),[]);
 const badLibrary=[materialRow({owner_state:'archived'}),materialRow({media_state:'deleted'}),materialRow({purpose:'avatar'}),materialRow({mime_type:'image/gif'}),materialRow({size_bytes:15000001}),caseRow({owner_version:0}),homeRow({linked_material_id:'9',linked_material_state:'deleted'}),homeRow({linked_plan_id:'3',linked_plan_state:'archived'}),homeRow({linked_case_id:'4',linked_case_state:'deleted'})];
 assert.deepEqual(await collect(fixture({plans:[],materials:badLibrary.slice(0,5),cases:badLibrary.slice(5,6),home:badLibrary.slice(6,9)})),[]);
 assert.deepEqual(await collect(fixture(),{planId:'18'}),[]);
 await assert.rejects(collect(fixture(),{planId:'0'}),{code:'ESA_PLAN_INVALID'});
 await assert.rejects(collectESAResources(config,fixture().db,fixture().auth,{domain}),{code:'ESA_SITE_REQUIRED'});
 assert.deepEqual(await collect(fixture({plans:[],home:[homeRow({linked_material_id:'9',linked_material_state:'normal',linked_plan_id:'3',linked_plan_state:'normal'})]})).then(x=>x.map(r=>r.url)),['https://'+domain+'/api/v1/media/501/content?ownerType=home&ownerId=55']);
});

test('水印关闭、缺失或读取失败均使图片失败闭锁，文件不可用不能预热',async()=>{
 for(const options of [{snapshotError:true},{policy:{...policy,fingerprint:'错误指纹'}},{policy:{...policy,version:0}}]){
  assert.deepEqual(await collect(fixture(undefined,options)),[]);
 }
 assert.deepEqual(await collect(fixture({materials:[materialRow()]},{policy:null})),[]);
 const missing=fixture();delete missing.auth.watermark;assert.deepEqual(await collect(missing),[]);
 const disabled=await collect(fixture(),{},{});assert.deepEqual(disabled,[]);
 const noWatermark=await collect(fixture({plans:[row({watermark_enabled:0})]}));
 assert.ok(noWatermark.length>0&&noWatermark.every(x=>!x.eligible&&x.reason==='MEDIA_WATERMARK_DISABLED'));
 for(const options of [{fileAvailable:false},{fileError:true}])assert.ok((await collect(fixture(undefined,options))).every(x=>!x.eligible&&x.reason==='MEDIA_FILE_UNAVAILABLE'));
});

test('实际文件检查可选、重复行按精确URL稳定去重且方案过滤只查方案',async()=>{
 const duplicate=row(),f=fixture({plans:[duplicate,{...duplicate}]});
 const result=await collect(f);assert.equal(result.length,3);assert.equal(f.checks.length,1);assert.ok(byVariant(result,'original').every(x=>x.planIds.length===1&&x.planIds[0]==='17'));
 const before=f.checks.length;await collect(f);assert.equal(f.checks.length,before,'30秒内复用同一文件可用性检查结果');
 const f2=fixture({plans:[row()],materials:[materialRow()]});const targeted=await collect(f2,{planId:'17'});assert.equal(f2.queries.length,1);assert.ok(targeted.every(x=>x.ownerType==='plan'));
 const noCheck=fixture();delete noCheck.auth.media.businessAvailable;assert.ok((await collect(noCheck)).every(x=>x.eligible));
});

test('稳定URL指纹不随归属版本变化，源文件与水印变化才触发重新预热',async()=>{
 const first=await collect(fixture({plans:[row()],materials:[materialRow()]})),screen=byVariant(first,'screen').find(x=>x.ownerType==='plan'),material=first.find(x=>x.ownerType==='material'&&x.variant==='full'),original=byVariant(first,'original')[0];
 const next=await collect(fixture({plans:[row({plan_version:4,owner_version:4})],materials:[materialRow({owner_version:9,owner_title:'改标题'})]}));
 assert.notEqual(original.fingerprint,byVariant(next,'original')[0].fingerprint,'版本化原图地址与指纹随方案版本更新');
 assert.equal(screen.fingerprint,byVariant(next,'screen').find(x=>x.ownerType==='plan').fingerprint,'方案编辑不重复失效稳定缩略图');
 assert.equal(material.fingerprint,next.find(x=>x.ownerType==='material'&&x.variant==='full').fingerprint,'材料编辑不重复失效稳定图片');
 for(const patch of [{storage_key:'other.jpg'},{size_bytes:1201}]){
  const changed=await collect(fixture({plans:[row()],materials:[materialRow(patch)]}));
  assert.notEqual(material.fingerprint,changed.find(x=>x.ownerType==='material'&&x.variant==='full').fingerprint);
 }
 const changedPolicy={version:8,templateHash:'b'.repeat(64),fingerprint:'watermark-v8-'+'b'.repeat(64)};
 const policyChanged=await collect(fixture({plans:[row()]},{policy:changedPolicy}));
 assert.notEqual(original.fingerprint,byVariant(policyChanged,'original')[0].fingerprint);
 assert.notEqual(screen.fingerprint,byVariant(policyChanged,'screen')[0].fingerprint);
 assert.ok(!JSON.stringify(first).includes('11111111-1111'));
 assert.equal(original.fingerprint,byVariant(await collect(fixture()),'original')[0].fingerprint);
});
