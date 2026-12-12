import {Router} from 'express';
import {W,M,createContentTools,failure,keys,own,mapped} from './content-common.js';
import {materialParameterDefinitions,defaultMaterialVisibleKeys,normalizeMaterialParameters,normalizeMaterialVisibleKeys,publicMaterialParameters} from './material-parameter-definitions.js';
export const materialParameterTables=Object.freeze(['material_parameter_values','material_parameter_settings']);
export const materialParameterRights=Object.freeze(Object.fromEntries(materialParameterTables.map(t=>[t,['SELECT','INSERT','UPDATE']])));
const parse=value=>typeof value==='string'?JSON.parse(value):value;
const stamp=version=>'"material-parameters-v'+version+'"';
const unavailable=()=>failure(503,'MATERIAL_PARAMETERS_DISABLED','材料参数尚未完成迁移或启用');
const bad=error=>error.code==='INVALID_MATERIAL_PARAMETERS'?failure(422,error.code,error.message):error;
export function createMaterialParameters(config,database,auth){
 const enabled=config.materialParametersEnabled===true,router=Router(),{guard,ok,audit}=createContentTools(config,database,auth),cache=new WeakMap();
 function context(tx){if(!cache.has(tx))cache.set(tx,{values:new Map()});return cache.get(tx);}
 async function settings(tx,lock=false){
  if(!enabled)return {version:1,visibleKeys:[]};
  const ctx=context(tx);if(!lock&&ctx.settings)return ctx.settings;
  const [row]=await tx.query('SELECT version,visible_keys FROM material_parameter_settings WHERE id=1'+(lock?' FOR UPDATE':''));
  let visibleKeys;try{visibleKeys=row?normalizeMaterialVisibleKeys(parse(row.visible_keys)):[...defaultMaterialVisibleKeys];}catch{throw failure(503,'MATERIAL_PARAMETERS_UNAVAILABLE','材料展示设置不可读取');}
  const version=row?Number(row.version):1;if(!Number.isInteger(version)||version<1||version>4294967295)throw failure(503,'MATERIAL_PARAMETERS_UNAVAILABLE','材料展示设置版本无效');
  return ctx.settings={version,visibleKeys,exists:Boolean(row)};
 }
 async function load(tx,ids){
  if(!enabled)return;const ctx=context(tx),missing=[...new Set(ids.map(String))].filter(id=>!ctx.values.has(id));
  if(missing.length){for(const id of missing)ctx.values.set(id,{});for(const row of await tx.query('SELECT material_id,schema_version,parameters FROM material_parameter_values WHERE material_id IN (?)',[missing])){
   try{if(Number(row.schema_version)!==1)throw Error();ctx.values.set(String(row.material_id),normalizeMaterialParameters(parse(row.parameters)));}catch{throw failure(503,'MATERIAL_PARAMETERS_UNAVAILABLE','材料参数不可读取');}
  }}
  await settings(tx);
 }
 async function dto(tx,id,admin=false){
  if(!enabled)return admin?{parameters:{}}:{publicParameters:[]};
  await load(tx,[id]);const p=context(tx).values.get(String(id))??{},s=await settings(tx);
  return admin?{parameters:{...p}}:{publicParameters:publicMaterialParameters(p,s.visibleKeys)};
 }
 function normalize(input){try{const p=normalizeMaterialParameters(input);if(!enabled&&Object.keys(p).length)throw unavailable();return p;}catch(e){throw bad(e);}}
 async function save(tx,id,parameters,actor){
  if(!enabled){if(Object.keys(parameters).length)throw unavailable();return false;}
  const [old]=await tx.query('SELECT schema_version,parameters FROM material_parameter_values WHERE material_id=? FOR UPDATE',[id]);
  let prior={};try{if(old){if(Number(old.schema_version)!==1)throw Error();prior=normalizeMaterialParameters(parse(old.parameters));}}catch{throw failure(503,'MATERIAL_PARAMETERS_UNAVAILABLE','材料参数不可读取');}
  if(JSON.stringify(prior)===JSON.stringify(parameters))return false;
  if(old)await tx.query('UPDATE material_parameter_values SET parameters=?,updated_by=? WHERE material_id=?',[JSON.stringify(parameters),actor.id,id]);
  else await tx.query('INSERT INTO material_parameter_values(material_id,schema_version,parameters,updated_by) VALUES (?,1,?,?)',[id,JSON.stringify(parameters),actor.id]);
  context(tx).values.set(String(id),parameters);return true;
 }
 const result=s=>({version:s.version,definitions:materialParameterDefinitions,visibleKeys:s.visibleKeys});
 router.use('/admin/material-parameter-settings',(_req,res,next)=>{res.set({'Cache-Control':'private, no-store','Vary':'Cookie'});next();});
 router.get('/admin/material-parameter-settings',guard(W),async(req,res)=>{
  if(!enabled)throw unavailable();keys(req.query,[]);const s=await database.transaction(async tx=>{await auth.recheckWeb(tx,req,W);return settings(tx);});res.set('ETag',stamp(s.version));ok(res,result(s));
 });
 router.patch('/admin/material-parameter-settings',guard(M,true),async(req,res)=>{
  if(!enabled)throw unavailable();keys(req.query,[]);keys(req.body,['visibleKeys']);let visibleKeys;try{visibleKeys=normalizeMaterialVisibleKeys(req.body.visibleKeys);}catch(e){throw bad(e);}
  let s;try{s=await database.transaction(async tx=>{
   const actor=await auth.recheckWrite(tx,req,M),current=await settings(tx,true),expected=req.get('if-match');
   if(!expected)throw failure(428,'PRECONDITION_REQUIRED','请先读取展示设置版本');if(expected!==stamp(current.version))throw failure(412,'VERSION_CONFLICT','展示设置已变化，请重新读取');
   if(JSON.stringify(current.visibleKeys)===JSON.stringify(visibleKeys))return current;
   if(current.version===4294967295)throw failure(409,'VERSION_LIMIT','展示设置版本已达上限');
   const version=current.version+1;
   if(current.exists){const changed=await tx.query('UPDATE material_parameter_settings SET version=?,visible_keys=?,updated_by=? WHERE id=1 AND version=?',[version,JSON.stringify(visibleKeys),actor.id,current.version]);if(changed.affectedRows!==1)throw failure(412,'VERSION_CONFLICT','展示设置已变化，请重新读取');}
   else await tx.query('INSERT INTO material_parameter_settings(id,version,visible_keys,updated_by) VALUES (1,?,?,?)',[version,JSON.stringify(visibleKeys),actor.id]);
   await audit(tx,req,actor,'material.parameters.settings.update','material_parameter_settings','1',{version,visibleKeys});return {version,visibleKeys};
  });}catch(e){if(e.transactionOutcome==='unknown')throw failure(503,'WRITE_RESULT_UNKNOWN','保存结果待确认，请重新读取设置');throw mapped(e);}
  res.set('ETag',stamp(s.version));ok(res,result(s));
 });
 router.use((e,_req,_res,next)=>next(mapped(e)));
 return {router,enabled,load,dto,normalize,save};
}
