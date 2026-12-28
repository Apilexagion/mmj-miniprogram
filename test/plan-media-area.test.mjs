import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {normalizeDesignPayload,createDesignerWorkflow} from '../src/designer-workflow.js';
import {parseMediaBody} from '../src/media.js';
import {createDesigns} from '../src/designs.js';

test('设计师稿件保留逐图区域标签，且旧载荷序列化保持兼容',()=>{
 const old=normalizeDesignPayload({title:'旧稿',media:[{id:'1',sortOrder:0}]});
 assert.deepEqual(old.media,[{id:'1',sortOrder:0}]);
 assert.equal(JSON.stringify(old).includes('areaTagId'),false);
 const next=normalizeDesignPayload({title:'新稿',media:[{id:'2',sortOrder:10,areaTagId:'5'},{id:'1',sortOrder:0,areaTagId:null}]});
 assert.deepEqual(next.media,[{id:'1',sortOrder:0},{id:'2',sortOrder:10,areaTagId:'5'}]);
 assert.throws(()=>normalizeDesignPayload({title:'错稿',media:[{id:'1',sortOrder:0,areaTagId:'abc'}]}),error=>error.status===400);
 assert.throws(()=>normalizeDesignPayload({title:'错稿',media:[{id:'1',sortOrder:0,other:'x'}]}),error=>error.status===400);
});

test('媒体解析接受区域标签并规范空值',()=>{
 const value={};
 parseMediaBody({media:[{id:'1',sortOrder:0,areaTagId:'5'},{id:'2',sortOrder:10,areaTagId:null}]},value);
 assert.deepEqual(value.media,[{id:'1',sortOrder:0,areaTagId:'5'},{id:'2',sortOrder:10,areaTagId:null}]);
 assert.throws(()=>parseMediaBody({media:[{id:'1',sortOrder:0,areaTagId:'x'}]},{}),error=>error.status===400);
});

async function server(t,database){
 const app=express();
 app.use(express.json());
 app.use('/api/v1',createDesigns({materials:{pageMaxSize:100,batchMaxItems:100}},database,{watermark:null,requireIdentity:()=>(_req,_res,next)=>next()}));
 app.use((error,_req,res,_next)=>res.status(error.status||500).json({error:{code:error.code,message:error.message}}));
 const listener=app.listen(0,'127.0.0.1');await once(listener,'listening');
 t.after(()=>new Promise(resolve=>listener.close(resolve)));
 return 'http://127.0.0.1:'+listener.address().port;
}

test('目录返回全部启用的区域词条供灵感页筛选',async t=>{
 const seen=[];
 const database={query:async sql=>{
  seen.push(sql);
  if(sql.includes("FROM tags WHERE enabled=1 ORDER BY sort_order,id"))return [{id:1,kind:'label',name:'现代'},{id:5,kind:'area',name:'单人间'},{id:6,kind:'area',name:'吧台'}];
  return [];
 }};
 const base=await server(t,database);
 const response=await fetch(base+'/api/v1/catalog?scope=plans'),body=await response.json();
 assert.equal(response.status,200);
 assert.deepEqual(body.data.areas,[{id:'5',kind:'area',name:'单人间'},{id:'6',kind:'area',name:'吧台'}]);
 assert.deepEqual(body.data.tags,[{id:'1',kind:'label',name:'现代'}]);
 assert.ok(seen.every(sql=>!sql.includes('mr.area_tag_id')),'区域目录不再依赖已打标签的图片');
});

test('灵感图片流按区域筛选并返回逐图卡片字段',async t=>{
 const queries=[];
 const database={transaction:async work=>work({query:async(sql,params)=>{
  queries.push({sql,params});
  if(sql.startsWith('SELECT COUNT(*)'))return [{n:1}];
  if(sql.startsWith('SELECT p.id AS plan_id'))return [{plan_id:7,title:'单人间效果图',area:'25',address:'太原',designer_name:'张三',version:3,media_id:11,sort_order:0,area_tag_id:5,area_name:'单人间'}];
  if(sql.includes("t.kind='style'"))return [{plan_id:7,id:2,kind:'style',name:'奶油风'}];
  return [];
 }})};
 const base=await server(t,database);
 const response=await fetch(base+'/api/v1/contents/plan-images?areaId=5&page=1'),body=await response.json();
 assert.equal(response.status,200);
 assert.equal(body.data.total,1);
 const item=body.data.items[0];
 assert.deepEqual(item,{mediaId:'11',planId:'7',planVersion:3,version:3,title:'单人间效果图',area:'25',address:'太原',designerName:'张三',sortOrder:0,areaTag:{id:'5',kind:'area',name:'单人间'},styles:[{id:'2',kind:'style',name:'奶油风'}],url:'/api/v1/media/11/content?ownerType=plan&ownerId=7'});
 const filter=queries.find(q=>q.sql.startsWith('SELECT COUNT(*)'));
 assert.ok(filter.sql.includes('r.area_tag_id=?')&&filter.sql.includes('f.kind=\'image\''),'应按图片区域筛选且仅统计图片');
 assert.equal(filter.params[0],'5');
});

