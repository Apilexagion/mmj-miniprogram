import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import express from 'express';
import {createAuditLogs} from '../src/audit-logs.js';

const base={id:'50',actor_account_id:'2',actor_name:'测试操作员',action:'accounts.update',target_type:'accounts',target_id:'3',result:'success',request_id:'fixture-request',created_at:new Date('2026-12-09T00:00:00Z')};
async function fixture(t,rows=[base]){
 const queries=[],database={transaction:work=>work({query:async(sql,params)=>{queries.push({sql,params});return sql.startsWith('SELECT COUNT(*)')?[{total:rows.length}]:rows;}})};
 const check=(req,roles)=>{const role=req.get('x-test-role')||'admin';if(!roles.includes(role))throw Object.assign(Error('拒绝'),{status:403});return {role};};
 const auth={requireIdentity:({channel,roles})=>{assert.equal(channel,'web');return(req,_res,next)=>{try{check(req,roles);next();}catch(e){next(e);}};},recheckWeb:async(_tx,req,roles)=>check(req,roles)};
 const app=express();app.use('/api/v1',createAuditLogs({},database,auth));app.use((e,_req,res,_next)=>res.status(e.status||500).json({error:e.code||e.message}));
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
 const request=(query='',role='admin')=>fetch('http://127.0.0.1:'+server.address().port+'/api/v1/admin/audit-logs'+query,{headers:{'x-test-role':role}});
 return {queries,request};
}
test('操作人名称与ID同时返回，保留系统、缺失和空名称日志',async t=>{
 const f=await fixture(t,[base,{...base,id:'49',actor_account_id:null,actor_name:null},{...base,id:'48',actor_name:null},{...base,id:'47',actor_name:''}]);
 const r=await f.request();assert.equal(r.status,200);const {data}=await r.json();assert.equal(data.total,4);assert.deepEqual(data.items.map(x=>[x.actorId,x.actorName]),[['2','测试操作员'],[null,null],['2',null],['2','']]);
 const query=f.queries.at(-1).sql;assert.match(query,/LEFT JOIN accounts a ON a.id=logs.actor_account_id/);assert.match(query,/LIMIT \? OFFSET \?\) AS logs/);assert.match(query,/ORDER BY logs.created_at DESC,logs.id DESC$/);assert.doesNotMatch(query,/login_name|password|\bip\b/);
 assert.deepEqual(Object.keys(data.items[0]).sort(),['id','actorId','actorName','action','targetType','targetId','result','requestId','createdAt'].sort());
});
test('分页和组合筛选继续参数绑定，名称关联不影响总数',async t=>{
 const f=await fixture(t);const r=await f.request('?actorId=2&targetId=3&action=accounts.update&targetType=accounts&result=success&startAt=2026-12-08T00:00:00Z&endAt=2026-12-10T00:00:00Z&page=2&pageSize=20');assert.equal(r.status,200);
 assert.deepEqual(f.queries.at(-1).params.slice(0,5),['2','3','accounts.update','accounts','success']);assert.deepEqual(f.queries.at(-1).params.slice(-2),[20,20]);assert.deepEqual(f.queries[0].params,f.queries[1].params.slice(0,-2));assert.doesNotMatch(f.queries[0].sql,/JOIN/);
});
test('保留管理员门禁与超管专属编号变更投影',async t=>{
 const f=await fixture(t,[{...base,old_code:'123456',new_code:'234567'}]);
 for(const role of ['employee','designer','customer'])assert.equal((await f.request('',role)).status,403);assert.equal(f.queries.length,0);
 await f.request();assert.doesNotMatch(f.queries.at(-1).sql,/JSON_EXTRACT/);
 const r=await f.request('','super_admin');assert.match(f.queries.at(-1).sql,/JSON_EXTRACT/);assert.deepEqual((await r.json()).data.items[0].codeChange,{oldCode:'123456',newCode:'234567'});
});
test('无效筛选及越界页码在读库前拒绝',async t=>{
 const f=await fixture(t);for(const query of ['?actorId=2%27','?page=50002&pageSize=20','?startAt=2026-02-30T00:00:00Z','?actorName=test'])assert.equal((await f.request(query)).status,400);assert.equal(f.queries.length,0);
});
