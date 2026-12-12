import express from 'express';
import {prepareImportArchive} from './import-archive.js';
import path from 'node:path';
import {constants,createReadStream} from 'node:fs';
import {open,stat,statfs,readdir,lstat,mkdir,readFile,writeFile,rename,copyFile,unlink,rm} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {W,keys,id,own,failure,mapped} from './content-common.js';
import {readExcel} from './excel-parser.js';
import {createMediaValidationPool} from './media-validation.js';
import {inspectZip,extractEntry,validFolderName,sortPictures} from './zip-import-reader.js';
import {atomicJSON} from './import-state.js';
import {createDerivedCache} from './derived-cache.js';

const digest=async file=>{const hash=createHash('sha256');for await(const b of createReadStream(file))hash.update(b);return hash.digest('hex');};
const safeResolutions=value=>{if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length>100||Object.values(value).some(v=>{try{id(v);return false;}catch{return true;}}))throw failure(400,'INVALID_INPUT','关联材料选择无效');return value;};
const exposedError=e=>e.status?e.message:['EPERM','EACCES','EBUSY'].includes(e.code)?'暂存文件被占用或无写入权限，请稍后重试当前批次':e.message?.startsWith('ZIP')||/图片|文件夹|Excel|型号|表头|每批|压缩|工作表|排序|目录/.test(e.message||'')?e.message:'处理未完成，请查看批次结果或联系管理员核查';
export function registerZipRoutes(c){
 const {router,config,database,auth,writers,cfg,root,locks,active,limits,ensureRoot,folder,save,actor,load,recover,clean,inspect,audit,ok}=c;
 let receiving=0;const previewCache=createDerivedCache();
 async function tempSize(dir){let total=0;for(const ent of await readdir(dir,{withFileTypes:true})){const file=path.join(dir,ent.name);if(ent.isSymbolicLink())throw failure(507,'INVALID_STORAGE','暂存目录包含异常链接');if(ent.isDirectory())total+=await tempSize(file);else total+=(await lstat(file)).size;}return total;}
 async function space(required=0){const s=await statfs(root),used=await tempSize(root);if(used+required>limits.tempBytes||Number(s.bavail)*Number(s.bsize)<limits.reserveBytes+required)throw failure(507,'INSUFFICIENT_STORAGE','导入暂存配额或磁盘剩余空间不足');return used;}
 function view(m){
  const rows=m.rows.map(r=>({...r.check,row:r.row,title:r.values[0],status:r.status,result:r.result,error:r.error,errors:r.check?.errors??r.errors,warnings:r.check?.warnings??r.warnings,pendingTags:r.status==='success'?[]:r.check?.pendingTags??[],unresolved:r.check?.unresolved??[],images:r.check?.images??[],imageCount:r.images.length}));
  const state=active.has(m.id)&&m.state==='ready'?'prechecking':active.has(m.id)&&m.state==='completed'?'importing':m.state;
  return {id:m.id,type:m.type,state,error:m.error,progress:m.progress,timings:m.timings||{},warnings:m.warnings||[],received:m.received||0,size:m.size,expiresAt:new Date(m.expires).toISOString(),limits,
   rows,summary:{records:rows.length,folders:m.folders||0,images:rows.reduce((n,r)=>n+r.imageCount,0),valid:rows.filter(r=>!r.errors.length&&!r.unresolved.length&&r.status!=='success').length,errors:rows.filter(r=>r.errors.length).length,pendingTags:[...new Set(rows.flatMap(r=>r.pendingTags))],success:rows.filter(r=>r.status==='success').length,failed:rows.filter(r=>r.status==='failed').length,completedImages:rows.reduce((n,r)=>n+(r.result?.images||0),0)}};
 }
 async function refresh(m,req){const a=await actor(req);for(const row of m.rows){m.progress.current=row.values[0];const {body,...check}=await database.transaction(tx=>inspect(tx,m,row,{},false,a));row.check=check;m.progress.businessRecords=(m.progress.businessRecords||0)+1;}await save(m);}
 async function manifest(req){const m=active.get(req.params.sessionId)??await load(req,req.params.sessionId);if(active.has(m.id)){await actor(req);if(m.owner!==String(req.identity.account.id))throw failure(404,'IMPORT_NOT_FOUND','批次不存在');}return m;}
 async function normalize(m,req){if(m.state==='uploading'&&m.archiveSHA256){await prepareImportArchive(m,folder(m.id),save);m.state='precheck_failed';m.error='上传已完成，可重新预检';await save(m);}if(['prechecking','importing'].includes(m.state)&&!active.has(m.id)){if(locks.has(m.id))throw failure(409,'IMPORT_BUSY','正在核对中断结果，请稍后读取');locks.add(m.id);try{for(const row of m.rows)await recover(m,row);m.state=m.state==='prechecking'?'precheck_failed':'paused';m.error='服务中断，已保留成功记录和原ZIP；可重新预检或继续未完成记录';await save(m);}finally{locks.delete(m.id);}}return m;}
 async function runPrecheck(m,req){
  const started=Date.now();m.timings??={};m.timings.precheckStartedAt=new Date(started).toISOString();
  locks.add(m.id);active.set(m.id,m);m.state='prechecking';m.error='';m.rows=[];m.warnings=[];m.progress={stage:'检查ZIP结构',records:0,images:0,totalRecords:null,totalImages:null};await save(m);
  let pool;const signal=AbortSignal.timeout(limits.precheckSeconds*1000);
  try{
   const dir=folder(m.id),zip=path.join(dir,'upload.zip'),scanStart=Date.now(),index=await inspectZip(zip,limits);await space(index.expandedBytes);m.timings.scanMs=Date.now()-scanStart;
   m.expandedBytes=index.expandedBytes;
   const books=index.entries.filter(e=>!e.dir&&e.parts.length===1&&/\.xlsx$/i.test(e.name));if(books.length!==1)throw Error('ZIP根目录必须有且只有一份xlsx');
   if(books[0].bytes>limits.excelBytes)throw Error('Excel参数文件超过8MB');
   m.progress.stage='正在解析Excel';await save(m);const excelStart=Date.now();
   const xlsx=path.join(dir,'parameters.xlsx');await unlink(xlsx).catch(e=>{if(e.code!=='ENOENT')throw e;});await extractEntry(zip,books[0],xlsx,signal);m.rows=(await readExcel(await readFile(xlsx),m.type)).map(r=>({...r,status:'pending',images:[]}));m.timings.excelMs=Date.now()-excelStart;
   m.progress.stage='正在检查图片文件夹';m.progress.totalRecords=m.rows.length;await save(m);
   const groups=new Map(),folderForms=new Map();let totalImages=0;
   for(const e of index.entries){if(e===books[0])continue;
    if(e.parts[0]!=='图片'){if(!e.dir)m.warnings.push('忽略非标准目录文件：'+e.name);continue;}
    if(e.parts.length<2)continue;const title=e.parts[1],fold=title.normalize('NFC').toLocaleLowerCase('en-US');if(folderForms.has(fold)&&folderForms.get(fold)!==title)throw Error('ZIP有多个可能匹配的同名文件夹：'+title);folderForms.set(fold,title);if(!groups.has(title))groups.set(title,[]);
    if(!e.dir&&e.parts.length===3){groups.get(title).push(e);totalImages++;}else if(!e.dir)m.warnings.push('不递归导入子目录：'+e.name);
   }
   const max=m.type==='materials'?limits.materialsImages:limits.plansImages;if(totalImages>max)throw Error('ZIP图片文件数量超过本类型上限'+max+'张');
   for(const name of groups.keys())if(!m.rows.some(r=>r.values[0].trim()===name))m.warnings.push('没有对应Excel记录的图片文件夹：'+name);
   m.progress.totalImages=m.rows.reduce((n,r)=>n+(groups.get(r.values[0].trim())?.length||0),0);m.progress.stage='正在校验图片';await save(m);
   pool=createMediaValidationPool(cfg,limits.validationConcurrent);m.folders=0;m.timings.extractMs=0;m.timings.imageValidationMs=0;let checkpointAt=Date.now();
   // 顺序解压、最多两个有界校验线程；不会把ZIP或全部图片读入内存。
   for(const row of m.rows){signal.throwIfAborted();const title=row.values[0].trim();m.progress.current=title;
    if(!validFolderName(title))row.errors.push('名称不能作为Windows文件夹名，请使用合法且一致的名称');
    const entries=groups.get(title);if(!entries){row.errors.push('找不到对应图片文件夹：图片/'+title);m.progress.records++;continue;}m.folders++;
    if(!entries.length||entries.length>limits.perRecord){row.errors.push('每个文件夹须有1～100张合法图片');m.progress.records++;continue;}
    let sorted;try{sorted=sortPictures(entries);}catch(e){row.errors.push(e.message);m.progress.records++;continue;}
    for(const [i,entry]of sorted.entries()){
     const key='r'+row.row+'i'+i,target=path.join(dir,key);await unlink(target).catch(e=>{if(e.code!=='ENOENT')throw e;});
     if(!/\.(png|jpe?g|webp)$/i.test(entry.name)){row.errors.push('不支持的图片格式：'+entry.parts.at(-1));m.progress.images++;continue;}
     if(entry.bytes>limits.imageBytes){row.errors.push('单张图片不能超过15MB：'+entry.parts.at(-1));m.progress.images++;continue;}
     try{const extractStart=Date.now(),hash=await extractEntry(zip,entry,target,signal);m.timings.extractMs+=Date.now()-extractStart;const checkStart=Date.now(),info=await pool.validate(target);m.timings.imageValidationMs+=Date.now()-checkStart;if(info.kind!=='image'||!entry.name.toLowerCase().endsWith('.'+(info.ext==='jpg'&&/\.jpeg$/i.test(entry.name)?'jpeg':info.ext)))throw Error('INVALID_MEDIA');
      row.images.push({key,name:entry.parts.at(-1),info,hash});
     }catch(e){if(signal.aborted)throw e;row.errors.push('图片内容、后缀或CRC校验失败：'+entry.parts.at(-1));await unlink(target).catch(()=>{});}
     m.progress.images++;if(Date.now()-checkpointAt>=1000){await save(m);checkpointAt=Date.now();}
    }
    if(!row.images.length)row.errors.push('文件夹内没有合法图片');m.progress.records++;
   }
   m.progress.stage='校验业务字段及字典';await save(m);const fieldsStart=Date.now();await refresh(m,req);m.timings.businessCheckMs=Date.now()-fieldsStart;m.state='ready';m.progress.stage='预检完成';m.timings.precheckMs=Date.now()-started;await save(m);
  }catch(e){m.state='precheck_failed';m.error=exposedError(e);m.timings.precheckMs=Date.now()-started;await save(m);}finally{await pool?.close();active.delete(m.id);locks.delete(m.id);}
 }
 async function writeRow(m,row,req,options){
  await recover(m,row);if(row.status==='success')return;
  const disk=await statfs(cfg.dir),needed=row.images.reduce((n,f)=>n+f.info.sizeBytes,0);if(Number(disk.bavail)*Number(disk.bsize)<limits.reserveBytes+needed)throw failure(507,'INSUFFICIENT_STORAGE','媒体存储剩余空间不足，批次已安全暂停');
  const resolution=safeResolutions(options.resolutions||{});
  const pre=await database.transaction(async tx=>{const a=await auth.recheckWrite(tx,req,W);return inspect(tx,m,row,resolution,false,a);});
  if(pre.errors.length||pre.unresolved.length)throw failure(422,'IMPORT_ROW_INVALID',[...pre.errors,...pre.unresolved.map(x=>'请选择重名关联材料：'+x.name)].join('；'));
  if(pre.warnings.length&&!options.duplicateConfirmed)throw failure(409,'IMPORT_CONFIRM_REQUIRED','已有同名内容，需确认只新增');
  row.operation=randomUUID();row.status='writing';row.finals=row.images.map(f=>({...f,storageKey:randomUUID()+'.'+f.info.ext}));await save(m);
  const journal=path.join(folder(m.id),'row-'+row.row+'.json');
  async function checkpoint(){await atomicJSON(journal,{operation:row.operation,finals:row.finals});}
  const copyStart=Date.now();
  for(const f of row.finals){const src=path.join(folder(m.id),f.key),dest=path.join(cfg.dir,f.storageKey);if(await digest(src)!==f.hash)throw failure(422,'INVALID_MEDIA','预检图片已变化');
   const fd=await open(dest,'wx',0o600);await fd.close();f.owned=true;await checkpoint();await copyFile(src,dest);m.progress.images++;m.progress.stage='正在处理图片';
  }
  m.timings.mediaCopyMs=(m.timings.mediaCopyMs||0)+Date.now()-copyStart;m.progress.stage='正在保存记录';await save(m);const dbStart=Date.now();
  const result=await database.transaction(async tx=>{
   const a=await auth.recheckWrite(tx,req,W),current=await inspect(tx,m,row,resolution,true,a,req);
   if(current.errors.length||current.unresolved.length)throw failure(422,'IMPORT_DATA_CHANGED','字典或关联材料已变化：'+current.errors.join('；'));
   if(current.warnings.length&&!options.duplicateConfirmed)throw failure(409,'IMPORT_CONFIRM_REQUIRED','存在同名内容，请确认只新增');
   const body=current.body;body.media=[];
   for(const [i,f]of row.finals.entries()){
    await tx.query("INSERT INTO media_files(storage_key,original_name,kind,mime_type,size_bytes,uploaded_by,purpose) VALUES (?,?,'image',?,?,?,'business')",[f.storageKey,body.title.slice(0,120)+'-'+f.name.slice(-100),f.info.mime,f.info.sizeBytes,a.id]);
    const [file]=await tx.query('SELECT CAST(LAST_INSERT_ID() AS CHAR) id');body.media.push({id:file.id,sortOrder:i*10});await audit(tx,req,a,'media.upload','media_files',file.id,{kind:'image',sizeBytes:f.info.sizeBytes,source:'zip_import'});
   }
   body.coverMediaId=body.media[0].id;const created=await writers[m.type].createRecord(tx,a,body,req);
   await audit(tx,req,a,'excel.import.row',m.type==='materials'?'materials':'design_plans',created.data.id,{operation:row.operation,batch:m.id,row:row.row,images:body.media.length});
   return {id:created.data.id,images:body.media.length};
  });try{auth.esaCache?.notify();}catch{/* 队列故障不使成功导入失败 */}m.timings.databaseWriteMs=(m.timings.databaseWriteMs||0)+Date.now()-dbStart;row.status='success';row.result=result;row.error=null;row.finals=[];await save(m);await unlink(journal).catch(()=>{});
 }
 async function runImport(m,req,choices){
  const started=Date.now(),done=m.rows.filter(r=>r.status==='success'),todo=choices.map(c=>m.rows.find(r=>r.row===c.row)).filter(r=>r.status!=='success');m.timings??={};
  locks.add(m.id);active.set(m.id,m);m.state='importing';m.error='';m.progress={stage:'导入中',records:done.length,images:done.reduce((n,r)=>n+(r.result?.images||0),0),totalRecords:done.length+todo.length,totalImages:[...done,...todo].reduce((n,r)=>n+r.images.length,0)};await save(m);
  try{for(const choice of choices){const row=m.rows.find(r=>r.row===choice.row);if(row.status==='success')continue;m.progress.current=row.values[0];
    try{await writeRow(m,row,req,choice);}catch(raw){try{await recover(m,row);}catch{throw failure(503,'IMPORT_RESULT_UNKNOWN','写入归属待核实，保留现场，请勿重新上传');}if(row.status!=='success'){row.status='failed';row.error=exposedError(mapped(raw));await save(m);}if([401,403,503,507].includes(raw.status))throw raw;}
    m.progress.records++;await save(m);
   }m.state='completed';m.progress.stage='导入完成';m.timings.importMs=(m.timings.importMs||0)+Date.now()-started;await save(m);
  }catch(e){m.state='paused';m.error=exposedError(e);m.timings.importMs=(m.timings.importMs||0)+Date.now()-started;await save(m);}finally{active.delete(m.id);locks.delete(m.id);}
 }
 const launch=(m,req,work)=>{locks.add(m.id);active.set(m.id,m);setImmediate(()=>void work().catch(async()=>{m.state='paused';m.error='任务状态写入失败，请管理员核查暂存磁盘';await save(m).catch(()=>{});active.delete(m.id);locks.delete(m.id);}));};
 // 与原内容接口复用同一认证、Origin、CSRF及角色门禁。
 const guard=c.guard;
 router.get('/admin/import-limits',guard(),(_req,res)=>ok(res,limits));
 router.get('/admin/import-templates/:type',guard(),async(req,res)=>{if(!['materials','plans'].includes(req.params.type))throw failure(404,'NOT_FOUND','模板不存在');const name=req.params.type==='materials'?'材料批量导入模板.xlsx':'设计方案批量导入模板.xlsx';res.set('Cache-Control','private, no-store');res.download(path.resolve('admin-templates',name),name);});
 router.get('/admin/import-examples/:type',guard(),async(req,res)=>{if(!['materials','plans'].includes(req.params.type))throw failure(404,'NOT_FOUND','示例不存在');const name=req.params.type==='materials'?'材料批量导入示例.zip':'设计方案批量导入示例.zip';res.set('Cache-Control','private, no-store');res.download(path.resolve('admin-templates',name),name);});
 router.post('/admin/excel-imports/:type/uploads',guard(W,true),async(req,res)=>{
  keys(req.body,['name','size']);if(!['materials','plans'].includes(req.params.type)||typeof req.body.name!=='string'||! /\.zip$/i.test(req.body.name)||req.body.name.length>200||!Number.isSafeInteger(req.body.size)||req.body.size<22||req.body.size>limits.zipBytes)throw failure(422,'INVALID_ZIP','请选择符合大小限制的ZIP文件');
  if(receiving||active.size)throw failure(429,'IMPORT_BUSY','已有导入任务正在处理，请稍后再试');
  await ensureRoot();await clean();if((await readdir(root)).length>=30)throw failure(429,'IMPORT_CAPACITY','批次较多，请清理或等待过期');await space(req.body.size);const a=await actor(req,true),session=randomUUID();await mkdir(folder(session),{mode:0o700});
  const m={id:session,owner:String(a.id),type:req.params.type,size:req.body.size,received:0,state:'uploading',created:new Date().toISOString(),expires:Date.now()+limits.ttlHours*3600000,rows:[],timings:{uploadReceiveMs:0}};await save(m);ok(res,view(m),201);
 });
 router.put('/admin/excel-imports/:sessionId/chunks/:offset',guard(W,true),(req,res,next)=>{
  // 在读取请求体之前准入，防止并发片段各占用4MB缓冲；不改变现有认证限流。
  if(receiving||active.size)throw failure(429,'IMPORT_BUSY','已有上传或导入正在处理');receiving++;req.importReceiveStart=Date.now();let released=false;const release=()=>{if(!released){released=true;receiving--;}};res.once('finish',release);res.once('close',release);next();
 },express.raw({type:'application/octet-stream',limit:4_194_304}),async(req,res)=>{
  const m=await load(req,req.params.sessionId);await normalize(m,req);const offset=Number(req.params.offset);if(!Number.isSafeInteger(offset)||offset<0||!Buffer.isBuffer(req.body)||!req.body.length||req.body.length>4_194_304||offset+req.body.length>m.size||m.state!=='uploading')throw failure(400,'INVALID_CHUNK','上传片段无效');
  if(locks.has(m.id)||active.size)throw failure(429,'IMPORT_BUSY','已有上传或导入正在处理');locks.add(m.id);
  try{const file=path.join(folder(m.id),'upload.part'),fd=await open(file,'a+',0o600);try{const size=(await fd.stat()).size;if(offset<size){const old=Buffer.alloc(req.body.length);const n=await fd.read(old,0,old.length,offset);if(n.bytesRead!==old.length||!old.equals(req.body))throw failure(409,'CHUNK_CONFLICT','已上传片段不一致，请勿替换文件');}else{if(offset!==size)throw failure(409,'CHUNK_OFFSET','请从已接收位置继续上传');await space(req.body.length);await fd.writeFile(req.body);await fd.sync();}m.received=(await fd.stat()).size;m.timings??={};m.timings.uploadReceiveMs=(m.timings.uploadReceiveMs||0)+Date.now()-req.importReceiveStart;if(m.received===m.size){m.timings.uploadMs=Date.now()-Date.parse(m.created);m.timings.uploadCompletedAt=new Date().toISOString();}await save(m);ok(res,{id:m.id,received:m.received,size:m.size,timings:m.timings});}finally{await fd.close();}}finally{locks.delete(m.id);}
 });
 router.post('/admin/excel-imports/:sessionId/precheck',guard(W,true),async(req,res)=>{
  keys(req.body,[]);const m=await load(req,req.params.sessionId);await normalize(m,req);if(active.size||locks.has(m.id))throw failure(409,'IMPORT_BUSY','已有任务正在处理');if(m.rows.some(r=>r.status==='success'))throw failure(409,'IMPORT_ALREADY_STARTED','已导入记录的批次不能重新预检，请继续剩余记录');
  if(!['uploading','precheck_failed','ready'].includes(m.state))throw failure(409,'IMPORT_STATE','批次状态不允许预检');if(m.state==='uploading'&&m.received!==m.size)throw failure(409,'UPLOAD_INCOMPLETE','ZIP尚未上传完整');
  locks.add(m.id);active.set(m.id,m);
  try{if(m.state==='uploading')await prepareImportArchive(m,folder(m.id),save);m.state='prechecking';await save(m);launch(m,req,()=>runPrecheck(m,req));ok(res,view(m),202);}catch(e){active.delete(m.id);locks.delete(m.id);throw e;}
 });
 router.get('/admin/excel-imports/:sessionId',guard(),async(req,res)=>{const m=await manifest(req);await normalize(m,req);ok(res,view(m));});
 router.get('/admin/excel-imports/:sessionId/images/:key',guard(),async(req,res)=>{
  keys(req.query,[]);const m=await manifest(req),f=m.rows.flatMap(r=>r.images).find(f=>f.key===req.params.key);if(!f)throw failure(404,'NOT_FOUND','图片不存在');
  res.set({'Content-Type':f.info.mime,'Cache-Control':'private, no-store','Vary':'Cookie','X-Content-Type-Options':'nosniff'});
  if(config.watermarkEnabled!==true){res.sendFile(path.join(folder(m.id),f.key));return;}
  if(!auth.watermark)throw failure(503,'WATERMARK_UNAVAILABLE','水印服务暂不可用');
  const snapshot=await database.transaction(async tx=>{const a=await auth.recheckWeb(tx,req,W);if(String(a.id)!==m.owner||m.expires<=Date.now())throw failure(404,'NOT_FOUND','导入批次不可用');return auth.watermark.snapshot(tx);});
  const file=path.join(folder(m.id),f.key),s=await lstat(file);if(!s.isFile()||s.isSymbolicLink()||s.size>cfg.imageMaxBytes)throw failure(422,'INVALID_MEDIA','预检图片无效');
  const cacheKey=m.id+':'+f.key+':'+s.size+':'+s.mtimeMs+':'+s.ctimeMs+':'+snapshot.fingerprint;
  let output;try{output=await previewCache.get(cacheKey,()=>readFile(file).then(input=>auth.watermark.render(input,{mimeType:f.info.mime,snapshot})));}catch(e){if(e.code==='PREVIEW_BUSY')throw failure(429,'PREVIEW_BUSY','图片预览繁忙，请稍后重试');throw e;}
  res.set({'Content-Length':String(output.length),'X-MMJ-Media-Protection':'watermarked','X-MMJ-Watermark-Version':String(snapshot.version),'ETag':'"watermarked-import-'+createHash('sha256').update(cacheKey).digest('hex')+'"'});
  res.end(req.method==='HEAD'?undefined:output);
 });
 router.post('/admin/excel-imports/:sessionId/commit',guard(W,true),async(req,res)=>{
  keys(req.body,['rows']);const m=await load(req,req.params.sessionId);await normalize(m,req);if(active.size||locks.has(m.id))throw failure(409,'IMPORT_BUSY','已有任务正在处理');if(!['ready','paused','completed'].includes(m.state)||!Array.isArray(req.body.rows)||!req.body.rows.length||req.body.rows.length>500)throw failure(422,'INVALID_IMPORT','请选择预检通过的记录');
  const seen=new Set(),choices=req.body.rows.map(r=>{keys(r,['row','resolutions','duplicateConfirmed']);if(!Number.isInteger(r.row)||seen.has(r.row)||!m.rows.some(x=>x.row===r.row)||typeof r.duplicateConfirmed!=='boolean')throw failure(400,'INVALID_INPUT','导入行选择无效');seen.add(r.row);return {...r,resolutions:safeResolutions(r.resolutions||{})};});
  if(choices.every(r=>m.rows.find(x=>x.row===r.row).status==='success')){ok(res,view(m));return;}
  locks.add(m.id);active.set(m.id,m);
  try{m.state='importing';await save(m);launch(m,req,()=>runImport(m,req,choices));ok(res,view(m),202);}catch(e){active.delete(m.id);locks.delete(m.id);throw e;}
 });
 router.delete('/admin/excel-imports/:sessionId',guard(W,true),async(req,res)=>{keys(req.body??{},[]);const m=await load(req,req.params.sessionId);if(locks.has(m.id)||active.has(m.id))throw failure(409,'IMPORT_BUSY','任务处理中不能清理');locks.add(m.id);try{for(const r of m.rows)await recover(m,r);await rm(folder(m.id),{recursive:true,force:false});res.status(204).end();}finally{locks.delete(m.id);}});
}
