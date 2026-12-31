// 标签排序接口契约：按标签类型（label/scene/style/area）独立读取与重排，互不影响其他分类。
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {createManualOrder} from '../src/manual-order.js';

async function fixture(t){
  const rows=[
    {id:1,name:'区域A',kind:'area',sort_order:100,updated_at:'2026-12-01'},
    {id:2,name:'区域B',kind:'area',sort_order:200,updated_at:'2026-12-01'},
    {id:3,name:'区域C',kind:'area',sort_order:300,updated_at:'2026-12-01'},
    {id:4,name:'标签A',kind:'label',sort_order:0,updated_at:'2026-12-01'},
    {id:5,name:'标签B',kind:'label',sort_order:1,updated_at:'2026-12-01'}
  ];
  const audits=[],queries=[];
  const tx={query:async(sql,params=[])=>{
    queries.push({sql,params});
    if(sql.startsWith('SELECT id,name,sort_order,updated_at FROM tags')){
      const kind=sql.includes('kind=?')?params[0]:null;
      return rows.filter(r=>kind===null||r.kind===kind).map(r=>({...r}));
    }
    if(sql.startsWith('UPDATE tags SET sort_order=?')){
      const [sortOrder,id]=params,row=rows.find(r=>String(r.id)===String(id));
      if(row)row.sort_order=sortOrder;
      return {affectedRows:1};
    }
    if(sql.startsWith('INSERT INTO audit_logs')){audits.push({sql,params});return {affectedRows:1};}
    throw new Error('未预期查询：'+sql);
  }};
  const database={transaction:work=>work(tx)};
  const auth={requireIdentity:()=> (_req,_res,next)=>next(),recheckWeb:async()=>({id:'1',role:'admin'}),recheckWrite:async()=>({id:'1',role:'admin'})};
  const app=express();
  app.use(express.json());
  app.use((req,res,next)=>{res.locals.requestId='test-request';next();});
  app.use('/api/v1',createManualOrder({materials:{pageMaxSize:100,batchMaxItems:100}},database,auth));
  app.use((error,_req,res,_next)=>res.status(error.status||500).json({error:{code:error.code||error.message,message:error.message}}));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {rows,audits,queries,url:'http://127.0.0.1:'+server.address().port+'/api/v1/admin/order/tags'};
}

test('标签排序：必须指定类型，未指定或非法类型返回400',async t=>{
  const f=await fixture(t);
  for(const query of ['','?kind=unknown']){
    const res=await fetch(f.url+query);
    assert.equal(res.status,400);
    const body=await res.json();
    assert.equal(body.error.code,'INVALID_INPUT');
  }
});

test('标签排序：按类型独立读取列表，其他分类不混入',async t=>{
  const f=await fixture(t);
  const res=await fetch(f.url+'?kind=area');
  assert.equal(res.status,200);
  const body=await res.json();
  assert.deepEqual(body.data.items.map(item=>item.id),['1','2','3']);
  assert.deepEqual(body.data.items.map(item=>item.position),[1,2,3]);
  const labelRes=await fetch(f.url+'?kind=label');
  const labelBody=await labelRes.json();
  assert.deepEqual(labelBody.data.items.map(item=>item.id),['4','5']);
});

test('标签排序：批量置顶与单项移动只重排当前类型，其他类型顺序不变',async t=>{
  const f=await fixture(t);
  const first=await fetch(f.url+'?kind=area'),etag=first.headers.get('etag');
  assert.match(etag,/^"order-[0-9a-f]{64}"$/);
  const front=await fetch(f.url+'/front?kind=area',{method:'PUT',headers:{'content-type':'application/json','if-match':etag},body:JSON.stringify({ids:['3']})});
  assert.equal(front.status,200);
  const frontBody=await front.json();
  assert.deepEqual(frontBody.data.items.map(item=>item.id),['3','1','2']);
  assert.deepEqual(f.rows.filter(r=>r.kind==='area').sort((a,b)=>a.sort_order-b.sort_order).map(r=>r.id),[3,1,2]);
  // 其他分类的 sort_order 不受影响
  assert.deepEqual(f.rows.filter(r=>r.kind==='label').map(r=>[r.id,r.sort_order]),[[4,0],[5,1]]);

  const move=await fetch(f.url+'?kind=area',{method:'PUT',headers:{'content-type':'application/json','if-match':front.headers.get('etag')},body:JSON.stringify({id:'1',position:3})});
  assert.equal(move.status,200);
  const moveBody=await move.json();
  assert.deepEqual(moveBody.data.items.map(item=>item.id),['3','2','1']);
  assert.equal(f.audits.length,2);
  assert.equal(f.audits[1].params[1],'order.move');
});
