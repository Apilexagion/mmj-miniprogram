import test from 'node:test';
import assert from 'node:assert/strict';
import {zipSync,strToU8} from 'fflate';
import {materialParameterDefinitions as definitions,materialParameterHeaders,defaultMaterialVisibleKeys,normalizeMaterialParameters,normalizeMaterialVisibleKeys,publicMaterialParameters} from '../src/material-parameter-definitions.js';
import {createMaterialParameters} from '../src/material-parameters.js';
import {parseExcel,excelHeaders} from '../src/excel-parser.js';
import {readFile} from 'node:fs/promises';
import {materialParameterMigrationStatements} from '../src/migrate-material-parameters.js';

test('参数白名单严格规范0、小数、文本编码与false，拒绝未知/对象/指数/过长/总预算',()=>{
 assert.equal(definitions.length,30);
 assert.deepEqual(normalizeMaterialParameters({code:'000012',price:'000.0000',sourceStock:'0012.340000',enableMOQ:'false',series:null,model:' '}),{code:'000012',price:'0',sourceStock:'12.34',enableMOQ:'false'});
 for(const bad of [{price:0},{price:'1e3'},{price:'-1'},{price:'.5'},{price:'1.0000001'},{skuCount:'1.5'},{code:'x'.repeat(301)},{unknown:'x'},['x'],null,{skuUnits:{a:1}},JSON.parse('{"__proto__":"x"}')])assert.throws(()=>normalizeMaterialParameters(bad));
 assert.throws(()=>normalizeMaterialParameters({skuUnits:'界'.repeat(4000),sourceExtra:'界'.repeat(4000)}),/16KB/);
 assert.deepEqual(normalizeMaterialParameters({skuCount:'0001'}),{skuCount:'1'});
});
test('公开投影只返回全局选择的非空字段，敏感默认关闭且可由设置明确公开',()=>{
 const parameters=normalizeMaterialParameters({code:'A001',price:'0',sourceProductId:'99',priceUnit:'片',enableMOQ:'false'});
 const publicRows=publicMaterialParameters(parameters,defaultMaterialVisibleKeys);
 assert.deepEqual(publicRows.map(x=>x.key),['code','priceUnit']);assert.ok(!JSON.stringify(publicRows).includes('sourceProductId'));
 assert.deepEqual(publicMaterialParameters(parameters,['price']),[{key:'price',label:'参考单价',value:'0',unit:''}]);
 assert.deepEqual(normalizeMaterialVisibleKeys(['price','code']),['code','price']);
 for(const keys of [['code','code'],['unknown'],null])assert.throws(()=>normalizeMaterialVisibleKeys(keys));
});
test('参数批量预取只做一条values和一条settings查询，每请求重新读取全局设置',async()=>{
 let reads=0,visible=['code'];const auth={requireIdentity:()=>()=>{}};
 const service=createMaterialParameters({materialParametersEnabled:true},{},auth);
 const tx={query:async(sql,args)=>{reads++;if(sql.startsWith('SELECT material_id'))return args[0].map(id=>({material_id:id,schema_version:1,parameters:{code:'A'+id,price:'0'}}));if(sql.startsWith('SELECT version'))return [{version:2,visible_keys:visible}];throw Error(sql);}};
 await service.load(tx,['1','2','3']);for(const id of ['1','2','3'])assert.deepEqual((await service.dto(tx,id)).publicParameters.map(x=>x.key),['code']);assert.equal(reads,2);
 assert.deepEqual((await service.dto(tx,'1',true)).parameters,{code:'A1',price:'0'});
 visible=['price'];const fresh={query:tx.query};assert.deepEqual((await service.dto(fresh,'1')).publicParameters.map(x=>x.key),['price']);assert.equal(reads,4);
 const disabled=createMaterialParameters({}, {}, auth),forbidden={query:async()=>{throw Error('关闭功能不得查询参数表');}};assert.throws(()=>disabled.normalize({price:'0'}),e=>e.status===503);assert.deepEqual(await disabled.dto(forbidden,'1'),{publicParameters:[]});assert.deepEqual(await disabled.dto(forbidden,'1',true),{parameters:{}});await disabled.load(forbidden,['1']);assert.equal(await disabled.save(forbidden,'1',{},{}),false);await assert.rejects(()=>disabled.save(forbidden,'1',{price:'0'},{}),e=>e.status===503);
});

