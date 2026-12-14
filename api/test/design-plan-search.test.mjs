import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {createDesigns} from '../src/designs.js';

async function fixture(t){
  const queries=[];
  const plans=[{id:1,title:'腾龙电竞 生龙国际店',description:'山西腾龙电竞 生龙国际店',public_description:'山西腾龙电竞',state:'normal',sort_order:0,version:1,created_at:'2026-12-01 00:00:00.000',updated_at:'2026-12-01 00:00:00.000',designer_name:'张三',area:'120㎡',address:'山西省太原市'}];
  const database={transaction:work=>work({query:async(sql,params)=>{
    queries.push({sql,params});
    if(sql.startsWith('SELECT COUNT(*)'))return [{n:1}];
    if(sql.startsWith('SELECT c.*'))return plans;
    if(sql.includes('FROM content_tags'))return [];
    if(sql.includes('FROM media_refs'))return [{owner_id:1,id:1,kind:'image',mime_type:'image/jpeg',size_bytes:1,sort_order:0,is_cover:1}];
    throw new Error('未预期查询：'+sql);
  }})};
  const auth={watermark:null,materialParameters:null,requireIdentity:()=>(_req,_res,next)=>next(),recheckWeb:async()=>({role:'admin'})};
  const app=express();
  app.use('/api/v1',createDesigns({materials:{pageMaxSize:100,batchMaxItems:100}},database,auth));
  app.use((error,_req,res,_next)=>res.status(error.status||500).json({error:error.code||error.message}));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {queries,request:()=>fetch('http://127.0.0.1:'+server.address().port+'/api/v1/contents/plans?page=1&pageSize=20&q='+encodeURIComponent('山西'))};
}

test('公开方案搜索覆盖标题、公开简介、地址、面积、设计师、标签与关联材料',async t=>{
  const f=await fixture(t);
  const response=await f.request();
  assert.equal(response.status,200);
  const body=await response.json();
  assert.deepEqual(body.data.items.map(item=>item.id),['1']);
  const query=f.queries.find(item=>item.sql.startsWith('SELECT c.*'));
  for(const field of ['c.title','c.public_description','c.address','c.area','c.designer_name','st.name','sm.title'])assert.ok(query.sql.includes(field),'缺少搜索字段 '+field);
  assert.ok(!query.sql.includes('c.description LIKE'),'公开搜索不能检索内部完整介绍');
  const hits=query.params.filter(value=>value==='%山西%').length;
  assert.equal(hits,7);
});
