import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import express from 'express';
import sharp from 'sharp';
import {createWatermark} from '../src/watermark.js';
import {builtinWatermark,defaultWatermarkRule,normalizeWatermarkRule,validateWatermarkTemplate,renderWatermarked,watermarkSample} from '../src/watermark-renderer.js';
import {watermarkMigrationStatements,migrateWatermark} from '../src/migrate-watermark.js';
import {verifyApplicationPrivileges,baseTables,submissionUpdates} from '../src/database-security.js';

const hash=b=>createHash('sha256').update(b).digest('hex');
async function fixture(){
 const input=await sharp({create:{width:320,height:200,channels:3,background:'#efefef'}}).png().toBuffer(),template=await builtinWatermark();
 return {input,snapshot:{version:1,rule:defaultWatermarkRule,templateBuffer:template.buffer}};
}
test('水印参数范围：禁止关闭、零透明、远程URL及未知字段',()=>{
 assert.deepEqual(normalizeWatermarkRule({}),defaultWatermarkRule);
 for(const value of [{opacity:0},{opacity:101},{opacity:1.5},{scale:4},{scale:301},{scale:300.5},{position:'outside'},{mode:'none'},{enabled:false},{url:'https://example.invalid/w.png'},{marginX:26},{spacing:201},{rotation:181}])assert.throws(()=>normalizeWatermarkRule(value));
 for(const value of [{opacity:1},{opacity:100},{rotation:-180},{rotation:180},{mode:'tile'}])assert.ok(normalizeWatermarkRule(value));
});
test('模板完整PNG校验：接受可见PNG，拒绝坏图、JPEG、SVG、透明图及超大尺寸',async()=>{
 const template=await builtinWatermark(),accepted=await validateWatermarkTemplate(template.buffer);assert.equal(accepted.width,400);assert.equal(accepted.height,120);assert.equal(accepted.hash,hash(accepted.buffer));
 const transparent=await sharp({create:{width:16,height:16,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).png().toBuffer();
 const tooWide=await sharp({create:{width:16385,height:1,channels:4,background:'#fff'}}).png().toBuffer();
 const jpeg=await sharp(template.buffer).jpeg().toBuffer();
 for(const bad of [Buffer.from('bad'),template.buffer.subarray(0,40),Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),jpeg,transparent,tooWide,Buffer.alloc(2*1024*1024+1)])await assert.rejects(validateWatermarkTemplate(bad));
});
test('所有位置、平铺与旋转均改变实际像素，保持输出格式与尺寸',async()=>{
 const {input,snapshot}=await fixture(),original=await sharp(input).raw().toBuffer();
 for(const position of ['center','top-left','top','top-right','left','right','bottom-left','bottom','bottom-right']){
  const output=await renderWatermarked(input,{mimeType:'image/png',snapshot:{...snapshot,rule:{...snapshot.rule,position}}}),metadata=await sharp(output).metadata();
  assert.equal(metadata.format,'png');assert.equal(metadata.width,320);assert.equal(metadata.height,200);assert.notDeepEqual(await sharp(output).raw().toBuffer(),original);
 }
 for(const rotation of [-180,-45,0,45,180]){
  const output=await renderWatermarked(input,{mimeType:'image/png',snapshot:{...snapshot,rule:{...snapshot.rule,mode:'tile',spacing:200,rotation}}});assert.notDeepEqual(await sharp(output).raw().toBuffer(),original);
 }
});
test('先方向校正/缩放后加水印、去EXIF，edge统一JPEG；极小图仍能合成',async()=>{
 const {snapshot}=await fixture(),oriented=await sharp({create:{width:100,height:200,channels:3,background:'#ccc'}}).jpeg().withMetadata({orientation:6}).toBuffer();
 const output=await renderWatermarked(oriented,{mimeType:'image/jpeg',edge:80,snapshot}),metadata=await sharp(output).metadata();assert.equal(metadata.width,80);assert.equal(metadata.height,40);assert.equal(metadata.format,'jpeg');assert.equal(metadata.exif,undefined);assert.equal(metadata.orientation,undefined);
 const webp=await sharp(oriented).webp().toBuffer();assert.equal((await sharp(await renderWatermarked(webp,{mimeType:'image/webp',snapshot})).metadata()).format,'webp');
 const tiny=await sharp({create:{width:1,height:1,channels:3,background:'#eee'}}).png().toBuffer();assert.equal((await sharp(await renderWatermarked(tiny,{mimeType:'image/png',snapshot})).metadata()).width,1);
 await assert.rejects(renderWatermarked(Buffer.from('坏图'),{mimeType:'image/png',snapshot}));await assert.rejects(renderWatermarked(oriented,{mimeType:'image/gif',snapshot}));await assert.rejects(renderWatermarked(oriented,{mimeType:'image/jpeg',snapshot:null}));
});

const account=(id='2',role='employee',status='active')=>({id,role,status,account_code:'200002',display_name:'虚构员工',login_name:'fixture',must_change_password:0});
function memoryDB(){
 const state={settings:null,grants:new Map(),accounts:new Map([['1',account('1','super_admin')],['2',account()],['3',account('3','customer')],['4',account('4','designer')],['5',account('5','admin')],['6',account('6','employee','disabled')]]),now:new Date('2026-11-30T12:00:00.000Z'),audits:[],unknown:false,transactions:0};
 const clone=value=>value?{...value}:undefined;
 const db={state,async query(sql,params=[]){
  if(sql==='SELECT UTC_TIMESTAMP(3) AS now')return [{now:new Date(state.now)}];
  if(sql.startsWith('SELECT')&&sql.includes('FROM watermark_settings'))return state.settings?[clone(state.settings)]:[];
  if(sql.startsWith('INSERT INTO watermark_settings')){state.settings={id:1,version:params[0],rule:params[1],template_png:params[2],template_sha256:params[3],updated_by:params[4],updated_at:new Date(state.now)};return {affectedRows:1};}
  if(sql.startsWith('UPDATE watermark_settings')){const r=state.settings;if(!r||Number(r.version)!==Number(params.at(-1)))return {affectedRows:0};r.version=params[0];r.rule=params[1];r.updated_by=params[2];if(sql.includes('template_png=?')){r.template_png=params[3];r.template_sha256=params[4];}return {affectedRows:1};}
  if(sql.startsWith('SELECT')&&sql.includes('FROM watermark_grants')){const grant=state.grants.get(String(params[0]));return grant?[clone(grant)]:[];}
  if(sql.startsWith('INSERT INTO watermark_grants')){state.grants.set(params[0],{account_id:params[0],enabled:params[1],starts_at:params[2],ends_at:params[3],version:params[4],created_by:params[5],updated_by:params[6],updated_at:new Date(state.now)});return {affectedRows:1};}
  if(sql.startsWith('UPDATE watermark_grants')){Object.assign(state.grants.get(params[5]),{enabled:params[0],starts_at:params[1],ends_at:params[2],version:params[3],updated_by:params[4],updated_at:new Date(state.now)});return {affectedRows:1};}
  if(sql.startsWith('SELECT COUNT(*)')&&sql.includes('FROM accounts a'))return [{n:4}];
  if(sql.startsWith('SELECT')&&sql.includes('LEFT JOIN watermark_grants'))return [...state.accounts.values()].filter(a=>['employee','admin','designer'].includes(a.role)).map(a=>({...a,...state.grants.get(a.id)}));
  if(sql.startsWith('SELECT')&&sql.includes('FROM accounts WHERE id=?')){const a=state.accounts.get(String(params[0]));return a?[clone(a)]:[];}
  if(sql.startsWith('INSERT INTO audit_logs')){state.audits.push(params);return {affectedRows:1};}
  throw Error('UNEXPECTED_TEST_SQL: '+sql);
 },async transaction(work){state.transactions++;const value=await work(db);if(state.unknown){state.unknown=false;throw Object.assign(Error('虚构提交回执丢失'),{transactionOutcome:'unknown'});}return value;}};
 return db;
}
function fakeAuth(db){
 const recheck=async(_tx,req,roles)=>{const a=db.state.accounts.get(req.testAccountId);if(!a||a.status!=='active')throw Object.assign(Error('登录已失效'),{status:401,code:'UNAUTHORIZED'});if(!roles.includes(a.role))throw Object.assign(Error('无权访问'),{status:403,code:'FORBIDDEN'});return a;};
 return {media:{revoked:[],revokeCleanAccount(id){this.revoked.push(id);}},esaCache:{notifications:0,notify(){this.notifications++;}},requireIdentity:({roles,write})=>async(req,_res,next)=>{req.testAccountId=req.get('x-test-account')||'1';try{const a=await recheck(db,req,roles);if(write&&req.get('x-csrf-token')!=='fixture')throw Object.assign(Error('校验失败'),{status:403,code:'CSRF_DENIED'});req.identity={account:a};next();}catch(e){next(e);}},recheckWeb:recheck,async recheckWrite(tx,req,roles){const a=await recheck(tx,req,roles);if(req.get('x-csrf-token')!=='fixture')throw Object.assign(Error('校验失败'),{status:403,code:'CSRF_DENIED'});return a;}};
}
async function service(t,enabled=true){
 const db=memoryDB(),auth=fakeAuth(db),watermark=createWatermark({watermarkEnabled:enabled},db,auth),app=express();app.use(express.json());app.use((req,res,next)=>{res.locals.requestId='fixture';next();});app.use('/api/v1',watermark.router);app.use((e,_req,res,_next)=>res.status(e.status||500).json({error:{code:e.code||'INTERNAL',message:e.message}}));const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));const base='http://127.0.0.1:'+server.address().port+'/api/v1';
 const request=async(path,options={})=>fetch(base+path,{...options,headers:{'x-test-account':'1','x-csrf-token':'fixture',...options.headers}});return {db,auth,watermark,request};
}
test('清图资格严格起止边界、撤销、禁用与角色，且不缓存资格',async()=>{
 const db=memoryDB(),wm=createWatermark({watermarkEnabled:true},db,fakeAuth(db)),actor=account();
 assert.equal((await wm.cleanAccess(db,actor)).allowed,false);
 db.state.grants.set('2',{enabled:1,starts_at:new Date('2026-11-30T12:00:00Z'),ends_at:new Date('2026-11-30T12:00:01Z'),version:3});
 assert.equal((await wm.cleanAccess(db,actor)).allowed,true);db.state.now=new Date('2026-11-30T12:00:01Z');assert.equal((await wm.cleanAccess(db,actor)).allowed,false);
 db.state.now=new Date('2026-11-30T11:59:59Z');assert.equal((await wm.cleanAccess(db,actor)).allowed,false);db.state.now=new Date('2026-11-30T12:00:00Z');db.state.grants.get('2').enabled=0;assert.equal((await wm.cleanAccess(db,actor)).allowed,false);
 assert.equal((await wm.cleanAccess(db,account('1','super_admin'))).allowed,true);assert.equal((await wm.cleanAccess(db,account('2','super_admin','disabled'))).allowed,false);assert.equal((await wm.cleanAccess(db,account('2','customer'))).allowed,false);assert.equal((await wm.cleanAccess(db,null)).allowed,false);
});
test('默认模板/snapshot与换版隔离，模板hash损坏闭锁',async()=>{
 const db=memoryDB(),wm=createWatermark({watermarkEnabled:true},db,fakeAuth(db)),a=await wm.snapshot(db);assert.equal(a.version,1);assert.equal(a.source,'builtin');
 const next=await validateWatermarkTemplate(await sharp({create:{width:30,height:20,channels:4,background:'#123456'}}).png().toBuffer());db.state.settings={version:2,rule:JSON.stringify({...defaultWatermarkRule,opacity:75}),template_sha256:next.hash,template_png:next.buffer};const b=await wm.snapshot(db);assert.equal(b.version,2);assert.equal(b.rule.opacity,75);assert.notEqual(a.templateHash,b.templateHash);assert.equal(a.rule.opacity,30);
 db.state.settings={...db.state.settings,version:3,template_sha256:'a'.repeat(64)};await assert.rejects(wm.snapshot(db),e=>e.code==='WATERMARK_UNAVAILABLE');
});
test('HTTP：超管专属配置、CSRF/IfMatch、预览不落库、模板上传即应用及坏模板拒绝',async t=>{
 const {db,auth,request}=await service(t);let r=await request('/admin/watermark/settings');assert.equal(r.status,200);assert.equal(r.headers.get('etag'),'"watermark-v1"');assert.equal((await r.json()).data.template.source,'builtin');
 for(const id of ['2','3','4','5'])assert.equal((await request('/admin/watermark/settings',{headers:{'x-test-account':id}})).status,403);
 const save={method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({rule:{opacity:60}})};
 assert.equal((await request('/admin/watermark/settings',save)).status,428);assert.equal((await request('/admin/watermark/settings',{...save,headers:{...save.headers,'x-csrf-token':'bad','if-match':'"watermark-v1"'}})).status,403);
 r=await request('/admin/watermark/settings',{...save,headers:{...save.headers,'if-match':'"watermark-v1"'}});assert.equal(r.status,200);assert.equal((await r.json()).data.version,2);assert.equal(db.state.settings.version,2);assert.equal(auth.esaCache.notifications,1);
 assert.equal((await request('/admin/watermark/settings',{...save,headers:{...save.headers,'if-match':'"watermark-v1"'}})).status,412);assert.equal(auth.esaCache.notifications,1);
 const preview=new FormData();preview.set('rule',JSON.stringify({...defaultWatermarkRule,opacity:90}));r=await request('/admin/watermark/preview',{method:'POST',body:preview});assert.equal(r.status,200);assert.equal((await sharp(Buffer.from(await r.arrayBuffer())).metadata()).format,'jpeg');assert.equal(db.state.settings.version,2);
 const template=await builtinWatermark(),form=new FormData();form.set('file',new Blob([template.buffer],{type:'image/png'}),'watermark.png');r=await request('/admin/watermark/template',{method:'POST',headers:{'if-match':'"watermark-v2"'},body:form});assert.equal(r.status,200);assert.equal((await r.json()).data.version,3);assert.equal(db.state.settings.template_sha256,hash(db.state.settings.template_png));assert.equal(auth.esaCache.notifications,2);
 const bad=new FormData();bad.set('file',new Blob(['bad'],{type:'image/png'}),'fake.png');assert.equal((await request('/admin/watermark/template',{method:'POST',headers:{'if-match':'"watermark-v3"'},body:bad})).status,422);assert.equal(db.state.settings.version,3);assert.equal(auth.esaCache.notifications,2);
 const long=await sharp({create:{width:8000,height:346,channels:4,background:'#ffffff'}}).png().toBuffer(),longForm=()=>{const form=new FormData();form.set('file',new Blob([long],{type:'image/png'}),'long.png');return form;};
 r=await request('/admin/watermark/template',{method:'POST',headers:{'if-match':'"watermark-v3"'},body:longForm()});assert.equal(r.status,200);assert.equal((await r.json()).data.version,4);assert.equal(db.state.settings.version,4);assert.equal(auth.esaCache.notifications,3);
 const stored=await sharp(db.state.settings.template_png).metadata();assert.equal(stored.width,2048);assert.equal(stored.height,89);const storedHash=db.state.settings.template_sha256;assert.equal(storedHash,hash(db.state.settings.template_png));
 const tooWide=new FormData();tooWide.set('file',new Blob([await sharp({create:{width:16385,height:1,channels:4,background:'#fff'}}).png().toBuffer()],{type:'image/png'}),'too-wide.png');r=await request('/admin/watermark/template',{method:'POST',headers:{'if-match':'"watermark-v4"'},body:tooWide});assert.equal(r.status,422);assert.equal((await r.json()).error.code,'WATERMARK_TEMPLATE_DIMENSIONS');assert.equal(db.state.settings.version,4);assert.equal(db.state.settings.template_sha256,storedHash);
 assert.equal((await request('/admin/watermark/template',{method:'POST',headers:{'if-match':'"watermark-v3"'},body:longForm()})).status,412);assert.equal(db.state.settings.version,4);assert.equal(db.state.settings.template_sha256,storedHash);
 assert.ok(db.state.audits.every(row=>!JSON.stringify(row).includes('虚构员工')));
});
test('HTTP：自由位置/文字设置仍受版本门禁，layout预览只返透明层并保持鉴权/CSRF/有界上传',async t=>{
 const {db,request}=await service(t),rule={...defaultWatermarkRule,type:'text',text:'美美佳\n效果图',textSize:8,textColor:'#a13bcd',textBold:true,textItalic:true,position:'custom',x:12.34,y:98.76};
 let r=await request('/admin/watermark/settings',{method:'PUT',headers:{'content-type':'application/json','if-match':'"watermark-v1"'},body:JSON.stringify({rule})});assert.equal(r.status,200);
 const saved=(await r.json()).data;assert.equal(saved.version,2);assert.equal(saved.rule.type,'text');assert.equal(saved.rule.textColor,'#A13BCD');assert.equal(saved.rule.x,12.34);assert.equal(saved.rule.y,98.76);
 const initial=JSON.stringify(db.state.settings),auditCount=db.state.audits.length;
 for(const text of ['\uFE0F','\u034F','一\u2028二\u2029三\u2028四']){
  r=await request('/admin/watermark/settings',{method:'PUT',headers:{'content-type':'application/json','if-match':'"watermark-v2"'},body:JSON.stringify({rule:{...rule,text}})});assert.equal(r.status,422);assert.equal(JSON.stringify(db.state.settings),initial);assert.equal(db.state.audits.length,auditCount);
 }
 const preview=(output='layout',overrides={})=>{const body=new FormData();body.set('rule',JSON.stringify(rule));if(output!==null)body.set('output',output);for(const [key,value]of Object.entries(overrides))body.set(key,value);return body;};
 r=await request('/admin/watermark/preview',{method:'POST',body:preview()});assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/^application\/json/);
 const layout=(await r.json()).data;assert.deepEqual(Object.keys(layout).sort(),['width','height','markWidth','markHeight','left','top','pngBase64'].sort());assert.equal(layout.width,1200);assert.equal(layout.height,800);
 assert.equal(layout.left,Math.round((layout.width-layout.markWidth)*rule.x/100));assert.equal(layout.top,Math.round((layout.height-layout.markHeight)*rule.y/100));
 const layer=await sharp(Buffer.from(layout.pngBase64,'base64')).metadata();assert.equal(layer.format,'png');assert.equal(layer.hasAlpha,true);assert.equal(layer.width,layout.markWidth);assert.equal(layer.height,layout.markHeight);
 for(const output of [null,'jpeg']){r=await request('/admin/watermark/preview',{method:'POST',body:preview(output)});assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/^image\/jpeg/);assert.equal((await sharp(Buffer.from(await r.arrayBuffer())).metadata()).format,'jpeg');}
 const sample=await sharp({create:{width:2400,height:1500,channels:3,background:'#ddd'}}).png().toBuffer(),full=preview();full.set('sample',new Blob([sample],{type:'image/png'}),'fixture.png');r=await request('/admin/watermark/preview',{method:'POST',body:full});assert.equal(r.status,200);const resized=(await r.json()).data;assert.equal(resized.width,1280);assert.equal(resized.height,800);
 for(const output of ['png','svg','','LAYOUT'])assert.equal((await request('/admin/watermark/preview',{method:'POST',body:preview(output)})).status,400);
 assert.equal((await request('/admin/watermark/preview',{method:'POST',body:preview(),headers:{'x-test-account':'2'}})).status,403);
 assert.equal((await request('/admin/watermark/preview',{method:'POST',body:preview(),headers:{'x-csrf-token':'bad'}})).status,403);
 assert.equal((await request('/admin/watermark/preview',{method:'POST',body:preview('layout',{other:'1'})})).status,400);
 const duplicate=preview();duplicate.append('output','jpeg');assert.equal((await request('/admin/watermark/preview',{method:'POST',body:duplicate})).status,400);
 const bad=preview();bad.set('sample',new Blob(['<svg/>'],{type:'image/svg+xml'}),'fixture.svg');assert.equal((await request('/admin/watermark/preview',{method:'POST',body:bad})).status,422);
 const broken=preview();broken.set('rule','{');assert.equal((await request('/admin/watermark/preview',{method:'POST',body:broken})).status,400);
 assert.equal(JSON.stringify(db.state.settings),initial);assert.equal(db.state.audits.length,auditCount);
});
test('HTTP：员工授予/修改/撤销的版本门禁及撤流，只给有效内部员工',async t=>{
 const {db,auth,request}=await service(t);let r=await request('/admin/watermark/grants/2');assert.equal(r.status,200);let item=(await r.json()).data;assert.equal(item.version,0);assert.equal(item.enabled,false);assert.equal(item.startsAt,null);assert.equal(item.etag,'"watermark-grant-2-v0"');assert.equal(item.account.id,'2');
 const body={enabled:true,startsAt:'2026-11-30T20:00:00+08:00',endsAt:'2026-12-01T00:00:00+08:00'},put=(accountId,etag,value=body)=>request('/admin/watermark/grants/'+accountId,{method:'PUT',headers:{'content-type':'application/json','if-match':etag},body:JSON.stringify(value)});
 r=await put('2',item.etag);assert.equal(r.status,200);item=(await r.json()).data;assert.equal(item.version,1);assert.equal(item.startsAt,'2026-11-30T12:00:00.000Z');assert.deepEqual(auth.media.revoked,['2']);
 assert.equal((await put('2','"watermark-grant-2-v0"')).status,412);assert.equal((await put('3','"watermark-grant-3-v0"')).status,404);assert.equal((await put('1','"watermark-grant-1-v0"')).status,404);assert.equal((await put('6','"watermark-grant-6-v0"')).status,422);
 assert.equal((await put('2',item.etag,{...body,endsAt:body.startsAt})).status,422);assert.equal((await put('2',item.etag,{...body,startsAt:'2026-11-30 12:00:00'})).status,422);
 assert.equal((await put('2',item.etag,{...body,startsAt:'2027-02-30T12:00:00Z',endsAt:'2027-03-05T12:00:00Z'})).status,422);
 r=await request('/admin/watermark/access',{headers:{'x-test-account':'2'}});assert.equal((await r.json()).data.allowed,true);
 r=await put('2',item.etag,{enabled:false,startsAt:null,endsAt:null});assert.equal(r.status,200);assert.equal((await r.json()).data.version,2);assert.deepEqual(auth.media.revoked,['2','2']);r=await request('/admin/watermark/access',{headers:{'x-test-account':'2'}});assert.equal((await r.json()).data.allowed,false);
 assert.equal((await request('/admin/watermark/grants')).status,200);assert.equal(db.state.grants.size,1);
 db.state.unknown=true;const unknown=await put('2','"watermark-grant-2-v2"',{enabled:false,startsAt:null,endsAt:null});assert.equal(unknown.status,503);assert.deepEqual(auth.media.revoked,['2','2','2']);
});
test('HTTP：提交回执未知不盲重试，返回要求重新读取；feature关闭拒绝配置且清图资格为false',async t=>{
 const {db,auth,request}=await service(t);db.state.unknown=true;const r=await request('/admin/watermark/settings',{method:'PUT',headers:{'content-type':'application/json','if-match':'"watermark-v1"'},body:JSON.stringify({rule:{opacity:70}})});assert.equal(r.status,503);assert.equal((await r.json()).error.code,'WATERMARK_WRITE_UNKNOWN');assert.equal(db.state.transactions,1);assert.equal(db.state.settings.version,2);assert.equal(auth.esaCache.notifications,0);
 const disabled=await service(t,false);assert.equal((await disabled.request('/admin/watermark/settings')).status,503);const access=await disabled.request('/admin/watermark/access');assert.equal(access.status,200);assert.equal((await access.json()).data.allowed,false);assert.equal(await disabled.watermark.snapshot(disabled.db),null);
});
test('010迁移仅新增两个独立表，阻止维护确认缺失或非项目目标',async()=>{
 const sql=await readFile(new URL('../db/migrations/010_watermark.sql',import.meta.url));assert.equal(watermarkMigrationStatements(sql).length,2);assert.throws(()=>watermarkMigrationStatements(Buffer.from(sql+'; DROP TABLE accounts')));
 await assert.rejects(migrateWatermark({db:{query:async()=> 'mmj_watermark_123456abcdef'},apply:true}),/MAINTENANCE_REQUIRED/);await assert.rejects(migrateWatermark({db:{query:async()=> 'other_company'}}),/TARGET_NOT_ALLOWED/);
});
test('数据库权限：水印feature精确要求SELECT/INSERT/UPDATE，拒绝DELETE及grantable',async()=>{
 const desired=Object.fromEntries(baseTables.map(t=>[t,['SELECT','INSERT','UPDATE','DELETE']]));Object.assign(desired,{customer_design_access:['SELECT','INSERT','UPDATE'],audit_logs:['SELECT','INSERT'],design_plan_drafts:['SELECT','INSERT','UPDATE'],design_plan_submissions:['SELECT','INSERT'],design_plan_work_refs:['SELECT','INSERT','DELETE']});
 let rows=Object.entries(desired).flatMap(([TABLE_NAME,rights])=>rights.map(PRIVILEGE_TYPE=>({TABLE_NAME,PRIVILEGE_TYPE,TABLE_SCHEMA:'fixture',IS_GRANTABLE:'NO'})));
 const columns=submissionUpdates.map(COLUMN_NAME=>({TABLE_NAME:'design_plan_submissions',COLUMN_NAME,PRIVILEGE_TYPE:'UPDATE',TABLE_SCHEMA:'fixture',IS_GRANTABLE:'NO'}));
 const checksum=hash(await readFile(new URL('../db/migrations/013_media_watermark.sql',import.meta.url)));
 const db={query:async sql=>{
  if(sql==="SELECT status,filename,checksum FROM schema_migrations WHERE version='013'")return [{status:'applied',filename:'013_media_watermark.sql',checksum}];
  if(sql.includes('FROM information_schema.COLUMNS'))return [{COLUMN_TYPE:'tinyint(1)',IS_NULLABLE:'NO',COLUMN_DEFAULT:'1',EXTRA:''}];
  if(sql.includes('FROM information_schema.TABLE_CONSTRAINTS'))return [{CHECK_CLAUSE:'(`watermark_enabled` in (0,1))',ENFORCED:'YES'}];
  return sql.includes('USER_PRIVILEGES')||sql.includes('SCHEMA_PRIVILEGES')?[]:sql.includes('TABLE_PRIVILEGES')?rows:sql.includes('COLUMN_PRIVILEGES')?columns:sql.includes('DATABASE()')?[{name:'fixture',activeRole:'NONE'}]:assert.fail(sql);
 }};
 await verifyApplicationPrivileges(db);await assert.rejects(verifyApplicationPrivileges(db,{watermarkEnabled:true}),e=>e.code==='APP_PRIVILEGES_MISSING');
 rows.push(...['watermark_settings','watermark_grants'].flatMap(TABLE_NAME=>['SELECT','INSERT','UPDATE'].map(PRIVILEGE_TYPE=>({TABLE_NAME,PRIVILEGE_TYPE,TABLE_SCHEMA:'fixture',IS_GRANTABLE:'NO'}))));assert.equal((await verifyApplicationPrivileges(db,{watermarkEnabled:true})).水印权限要求,true);
 rows.push({TABLE_NAME:'watermark_grants',PRIVILEGE_TYPE:'DELETE',TABLE_SCHEMA:'fixture',IS_GRANTABLE:'NO'});await assert.rejects(verifyApplicationPrivileges(db,{watermarkEnabled:true}),e=>e.code==='APP_TABLE_PRIVILEGES');
});