test('公开方案列表按区域筛选：命中含该区域效果图的方案，且仅方案列表支持',async t=>{
 const queries=[];
 const plans=[{id:7,title:'单人间方案',description:'内部介绍',public_description:'公开介绍',state:'normal',sort_order:0,version:1,created_at:'2026-12-01 00:00:00.000',updated_at:'2026-12-01 00:00:00.000',designer_name:'张三',area:'25',address:'太原'}];
 const database={transaction:async work=>work({query:async(sql,params)=>{
  queries.push({sql,params});
  if(sql.startsWith('SELECT COUNT(*)'))return [{n:1}];
  if(sql.startsWith('SELECT c.*'))return plans;
  if(sql.includes('FROM content_tags'))return [];
  if(sql.includes('FROM media_refs'))return [{owner_id:7,id:11,kind:'image',mime_type:'image/jpeg',size_bytes:1,sort_order:0,is_cover:1}];
  return [];
 }})};
 const base=await server(t,database);
 const response=await fetch(base+'/api/v1/contents/plans?areaId=5&page=1&pageSize=20'),body=await response.json();
 assert.equal(response.status,200);
 assert.equal(body.data.total,1);
 assert.deepEqual(body.data.items.map(item=>item.id),['7']);
 assert.equal('areaTag' in body.data.items[0],false,'方案卡片保持原有字段，不拆成逐图卡片');
 const filter=queries.find(q=>q.sql.startsWith('SELECT COUNT(*)'));
 assert.ok(filter.sql.includes('mr.area_tag_id=?')&&filter.sql.includes("mr.plan_id=c.id")&&filter.sql.includes("ar.kind='area'")&&filter.sql.includes("mf.kind='image'"),'按区域筛选应命中方案下带该区域标签的有效效果图');
 assert.ok(filter.params.includes('5'));
 const wrong=await fetch(base+'/api/v1/contents/cases?areaId=5&page=1&pageSize=20');
 assert.equal(wrong.status,400,'案例列表不接受区域筛选参数');
});

test('设计师可创建自定义区域标签并按名称复用',async t=>{
 const queries=[];
 let existing=[];
 const database={transaction:async work=>work({query:async(sql,params)=>{
  queries.push({sql,params});
  if(sql.includes("FROM tags WHERE kind='area' AND name=? FOR UPDATE"))return existing;
  if(sql.includes('COALESCE(MAX(sort_order)'))return [{max_order:100}];
  if(sql.includes('INSERT INTO tags')){existing=[{id:'31',name:params[0],enabled:1}];return {};}
  if(sql.includes('CAST(LAST_INSERT_ID()'))return [{id:'31'}];
  return [];
 }})};
 const app=express();app.use(express.json());
 const auth={requireIdentity:()=>(req,res,next)=>{req.actor={id:'5',role:'designer'};next();},recheckWrite:async()=>({id:'5',role:'designer'}),recheckWeb:async()=>({id:'5',role:'designer'})};
 app.use('/api/v1',createDesignerWorkflow({designerWorkflowEnabled:true},database,auth));
 app.use((error,_req,res,_next)=>res.status(error.status||500).json({error:{code:error.code,message:error.message}}));
 const listener=app.listen(0,'127.0.0.1');await once(listener,'listening');t.after(()=>new Promise(resolve=>listener.close(resolve)));
 const base='http://127.0.0.1:'+listener.address().port;
 const call=name=>fetch(base+'/api/v1/admin/designer/area-tags',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name})});
 const created=await call('  吧台 '),createdBody=await created.json();
 assert.equal(created.status,201);
 assert.deepEqual(createdBody.data,{id:'31',kind:'area',name:'吧台',created:true});
 assert.ok(queries.some(q=>q.sql.includes('INSERT INTO tags')&&q.params[0]==='吧台'&&q.params[1]===110));
 const reused=await call('吧台'),reusedBody=await reused.json();
 assert.equal(reused.status,200);
 assert.deepEqual(reusedBody.data,{id:'31',kind:'area',name:'吧台',created:false});
 const rejected=await call('一'.repeat(21));
 assert.equal(rejected.status,422);
});
