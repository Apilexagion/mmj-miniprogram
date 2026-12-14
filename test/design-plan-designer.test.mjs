import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {createDesigns} from '../src/designs.js';

async function fixture(t){
  const queries=[];
  const plan={id:7,title:'测试方案',description:'',public_description:'',state:'normal',sort_order:0,version:1,created_at:'2026-12-01 00:00:00.000',updated_at:'2026-12-01 00:00:00.000',designer_name:null,owner_account_id:null,created_by:'1',updated_by:'1'};
  const database={transaction:work=>work({query:async(sql,params)=>{
    queries.push({sql,params});
    if(sql.includes('MIN(sort_order)'))return [{min_order:0}];
    if(sql.startsWith('INSERT INTO design_plans'))return [];
    if(sql.startsWith('INSERT INTO audit_logs'))return [];
    if(sql.includes('CAST(LAST_INSERT_ID()'))return [{id:'7'}];
    if(sql.startsWith('UPDATE design_plans SET'))return [];
    if(sql.startsWith('SELECT * FROM design_plans WHERE id=? FOR UPDATE'))return [plan];
    if(sql.startsWith('SELECT COUNT(*)'))return [{n:0,total:0,materials:0,plans:0,cases:0,home:0}];
    // 其余只读查询（content_tags / media_refs / plan_materials 等）一律空集合。
    return [];
  }})};
  const auth={watermark:null,materialParameters:null,requireIdentity:()=>(_req,_res,next)=>next(),recheckWeb:async()=>({role:'admin'}),recheckWrite:async()=>({role:'admin',id:'1'})};
  const app=express();
  app.use(express.json());
  app.use('/api/v1',createDesigns({materials:{pageMaxSize:100,batchMaxItems:100}},database,auth));
  app.use((error,_req,res,_next)=>res.status(error.status||500).json({error:{code:error.code,message:error.message}}));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  return {queries,create:body=>fetch(base+'/api/v1/admin/contents/plans',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})};
}

test('管理后台创建方案接受 designerName 并写入 designer_name 列',async t=>{
  const f=await fixture(t);
  const response=await f.create({title:'测试方案',description:'说明',designerName:'美美佳设计师'});
  assert.equal(response.status,201,'创建应成功：'+JSON.stringify(await response.json().catch(()=>({}))));
  const update=f.queries.find(item=>item.sql.startsWith('UPDATE design_plans SET'));
  assert.ok(update,'应发出 designer_name 更新');
  assert.ok(update.sql.includes('designer_name=?'),'更新语句应含 designer_name');
  assert.ok(update.params.includes('美美佳设计师'),'更新参数应含署名文本');
});

test('管理后台拒绝超过40字符的设计师署名',async t=>{
  const f=await fixture(t);
  const response=await f.create({title:'测试方案',designerName:'设'.repeat(41)});
  assert.equal(response.status,422);
  const body=await response.json();
  assert.equal(body.error.code,'INVALID_DESIGNER_NAME');
});
