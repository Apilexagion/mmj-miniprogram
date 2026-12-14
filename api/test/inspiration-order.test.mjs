import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {createDesigns} from '../src/designs.js';

async function fixture(t){
  const queries=[];
  // sort_order 手工排序；“新方案”排序值为0应排在“旧方案”(1)之前。
  const plans=[
    {id:1,title:'旧方案',description:'',public_description:'',state:'normal',sort_order:1,version:1,created_at:'2026-12-01 00:00:00.000',updated_at:'2026-12-01 00:00:00.000'},
    {id:2,title:'新方案',description:'',public_description:'',state:'normal',sort_order:0,version:1,created_at:'2026-12-02 00:00:00.000',updated_at:'2026-12-02 00:00:00.000'}
  ];
  const database={transaction:work=>work({query:async(sql,params)=>{
    queries.push({sql,params});
    if(sql.startsWith('SELECT COUNT(*)'))return [{n:2}];
    if(sql.startsWith('SELECT c.*'))return [plans[1],plans[0]];
    if(sql.includes('FROM content_tags'))return [];
    if(sql.includes('FROM media_refs'))return plans.map(row=>({owner_id:row.id,id:row.id,kind:'image',mime_type:'image/jpeg',size_bytes:1,sort_order:0,is_cover:1}));
    throw new Error('未预期查询：'+sql);
  }})};
  const auth={watermark:null,materialParameters:null,requireIdentity:()=> (_req,_res,next)=>next(),recheckWeb:async()=>({role:'admin'})};
  const app=express();
  app.use('/api/v1',createDesigns({materials:{pageMaxSize:100,batchMaxItems:100}},database,auth));
  app.use((error,_req,res,_next)=>res.status(error.status||500).json({error:error.code||error.message}));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {queries,request:()=>fetch('http://127.0.0.1:'+server.address().port+'/api/v1/contents/plans?page=1&pageSize=20')};
}

test('公开方案与后台统一按手动 sort_order 排序，后台调整即时跟随',async t=>{
  const f=await fixture(t);
  const response=await f.request();
  assert.equal(response.status,200);
  const body=await response.json();
  assert.deepEqual(body.data.items.map(item=>item.id),['2','1']);
  const rowQuery=f.queries.find(item=>item.sql.startsWith('SELECT c.*'));
  assert.match(rowQuery.sql,/ORDER BY c\.sort_order,c\.id/);
  assert.ok(!rowQuery.sql.includes('latest_image_at'),'公开排序不应再依赖最新上传时间子查询');
});
