import {Router} from 'express';
import {registerZipRoutes} from './zip-import-routes.js';
import path from 'node:path';
import {mkdir,readFile,writeFile,rename,readdir,realpath,lstat,unlink,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {W,M,own,failure,mapped,createContentTools} from './content-common.js';
import {importLimits} from './import-limits.js';
import {atomicJSON} from './import-state.js';

const validSession=s=>typeof s==='string'&&/^[a-f0-9-]{36}$/.test(s);
const names=v=>[...new Set(String(v||'').split(/\r\n|[\r\n]/).map(x=>x.trim()).filter(Boolean))];
const getNames=(v,label)=>{const a=names(v);if(a.length>100||a.some(n=>[...n].length>80||/[\x00-\x1f]/.test(n)))throw Error(label+'名称无效或超过100项');return a;};
export function createExcelImport(config,database,auth,writers){
 const router=Router(),{guard,ok,audit}=createContentTools(config,database,auth),cfg=config.media??{dir:'/srv/mmj/media',uploadDir:'/srv/mmj/uploads',imageMaxBytes:15000000,videoMaxBytes:200000000};
 const root=path.join(cfg.uploadDir,'excel-imports'),locks=new Set(),active=new Map(),limits=config.imports??importLimits();let cleaning=false;
 const ensureRoot=async()=>{await mkdir(root,{recursive:true,mode:0o700});if((await lstat(root)).isSymbolicLink()||await realpath(root)!==path.join(await realpath(cfg.uploadDir),'excel-imports'))throw Error('导入暂存目录无效');};
 const folder=s=>{if(!validSession(s))throw failure(400,'INVALID_IMPORT','导入批次无效');return path.join(root,s);};
 async function save(m){await atomicJSON(path.join(folder(m.id),'manifest.json'),m);}
 async function actor(req,write=false){return database.transaction(tx=>write?auth.recheckWrite(tx,req,W):auth.recheckWeb(tx,req,W));}
 async function load(req,s){await ensureRoot();let m;try{const dir=folder(s);if((await lstat(dir)).isSymbolicLink())throw Error();m=JSON.parse(await readFile(path.join(dir,'manifest.json'),'utf8'));}catch{throw failure(404,'IMPORT_NOT_FOUND','导入批次不存在或已清理');}const a=await actor(req);if(m.owner!==String(a.id))throw failure(404,'IMPORT_NOT_FOUND','导入批次不存在或已清理');if(m.expires<Date.now())throw failure(410,'IMPORT_EXPIRED','导入批次已过期，请重新预检');return m;}
 async function recover(m,r){
  if(r.status!=='writing')return;
  const journal=await readFile(path.join(folder(m.id),'row-'+r.row+'.json'),'utf8').then(JSON.parse,e=>{if(e.code==='ENOENT')return null;throw e;});if(journal?.operation===r.operation)r.finals=journal.finals;
  const [entry]=await database.query("SELECT target_id FROM audit_logs WHERE action='excel.import.row' AND JSON_UNQUOTE(JSON_EXTRACT(details,'$.operation'))=? LIMIT 1",[r.operation]);
  if(entry){r.status='success';r.result={id:String(entry.target_id),images:r.images.length};r.finals=[];await save(m);return;}
  for(const f of r.finals||[]){const [row]=await database.query('SELECT id FROM media_files WHERE storage_key=?',[f.storageKey]);if(row)throw failure(409,'IMPORT_RESULT_UNKNOWN','写入结果待核实，请勿重复导入');}
  for(const f of r.finals||[]){
   if(!f.owned){const exists=await lstat(path.join(cfg.dir,f.storageKey)).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;});if(exists)throw failure(409,'IMPORT_FILE_UNKNOWN','文件写入归属待核实，保留现场，不自动删除');}
   else await unlink(path.join(cfg.dir,f.storageKey)).catch(e=>{if(e.code!=='ENOENT')throw e;});
  }
  r.status='failed';r.error='上次写入未提交，已清理本批次未引用文件，可重试';r.finals=[];await save(m);
 }
 async function clean(){
  if(cleaning)return;cleaning=true;
  try{await ensureRoot();for(const ent of await readdir(root,{withFileTypes:true})){
   if(!ent.isDirectory()||!validSession(ent.name)||locks.has(ent.name))continue;const dir=folder(ent.name);
   let m;try{m=JSON.parse(await readFile(path.join(dir,'manifest.json'),'utf8'));}catch{if(Date.now()-(await lstat(dir)).mtimeMs>24*3600000)await rm(dir,{recursive:true,force:false});continue;}
   if(m.expires>Date.now())continue;
   for(const r of m.rows||[])if(r.status==='writing')await recover(m,r);
   if(m.rows.some(r=>r.status==='writing'))continue;
   // 只清理本模块生成的受限暂存批次，不触碰media目录中的正式文件。
   const archive={id:m.id,type:m.type,owner:m.owner,expiredAt:new Date().toISOString(),rows:(m.rows||[]).map(r=>({row:r.row,status:r.status,result:r.result,error:r.error}))};
   const cleanupLog=path.join(config.logDir,'Excel导入清理.jsonl');
   const size=await lstat(cleanupLog).then(s=>s.size,()=>0);if(size>2_000_000){await unlink(cleanupLog+'.2').catch(()=>{});await rename(cleanupLog+'.1',cleanupLog+'.2').catch(()=>{});await rename(cleanupLog,cleanupLog+'.1');}
   await import('node:fs/promises').then(fs=>fs.appendFile(cleanupLog,JSON.stringify(archive)+'\n',{mode:0o600}));
   await rm(dir,{recursive:true,force:false});
  }}catch{/* 数据库或文件状态不确定时保留现场，不误删。 */}finally{cleaning=false;}
 }
 const timer=setInterval(()=>void clean(),15*60*1000);timer.unref();void clean();
 async function inspect(tx,m,row,resolutions={},creating=false,operator=null,requestForAudit=null){
  const errors=[...row.errors],warnings=[...row.warnings],pendingTags=[],unresolved=[];let body={};
  const limit=(value,max,label,required=false)=>{const v=String(value||'').trim();if([...v].length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v)||required&&!v)errors.push(label+'缺失或格式不正确');return v||null;};
  async function lookup(table,name,where,params,label){const items=await tx.query('SELECT * FROM '+table+' WHERE name=? AND enabled=1'+where+' LIMIT 2',[name,...params]);if(items.length!==1){errors.push(label+'不存在、停用或名称不唯一：'+name);return null;}return items[0];}
  try{
   const v=row.values;body.title=limit(v[0],160,m.type==='materials'?'型号（材料名称）':'方案名称',true);
   // 不传排序，复用手动新增createRecord的真实默认规则。
   body.description=limit(v[m.type==='materials'?1:2],12000,'详细介绍');body.tagIds=[];body.tagNames=[];
   const labels=getNames(v[m.type==='materials'?7:5],'内容标签');
   for(const name of labels){const [t]=await tx.query("SELECT id,enabled FROM tags WHERE kind='label' AND name=?",[name]);if(t){if(!t.enabled)errors.push('标签已停用：'+name);else body.tagIds.push(String(t.id));}else{pendingTags.push(name);body.tagNames.push(name);}}
   if(m.type==='materials'){
    if(row.parameters!==undefined){try{if(!auth.materialParameters?.enabled)throw Error('材料参数尚未完成迁移或启用');body.parameters=auth.materialParameters.normalize(row.parameters);}catch(e){errors.push(e.message);}}
    const top=limit(v[2],80,'一级分类',true),child=limit(v[3],80,'二级分类');let cat=top?await lookup('material_categories',top,' AND parent_id IS NULL',[],'一级分类'):null;
    if(cat&&child)cat=await lookup('material_categories',child,' AND parent_id=?',[cat.id],'二级规格');
    body.categoryId=cat?String(cat.id):'';
    const brand=limit(v[4],80,'品牌');body.brandId=brand?await dictionary('brands',null,brand,'品牌'):null;
    for(const [index,key,slot,label,labelCol]of[[5,'filter1Value','filter1','规格/尺寸','filter_1_label'],[6,'filter2Value','filter2','材质/类型','filter_2_label'],[8,'filter3Value','filter3','系列','filter_3_label']]){
     body[key]=limit(v[index],100,label);if(body[key]&&cat){if(!cat[labelCol])errors.push(label+'需要选择配置对应属性的二级规格');else{const [count]=await tx.query('SELECT COUNT(*) n FROM material_filter_options WHERE category_id=? AND slot=?',[cat.id,slot]);if(Number(count.n)){const [option]=await tx.query('SELECT name FROM material_filter_options WHERE category_id=? AND slot=? AND name=? AND enabled=1',[cat.id,slot,body[key]]);if(!option)errors.push(label+'不属于该规格的有效候选');else body[key]=option.name;}}}
    }
   }else{
    body.publicDescription=limit(v[1],1000,'公开简介');
    for(const [index,kind]of[[3,'scene'],[4,'style']])for(const name of getNames(v[index],kind==='scene'?'场景':'装修风格')){const target=await dictionary('tags',kind,name,kind==='scene'?'场景':'装修风格');if(target)body.tagIds.push(target);}
    body.materials=[];
    for(const [i,name]of names(v[6]).entries()){
     if(i>=100){errors.push('关联材料最多100项');break;}
     const matches=await tx.query("SELECT m.id,m.title,c.name category,b.name brand FROM materials m LEFT JOIN material_categories c ON c.id=m.category_id LEFT JOIN brands b ON b.id=m.brand_id WHERE m.title=? AND m.state='normal' ORDER BY m.id LIMIT 101",[name]);
     if(!matches.length)errors.push('关联材料不存在或不公开：'+name);
     else if(matches.length>100)errors.push('关联材料同名过多，请先整理后导入：'+name);
     else{let chosen;if(matches.length===1)chosen=matches[0];else if(own(resolutions,name))chosen=matches.find(r=>String(r.id)===resolutions[name]);
      if(!chosen)unresolved.push({name,candidates:matches.map(r=>({id:String(r.id),title:r.title,category:r.category,brand:r.brand}))});else body.materials.push({materialId:String(chosen.id),sortOrder:i*10});}
    }
   }
   body.tagIds=[...new Set(body.tagIds)];if(body.tagIds.length+body.tagNames.length>100)errors.push('所有标签合计最多100项');
  }catch(e){errors.push(e.message);}
  const duplicates=body.title?await tx.query("SELECT id,title FROM "+(m.type==='materials'?'materials':'design_plans')+" WHERE title=? AND state IN ('normal','archived') ORDER BY id LIMIT 10",[body.title]):[];
  if(m.rows.some(r=>r.row!==row.row&&r.values[0].trim()===row.values[0].trim()))errors.push('同一Excel存在同名记录，不允许复用同一图片文件夹');
  if(duplicates.length)warnings.push('已有同名记录，确认后仅新增，不覆盖');
  return {row:row.row,title:body.title,body,errors:[...new Set(errors)],warnings:[...new Set(warnings)],pendingTags,unresolved,duplicates:duplicates.map(r=>({id:String(r.id),title:r.title})),imageCount:row.images.length,images:row.images.slice(0,3).map(f=>({key:f.key,name:f.name,mime:f.info.mime,width:f.info.width,height:f.info.height})),status:row.status,result:row.result,error:row.error};
  async function dictionary(table,kind,name,label){
   const params=kind?[kind,name]:[name],where=kind?'kind=? AND name=?':'name=?';let [item]=await tx.query('SELECT id,enabled FROM '+table+' WHERE '+where+(creating?' FOR UPDATE':''),params);
   if(item){if(!item.enabled){errors.push(label+'已停用：'+name);return null;}return String(item.id);}
   pendingTags.push(label+'：'+name);
   // 新品牌、场景、风格沿用字典管理的管理员权限，普通员工不能借导入越权建字典。
   if(operator&&!M.includes(operator.role)){errors.push('创建'+label+'需要管理员权限：'+name);return null;}
   if(!creating)return null;
   try{await tx.query(kind?'INSERT INTO tags(kind,name,enabled,sort_order) VALUES (?,?,1,0)':'INSERT INTO brands(name,enabled,sort_order) VALUES (?,1,0)',params);}
   catch(e){if(e.code!=='ER_DUP_ENTRY')throw e;}
   [item]=await tx.query('SELECT id,enabled FROM '+table+' WHERE '+where+' FOR UPDATE',params);if(!item?.enabled)throw failure(422,'INVALID_DICTIONARY','字典项已停用或不可用');
   await audit(tx,requestForAudit,operator,'dictionary.create',table,String(item.id),{source:'zip_import',kind:kind||'brand'});return String(item.id);
  }
 }
 registerZipRoutes({router,config,database,auth,writers,cfg,root,locks,active,limits,ensureRoot,folder,save,actor,load,recover,clean,inspect,audit,ok,guard});
 router.use((e,_req,_res,next)=>next(mapped(e)));
 return router;
}
