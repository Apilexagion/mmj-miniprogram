import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {createDesigns} from '../src/designs.js';

async function fixture(t){
  const queries=[];
  const plans=[
    {id:1,title:'旧方案',description:'',public_description:'',state:'normal',sort_order:0,version:1,created_at:'2026-12-01 00:00:00.000',updated_at:'2026-12-01 00:00:00.000'},
    {id:2,title:'新方案',description:'',public_description:'',state:'normal',sort_order:0,version:1,created_at:'2026-12-02 00:00:00.000',updated_at:'2026-12-02 00:00:00.000'}
  ];
  const database={transaction:work=>work({query:async(sql,params)=>{
    queries.push({sql,params});
    if(sql.startsWith('SELECT COUNT(*)'))return [{n:2}];
    if(sql.startsWith('SELECT c.*'))return sql.includes('latest.latest_image_at DESC')?[plans[1],plans[0]]:[plans[0],plans[1]];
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

test('灵感公开方案默认按效果图上传时间倒序，稳定分页不受手动排序影响',async t=>{
  const f=await fixture(t);
  const response=await f.request();
  assert.equal(response.status,200);
  const body=await response.json();
  assert.deepEqual(body.data.items.map(item=>item.id),['2','1']);
  const rowQuery=f.queries.find(item=>item.sql.startsWith('SELECT c.*'));
  assert.match(rowQuery.sql,/latest\.latest_image_at DESC,c\.created_at DESC,c\.id DESC/);
  assert.match(rowQuery.sql,/MAX\(f\.created_at\)/);
});
