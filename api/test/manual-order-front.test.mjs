// 批量置顶接口的契约测试：不接触生产库，用内存行集验证重排/幂等/校验。
// 与 src/manual-order.js 的 PUT /admin/order/:kind/front 逻辑保持同步。
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

// 复刻 manual-order.js 中的关键纯函数与置顶算法，确保契约一致。
const stamp=rows=>'"order-'+createHash('sha256').update(JSON.stringify(rows)).digest('hex')+'"';
const ordered=rows=>[...rows].sort((a,b)=>a.sort_order-b.sort_order||(BigInt(a.id)<BigInt(b.id)?-1:1));
const isId=v=>typeof v==='string'&&/^[1-9]\d{0,19}$/.test(v)&&BigInt(v)<=18446744073709551615n;

function front(all,targets){
  if(!Array.isArray(targets)||targets.length<1||targets.length>100)throw {code:'INVALID_INPUT'};
  if(!targets.every(isId))throw {code:'INVALID_INPUT'};
  if(new Set(targets).size!==targets.length)throw {code:'INVALID_INPUT'};
  const want=new Set(targets),picked=all.filter(r=>want.has(String(r.id))),skipped=targets.length-picked.length;
  // all 包含管理员可见的全部非删除方案（含设计师归属）；仅已删除等非展示项不在其中。
  if(!picked.length)throw {code:'NO_SORTABLE_ITEMS'};
  if(picked.every((r,i)=>r===all[i]))return {all,changed:0,skipped};
  const next=[...picked,...all.filter(r=>!want.has(String(r.id)))];let changed=0;
  for(let n=0;n<next.length;n++){const r=next[n];if(Number(r.sort_order)===n)continue;changed++;r.sort_order=n;}
  return {all:ordered(next),changed,skipped};
}

const seed=()=>ordered([
  {id:'1',title:'A',sort_order:0,version:1},
  {id:'2',title:'B',sort_order:1,version:1},
  {id:'3',title:'C',sort_order:2,version:1,owner_account_id:'99'},
  {id:'4',title:'D',sort_order:3,version:1},
  {id:'5',title:'E',sort_order:4,version:1}
]);

test('批量置顶：把分散选中项按当前相对顺序移到最前并规范化槽位',()=>{
  const r=front(seed(),['3','5']);
  assert.deepEqual(r.all.map(x=>x.id),['3','5','1','2','4']);
  assert.deepEqual(r.all.map(x=>Number(x.sort_order)),[0,1,2,3,4]);
  assert.equal(r.changed,5);
});

test('批量置顶：选中项已在最前连续位置时幂等，不产生写入',()=>{
  const r=front(seed(),['1','2']);
  assert.deepEqual(r.all.map(x=>x.id),['1','2','3','4','5']);
  assert.equal(r.changed,0);
  assert.equal(r.all.every(x=>Number(x.sort_order)===[0,1,2,3,4][Number(x.id)-1]),true);
});

test('批量置顶：单项不在最前时置顶，其余保持相对顺序',()=>{
  const r=front(seed(),['4']);
  assert.deepEqual(r.all.map(x=>x.id),['4','1','2','3','5']);
  assert.deepEqual(r.all.map(x=>Number(x.sort_order)),[0,1,2,3,4]);
  // id=5 原本就在槽位4，无需写入；其余4行槽位变化。
  assert.equal(r.changed,4);
});

test('批量置顶：设计师归属方案可被管理员正常置顶，不受发布者限制',()=>{
  const r=front(seed(),['3']);
  assert.equal(seed().find(x=>x.id==='3').owner_account_id,'99');
  assert.deepEqual(r.all.map(x=>x.id),['3','1','2','4','5']);
  assert.deepEqual(r.all.map(x=>Number(x.sort_order)),[0,1,2,3,4]);
  assert.equal(r.changed,3);
  assert.equal(r.skipped,0);
});

test('批量置顶：全选时保持原顺序且幂等',()=>{
  const r=front(seed(),['1','2','3','4','5']);
  assert.deepEqual(r.all.map(x=>x.id),['1','2','3','4','5']);
  assert.equal(r.changed,0);
});

test('批量置顶：拒绝空数组、非ID、重复、超100项',()=>{
  assert.throws(()=>front(seed(),[]),{code:'INVALID_INPUT'});
  assert.throws(()=>front(seed(),['abc']),{code:'INVALID_INPUT'});
  assert.throws(()=>front(seed(),['2','2']),{code:'INVALID_INPUT'});
  assert.throws(()=>front(seed(),Array.from({length:101},(_,i)=>String(i+1))),{code:'INVALID_INPUT'});
});

test('批量置顶：混入已删除等非展示ID时跳过并在最前插入可排序项',()=>{
  const r=front(seed(),['3','900']);
  assert.deepEqual(r.all.map(x=>x.id),['3','1','2','4','5']);
  assert.deepEqual(r.all.map(x=>Number(x.sort_order)),[0,1,2,3,4]);
  assert.equal(r.changed,3);
  assert.equal(r.skipped,1);
});

test('批量置顶：非展示ID与已在最前的项混合时保持幂等并返回跳过数',()=>{
  const rows=seed(),before=stamp(rows),r=front(rows,['1','2','900']);
  assert.deepEqual(r.all.map(x=>x.id),['1','2','3','4','5']);
  assert.equal(r.changed,0);
  assert.equal(r.skipped,1);
  assert.equal(stamp(rows),before);
});

test('批量置顶：全部ID均为非展示项时明确报错，不修改原数据',()=>{
  const rows=seed(),before=stamp(rows);
  assert.throws(()=>front(rows,['900','901']),{code:'NO_SORTABLE_ITEMS'});
  assert.equal(stamp(rows),before);
});

test('ETag：内容变化后摘要必须变化（并发保护有效）',()=>{
  const rows=seed(),before=stamp(rows);
  front(rows,['5']);
  assert.notEqual(stamp(rows),before);
});
