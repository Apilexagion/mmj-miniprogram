import {Router} from 'express';
import multer from 'multer';
import path from 'node:path';
import {constants} from 'node:fs';
import {mkdir,mkdtemp,readFile,writeFile,rename,readdir,realpath,lstat,copyFile,unlink,rm,statfs} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {W,keys,id,text,integer,own,failure,mapped,createContentTools} from './content-common.js';
import {readExcel} from './excel-parser.js';
import {validateMedia} from './media-validation.js';

const validSession=s=>typeof s==='string'&&/^[a-f0-9-]{36}$/.test(s);
const hash=b=>createHash('sha256').update(b).digest('hex');
const names=v=>[...new Set(String(v||'').split(/[；;\r\n]+/).map(x=>x.trim()).filter(Boolean))];
const getNames=(v,label)=>{const a=names(v);if(a.length>100||a.some(n=>[...n].length>80||/[\x00-\x1f]/.test(n)))throw Error(label+'名称无效或超过100项');return a;};
export function createExcelImport(config,database,auth,writers){
 const router=Router(),{guard,ok,audit}=createContentTools(config,database,auth),cfg=config.media??{dir:'/srv/mmj/media',uploadDir:'/srv/mmj/uploads',imageMaxBytes:15000000,videoMaxBytes:200000000};
 const root=path.join(cfg.uploadDir,'excel-imports'),locks=new Set();let previewBusy=false,cleaning=false;
 const ensureRoot=async()=>{await mkdir(root,{recursive:true,mode:0o700});if((await lstat(root)).isSymbolicLink()||await realpath(root)!==path.join(await realpath(cfg.uploadDir),'excel-imports'))throw Error('导入暂存目录无效');};
 const folder=s=>{if(!validSession(s))throw failure(400,'INVALID_IMPORT','导入批次无效');return path.join(root,s);};
 async function save(m){const dir=folder(m.id),tmp=path.join(dir,randomUUID()+'.tmp');await writeFile(tmp,JSON.stringify(m),{flag:'wx',mode:0o600});await rename(tmp,path.join(dir,'manifest.json'));}
 async function actor(req,write=false){return database.transaction(tx=>write?auth.recheckWrite(tx,req,W):auth.recheckWeb(tx,req,W));}
 async function load(req,s){await ensureRoot();let m;try{const dir=folder(s);if((await lstat(dir)).isSymbolicLink())throw Error();m=JSON.parse(await readFile(path.join(dir,'manifest.json'),'utf8'));}catch{throw failure(404,'IMPORT_NOT_FOUND','导入批次不存在或已清理');}const a=await actor(req);if(m.owner!==String(a.id))throw failure(404,'IMPORT_NOT_FOUND','导入批次不存在或已清理');if(m.expires<Date.now())throw failure(410,'IMPORT_EXPIRED','导入批次已过期，请重新预检');return m;}
 async function recover(m,r){
  if(r.status!=='writing')return;
  const [entry]=await database.query("SELECT target_id FROM audit_logs WHERE action='excel.import.row' AND JSON_UNQUOTE(JSON_EXTRACT(details,'$.operation'))=? LIMIT 1",[r.operation]);
  if(entry){r.status='success';r.result={id:String(entry.target_id)};await save(m);return;}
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
   for(const r of m.rows)if(r.status==='writing')await recover(m,r);
   if(m.rows.some(r=>r.status==='writing'))continue;
   // 只清理本模块生成的受限暂存批次，不触碰media目录中的正式文件。
   const archive={id:m.id,type:m.type,owner:m.owner,expiredAt:new Date().toISOString(),rows:m.rows.map(r=>({row:r.row,status:r.status,result:r.result,error:r.error}))};
   const cleanupLog=path.join(config.logDir,'Excel导入清理.jsonl');
   const size=await lstat(cleanupLog).then(s=>s.size,()=>0);if(size>2_000_000){await unlink(cleanupLog+'.2').catch(()=>{});await rename(cleanupLog+'.1',cleanupLog+'.2').catch(()=>{});await rename(cleanupLog,cleanupLog+'.1');}
   await import('node:fs/promises').then(fs=>fs.appendFile(cleanupLog,JSON.stringify(archive)+'\n',{mode:0o600}));
   await rm(dir,{recursive:true,force:false});
  }}catch{/* 数据库或文件状态不确定时保留现场，不误删。 */}finally{cleaning=false;}
 }
 const timer=setInterval(()=>void clean(),15*60*1000);timer.unref();void clean();
 async function inspect(tx,m,row,resolutions={}){
  const errors=[...row.errors],warnings=[...row.warnings],pendingTags=[],unresolved=[];let body={};
  const limit=(value,max,label,required=false)=>{const v=String(value||'').trim();if([...v].length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v)||required&&!v)errors.push(label+'缺失或格式不正确');return v||null;};
  async function lookup(table,name,where,params,label){const items=await tx.query('SELECT * FROM '+table+' WHERE name=? AND enabled=1'+where+' LIMIT 2',[name,...params]);if(items.length!==1){errors.push(label+'不存在、停用或名称不唯一：'+name);return null;}return items[0];}
  try{
   const v=row.values;body.title=limit(v[0],160,m.type==='materials'?'型号（材料名称）':'方案名称',true);
   const sort=v[m.type==='materials'?5:3]?.trim();if(sort&&!/^-?\d+$/.test(sort))errors.push('展示排序必须是整数');body.sortOrder=sort?Number(sort):0;if(!Number.isInteger(body.sortOrder)||body.sortOrder< -2147483648||body.sortOrder>2147483647)errors.push('展示排序超出范围');
   body.description=limit(v[m.type==='materials'?1:2],12000,'详细介绍');body.tagIds=[];body.tagNames=[];
   const labels=getNames(v[m.type==='materials'?8:6],'内容标签');
   for(const name of labels){const [t]=await tx.query("SELECT id,enabled FROM tags WHERE kind='label' AND name=?",[name]);if(t){if(!t.enabled)errors.push('标签已停用：'+name);else body.tagIds.push(String(t.id));}else{pendingTags.push(name);body.tagNames.push(name);}}
   if(m.type==='materials'){
    const top=limit(v[2],80,'一级分类',true),child=limit(v[3],80,'二级分类');let cat=top?await lookup('material_categories',top,' AND parent_id IS NULL',[],'一级分类'):null;
    if(cat&&child)cat=await lookup('material_categories',child,' AND parent_id=?',[cat.id],'二级规格');
    body.categoryId=cat?String(cat.id):'';
    const brand=limit(v[4],80,'品牌');body.brandId=brand?String((await lookup('brands',brand,'',[],'品牌'))?.id||''):null;
    for(const [index,key,slot,label]of[[6,'filter1Value','filter1','规格/尺寸'],[7,'filter2Value','filter2','材质/类型']]){
     body[key]=limit(v[index],100,label);if(body[key]&&cat){if(!cat[slot==='filter1'?'filter_1_label':'filter_2_label'])errors.push(label+'需要选择配置对应属性的二级规格');else{const [count]=await tx.query('SELECT COUNT(*) n FROM material_filter_options WHERE category_id=? AND slot=?',[cat.id,slot]);if(Number(count.n)){const [option]=await tx.query('SELECT name FROM material_filter_options WHERE category_id=? AND slot=? AND name=? AND enabled=1',[cat.id,slot,body[key]]);if(!option)errors.push(label+'不属于该规格的有效候选');else body[key]=option.name;}}}
    }
   }else{
    body.publicDescription=limit(v[1],1000,'公开简介');
    for(const [index,kind]of[[4,'scene'],[5,'style']])for(const name of getNames(v[index],kind==='scene'?'场景':'装修风格')){const t=await lookup('tags',name,' AND kind=?',[kind],kind==='scene'?'场景':'装修风格');if(t)body.tagIds.push(String(t.id));}
    body.materials=[];
    for(const [i,name]of names(v[7]).entries()){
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
  if(m.rows.some(r=>r.row!==row.row&&r.values[0].trim()===row.values[0].trim()))warnings.push('同一文件存在相同名称，仍只新增，不覆盖');
  if(duplicates.length)warnings.push('已有同名记录，确认后仅新增，不覆盖');
  return {row:row.row,title:body.title,body,errors:[...new Set(errors)],warnings:[...new Set(warnings)],pendingTags,unresolved,duplicates:duplicates.map(r=>({id:String(r.id),title:r.title})),images:row.images.map(f=>({key:f.key,mime:f.info.mime,width:f.info.width,height:f.info.height})),status:row.status,result:row.result,error:row.error};
 }
 const visible=r=>{const {body,...rest}=r;return rest;};
 async function snapshot(m){const rows=await database.transaction(async tx=>{const all=[];for(const row of m.rows)all.push(visible(await inspect(tx,m,row)));return all;});return {id:m.id,type:m.type,expiresAt:new Date(m.expires).toISOString(),rows,summary:{records:rows.length,images:rows.reduce((a,r)=>a+r.images.length,0),valid:rows.filter(r=>!r.errors.length&&!r.unresolved.length&&r.status!=='success').length,errors:rows.filter(r=>r.errors.length).length,pendingTags:[...new Set(rows.flatMap(r=>r.pendingTags))]}};}
 router.get('/admin/import-templates/:type',guard(),async(req,res)=>{if(!['materials','plans'].includes(req.params.type))throw failure(404,'NOT_FOUND','模板不存在');const name=req.params.type==='materials'?'材料批量导入模板.xlsx':'设计方案批量导入模板.xlsx';res.set('Cache-Control','private, no-store');res.download(path.resolve('admin-templates',name),name);});
 router.post('/admin/excel-imports/:type/preview',guard(W,true),async(req,res)=>{
  if(!['materials','plans'].includes(req.params.type))throw failure(404,'NOT_FOUND','导入类型不存在');
  if(previewBusy)throw failure(429,'IMPORT_BUSY','已有Excel正在预检，请稍后重试');previewBusy=true;let dir,m,manifestSaved=false;
  try{
   const receive=multer({storage:multer.memoryStorage(),limits:{fileSize:50_000_000,files:1,fields:0,parts:1}}).single('file');
   await new Promise((resolve,reject)=>receive(req,res,e=>e?reject(e):resolve()));
   if(!req.file||!req.file.originalname.toLowerCase().endsWith('.xlsx'))throw failure(422,'INVALID_EXCEL','请选择xlsx文件');
   const a=await actor(req,true);await ensureRoot();await clean();
   if((await readdir(root)).filter(validSession).length>=100)throw failure(429,'IMPORT_CAPACITY','导入批次较多，请等待过期清理');
   const space=await statfs(root);if(Number(space.bavail)*Number(space.bsize)<512_000_000)throw failure(507,'INSUFFICIENT_STORAGE','导入暂存空间不足');
   let rows;try{rows=await readExcel(req.file.buffer,req.params.type);}catch(e){throw failure(422,'INVALID_EXCEL',e.message);}
   const sessionId=randomUUID();dir=folder(sessionId);await mkdir(dir,{mode:0o700});
   m={id:sessionId,owner:String(a.id),type:req.params.type,expires:Date.now()+24*3600000,created:new Date().toISOString(),rows:[]};
   for(const source of rows){const row={...source,status:'pending',images:[]};let imageIndex=0;
    for(const image of source.images){const key='r'+row.row+'i'+imageIndex++,file=path.join(dir,key);await writeFile(file,image.data,{flag:'wx',mode:0o600});
     try{const info=await validateMedia(file,cfg);if(info.kind!=='image')throw Error();row.images.push({key,info,hash:hash(image.data)});}catch{row.errors.push('图片列'+(image.col+1)+'文件无效、格式不支持或超过大小限制');await unlink(file);}
    }m.rows.push(row);
   }
   await save(m);manifestSaved=true;ok(res,await snapshot(m),201);
  }catch(e){if(dir&&!manifestSaved)await rm(dir,{recursive:true,force:true});if(e instanceof multer.MulterError)throw failure(e.code==='LIMIT_FILE_SIZE'?413:400,'INVALID_EXCEL_UPLOAD','Excel上传超出限制或格式无效');throw e;}
  finally{previewBusy=false;}
 });
 router.get('/admin/excel-imports/:sessionId',guard(),async(req,res)=>{const m=await load(req,req.params.sessionId);if(locks.has(m.id))throw failure(409,'IMPORT_BUSY','此批次正在写入，请稍后查询');for(const r of m.rows)await recover(m,r);ok(res,await snapshot(m));});
 router.get('/admin/excel-imports/:sessionId/images/:key',guard(),async(req,res)=>{const m=await load(req,req.params.sessionId),f=m.rows.flatMap(r=>r.images).find(f=>f.key===req.params.key);if(!f)throw failure(404,'NOT_FOUND','图片不存在');res.set({'Content-Type':f.info.mime,'Cache-Control':'private, no-store','Vary':'Cookie','X-Content-Type-Options':'nosniff'});res.sendFile(path.join(folder(m.id),f.key));});
 router.post('/admin/excel-imports/:sessionId/rows/:row',guard(W,true),async(req,res)=>{
  keys(req.body,['duplicateConfirmed','resolutions']);if(own(req.body,'duplicateConfirmed')&&typeof req.body.duplicateConfirmed!=='boolean')throw failure(400,'INVALID_INPUT','重复记录确认无效');
  const resolutions=req.body.resolutions||{};if(typeof resolutions!=='object'||Array.isArray(resolutions)||Object.keys(resolutions).length>100||Object.values(resolutions).some(v=>{try{id(v);return false;}catch{return true;}}))throw failure(400,'INVALID_INPUT','关联材料选择无效');
  const m=await load(req,req.params.sessionId);if(locks.has(m.id))throw failure(409,'IMPORT_BUSY','此批次正在写入');locks.add(m.id);
  let row;
  try{
   row=m.rows.find(r=>String(r.row)===req.params.row);if(!row)throw failure(404,'NOT_FOUND','记录不存在');await recover(m,row);
   if(row.status==='success'){ok(res,{row:row.row,success:true,...row.result,reused:true});return;}
   const pre=await database.transaction(tx=>inspect(tx,m,row,resolutions));
   if(pre.errors.length||pre.unresolved.length)throw failure(422,'IMPORT_ROW_INVALID',[...pre.errors,...pre.unresolved.map(x=>'请选择重名关联材料：'+x.name)].join('；'));
   if(pre.warnings.length&&!req.body.duplicateConfirmed)throw failure(409,'IMPORT_CONFIRM_REQUIRED','此行存在重复或图片布局提醒，请确认后仅新增');
   row.operation=randomUUID();row.status='writing';row.finals=row.images.map(f=>({...f,storageKey:randomUUID()+'.'+f.info.ext}));await save(m);
   for(const f of row.finals){const src=path.join(folder(m.id),f.key);if(hash(await readFile(src))!==f.hash)throw failure(422,'INVALID_MEDIA','预检图片发生变化，请重新预检');await copyFile(src,path.join(cfg.dir,f.storageKey),constants.COPYFILE_EXCL);f.owned=true;await save(m);}
   const result=await database.transaction(async tx=>{
    const a=await auth.recheckWrite(tx,req,W),current=await inspect(tx,m,row,resolutions);
    if(current.errors.length||current.unresolved.length)throw failure(422,'IMPORT_DATA_CHANGED','字典或关联材料已变化，请重新预检');
    if(current.warnings.length&&!req.body.duplicateConfirmed)throw failure(409,'IMPORT_CONFIRM_REQUIRED','已有同名内容，请确认仅新增');
    const body=current.body;body.media=[];
    for(const [i,f]of row.finals.entries()){
     await tx.query("INSERT INTO media_files(storage_key,original_name,kind,mime_type,size_bytes,uploaded_by,purpose) VALUES (?,?,'image',?,?,?,'business')",[f.storageKey,body.title.slice(0,140)+'-'+(i+1)+'.'+f.info.ext,f.info.mime,f.info.sizeBytes,a.id]);
     const [file]=await tx.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) id');body.media.push({id:file.id,sortOrder:i*10});
     await audit(tx,req,a,'media.upload','media_files',file.id,{kind:'image',sizeBytes:f.info.sizeBytes,source:'excel_import'});
    }
    body.coverMediaId=body.media[0]?.id||null;
    const created=await writers[m.type].createRecord(tx,a,body,req);
    await audit(tx,req,a,'excel.import.row',m.type==='materials'?'materials':'design_plans',created.data.id,{operation:row.operation,batch:m.id,row:row.row,images:body.media.length});
    return {id:created.data.id,etag:created.etag,images:body.media.length};
   });
   row.status='success';row.result=result;row.error=null;await save(m);ok(res,{row:row.row,success:true,...result},201);
  }catch(raw){
   if(row?.status==='writing'){try{await recover(m,row);}catch{throw failure(503,'IMPORT_RESULT_UNKNOWN','结果尚未确认，请查询当前批次，不要重新上传文件');}if(row.status==='success'){ok(res,{row:row.row,success:true,...row.result,recovered:true});return;}}
   const e=mapped(raw);if(row&&row.status!=='success'){row.status='failed';row.error=e.status?e.message:'写入未成功，请稍后重试当前行';await save(m);}throw e;
  }finally{locks.delete(m.id);}
 });
 router.use((e,_req,_res,next)=>next(mapped(e)));
 return router;
}