const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const column=n=>{let s='';for(n++;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;};
const sheet=rows=>'<worksheet><sheetData>'+rows.map((row,r)=>'<row r="'+(r+1)+'">'+row.map((v,c)=>'<c r="'+column(c)+(r+1)+'" t="inlineStr"><is><t>'+escape(v)+'</t></is></c>').join('')+'</row>').join('')+'</sheetData></worksheet>';
function workbook({paramRows,mainRows=[['A001','', '瓷砖','','','','','']],extraXML,plans=false,extraSheets=''}={}){
 const main=sheet([excelHeaders[plans?'plans':'materials'],...mainRows]);
 const files={'xl/workbook.xml':'<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="导入数据" sheetId="1" r:id="r1"/>'+(paramRows?'<sheet name="材料参数" sheetId="2" r:id="r2"/>':'')+extraSheets+'</sheets></workbook>','xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>','xl/worksheets/sheet1.xml':main};
 if(paramRows)files['xl/worksheets/sheet2.xml']=extraXML??sheet(paramRows);
 return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k,v])=>[k,strToU8(v)]))));
}
const parameterRow=(name,parameters={})=>[name,...definitions.map(d=>parameters[d.key]??'')];
test('材料可选参数sheet正确按title关联，保留零与false，旧表与plans不改变',()=>{
 const rows=parseExcel(workbook({paramRows:[materialParameterHeaders,parameterRow('A001',{code:'0001',price:'0.000',enableMOQ:'false'})]}),'materials');
 assert.deepEqual(rows[0].parameters,{code:'0001',price:'0',enableMOQ:'false'});
 assert.equal(parseExcel(workbook(),'materials')[0].parameters,undefined);
 const plans=parseExcel(workbook({plans:true,mainRows:[['空间A','','','','','','']],paramRows:[['任意表头'],['任意内容']]}),'plans');assert.equal(plans[0].parameters,undefined);
});
test('参数sheet拒绝未知列、重复记录、孤儿、公式、同名主行和非法参数',()=>{
 for(const paramRows of [
  [[...materialParameterHeaders,'未知字段'],parameterRow('A001')],
  [materialParameterHeaders,parameterRow('A001'),parameterRow('A001')],
  [materialParameterHeaders,parameterRow('orphan')],
  [materialParameterHeaders,parameterRow('A001',{price:'NaN'})]
 ])assert.throws(()=>parseExcel(workbook({paramRows}),'materials'));
 const paramRows=[materialParameterHeaders,parameterRow('A001')];
 assert.throws(()=>parseExcel(workbook({paramRows,mainRows:[['A001'],['A001']]}),'materials'),/同名/);
 const xml=sheet(paramRows).replace('<c r="A2" t="inlineStr">','<c r="A2" t="inlineStr"><f>1+1</f>');
 assert.throws(()=>parseExcel(workbook({paramRows,extraXML:xml}),'materials'),/公式/);
});
test('012迁移严格只允许两张CREATE，不允许额外写操作或改名',async()=>{
 const bytes=await readFile(new URL('../db/migrations/012_material_parameters.sql',import.meta.url));assert.equal(materialParameterMigrationStatements(bytes).length,2);
 for(const source of [bytes+'\nDROP TABLE materials;',bytes+'\nUPDATE accounts SET status=1;',bytes.toString().replace('CREATE TABLE material_parameter_values','CREATE TABLE other')])assert.throws(()=>materialParameterMigrationStatements(Buffer.from(source)),/MIGRATION_SQL_REJECTED/);
});
