import {Router} from 'express';
import {createHash} from 'node:crypto';
import {M,keys,id,integer,own,text,invalid,missing,failure,mapped,contentType,createContentTools} from './content-common.js';
import {contentMediaDTO,replaceMedia} from './media.js';
import {publicPlanSQL} from './plan-access.js';
const types=['plans','materials','cases'],destinations={material:'materials',plan:'plans',case:'cases'},jumps=['none','home','materials','plans',...Object.keys(destinations)];
const numeric=(a,b)=>BigInt(a)<BigInt(b)?-1:BigInt(a)>BigInt(b)?1:0;
const targetOf=row=>{const type=types.find(t=>row[contentType(t).column]!=null);return type?{type,targetId:String(row[contentType(type).column])}:null;};
const stamp=data=>'"home-'+createHash('sha256').update(JSON.stringify(data)).digest('hex')+'"';
function parse(body){
 keys(body,['items']);if(!Array.isArray(body.items)||body.items.length>100)throw invalid();const seen=new Set(),relations=new Set();
 return body.items.map(item=>{
  keys(item,['id','kind','type','targetId','title','jumpType','enabled','sortOrder','bannerMediaId']);if(!['banner','recommendation'].includes(item.kind)||typeof item.enabled!=='boolean')throw invalid();
  const v={kind:item.kind,type:item.type,enabled:item.enabled,sortOrder:integer(item.sortOrder)};
  if(own(item,'id')){v.id=id(item.id);if(seen.has(v.id))throw invalid();seen.add(v.id);}
  if(v.kind==='recommendation'){if(!types.includes(v.type)||['title','jumpType','bannerMediaId'].some(k=>own(item,k)))throw invalid();v.targetId=id(item.targetId);const k=v.type+':'+v.targetId;if(relations.has(k))throw invalid();relations.add(k);}
  else if(v.type==='custom'){v.title=text(item.title,160);v.jumpType=item.jumpType;if(!jumps.includes(v.jumpType))throw invalid();if(destinations[v.jumpType])v.targetId=id(item.targetId);else if(own(item,'targetId'))throw invalid();v.bannerMediaId=id(item.bannerMediaId);}
  else{if(!['materials','plans'].includes(v.type)||['title','jumpType','bannerMediaId'].some(k=>own(item,k)))throw invalid();v.targetId=id(item.targetId);}return v;
 });
}
const destination=v=>v.kind==='recommendation'?{type:v.type,targetId:v.targetId}:v.type==='custom'?(destinations[v.jumpType]?{type:destinations[v.jumpType],targetId:v.targetId}:null):{type:v.type,targetId:v.targetId};
export function createHome(config,database,auth){
 const router=Router(),{ok,audit}=createContentTools(config,database,auth),guard=(write=false)=>auth.requireIdentity({channel:'web',roles:M,write});
 async function read(tx,admin){
  const rows=await tx.query('SELECT * FROM home_items ORDER BY sort_order,id'),items=[];
  for(const row of rows){
   if(!admin&&!row.enabled)continue;const t=targetOf(row),[target]=t?await tx.query('SELECT id,title,description,state'+(t.type==='plans'?',public_description':'')+' FROM '+contentType(t.type).table+' WHERE id=?',[t.targetId]):[];
   const custom=row.kind==='banner'&&row.banner_type==='custom',reasons=[],warnings=[];if(!row.enabled)reasons.push('ITEM_DISABLED');if(t&&(!target||target.state!=='normal'))reasons.push(!target?'TARGET_UNAVAILABLE':target.state==='archived'?'TARGET_ARCHIVED':'TARGET_DELETED');
   if(t?.type==='plans'){const [ready]=await tx.query('SELECT p.id FROM design_plans p WHERE p.id=? AND '+publicPlanSQL('p'),[t.targetId]);if(!ready)reasons.push('PUBLIC_PREVIEW_NOT_READY');}
   let cover=null,media=null,bannerMediaId=null;
   if(custom){const refs=await tx.query('SELECT f.* FROM media_refs r JOIN media_files f ON f.id=r.media_id WHERE r.home_item_id=? ORDER BY r.id',[row.id]);bannerMediaId=refs.length===1&&refs[0].purpose==='business'?String(refs[0].id):null;if(refs.length===1&&await auth.media.businessAvailable(refs[0]))media=(await contentMediaDTO(tx,'home',String(row.id))).media[0]??null;if(!media)reasons.push('BANNER_MEDIA_UNAVAILABLE');if(media?.kind==='image')cover=media;}
   else if(target&&target.state!=='deleted'){const candidate=(await contentMediaDTO(tx,t.type,t.targetId)).cover;if(candidate){const [file]=await tx.query('SELECT * FROM media_files WHERE id=?',[candidate.id]);if(await auth.media.imageAvailable(file))cover=candidate;}media=cover;if(!cover){if(row.kind==='banner')reasons.push('BANNER_MEDIA_UNAVAILABLE');else warnings.push('COVER_UNAVAILABLE');}}
   const available=reasons.length===0;if(!admin&&!available)continue;const hidden=target?.state==='deleted';if(hidden){cover=null;media=null;}
   items.push({id:String(row.id),kind:row.kind,type:custom?'custom':t?.type,targetId:t?.targetId??null,title:custom?(hidden?'关联目标已删除':row.custom_title):(target?.state!=='deleted'?target?.title:'')||'',description:custom?'':(target?.state!=='deleted'?(t?.type==='plans'&&!admin?target?.public_description:target?.description):'')||'',jumpType:row.kind==='banner'?row.jump_type:null,sortOrder:row.sort_order,cover,media,...(admin?{enabled:Boolean(row.enabled),bannerMediaId,targetState:t?(target?.state??'unavailable'):'not_applicable',available,unavailableReasons:reasons,warnings}:{})});
  }return admin?{items}:{banners:items.filter(i=>i.kind==='banner'),recommendations:items.filter(i=>i.kind==='recommendation')};
 }
 router.get('/home',async(req,res)=>{keys(req.query,['schema']);if(own(req.query,'schema')&&req.query.schema!=='2')throw invalid();const data=await database.transaction(tx=>read(tx,false));
  // 已上传1.6.2不认识无目标和视频；默认维持旧客户端安全可读取的子集。
  if(req.query.schema!=='2')data.banners=data.banners.flatMap(r=>{const type=r.type==='custom'?destinations[r.jumpType]:r.type;return type&&r.targetId&&r.media?.kind==='image'?[{...r,type}]:[];});ok(res,data);
 });
 router.get('/admin/home',guard(),async(req,res)=>{keys(req.query,[]);const data=await database.transaction(async tx=>{await auth.recheckWeb(tx,req,M);return read(tx,true);});res.set('ETag',stamp(data));ok(res,data);});
 router.put('/admin/home',guard(true),async(req,res)=>{
  keys(req.query,[]);const input=parse(req.body),expected=req.get('if-match');if(!expected)throw failure(428,'PRECONDITION_REQUIRED','请重新读取首页版本后保存');if(!/^"home-[a-f0-9]{64}"$/.test(expected))throw failure(412,'VERSION_CONFLICT','首页版本无效，请重新读取');let result;
  for(let attempt=0;;attempt++)try{result=await database.transaction(async tx=>{
   const actor=await auth.recheckWrite(tx,req,M),old=await tx.query('SELECT * FROM home_items ORDER BY id FOR UPDATE'),byId=new Map(old.map(r=>[String(r.id),r]));for(const v of input)if(v.id&&!byId.has(v.id))throw missing();
   const targets=new Map();for(const type of types){const wanted=[...new Set([...old.map(targetOf),...input.map(destination)].filter(v=>v?.type===type).map(v=>v.targetId))].sort(numeric);for(const targetId of wanted){const [row]=await tx.query('SELECT id,state FROM '+contentType(type).table+' WHERE id=? FOR UPDATE',[targetId]);targets.set(type+':'+targetId,row);}}
   const oldRefs=await tx.query('SELECT r.* FROM media_refs r JOIN home_items h ON h.id=r.home_item_id ORDER BY r.media_id,r.id');const mediaIds=[...new Set([...oldRefs.map(r=>String(r.media_id)),...input.filter(v=>v.type==='custom').map(v=>v.bannerMediaId)])].sort(numeric),files=new Map();for(const mediaId of mediaIds){const [f]=await tx.query('SELECT * FROM media_files WHERE id=? FOR UPDATE',[mediaId]);files.set(mediaId,f);}
   if(stamp(await read(tx,true))!==expected)throw failure(412,'VERSION_CONFLICT','首页或关联内容已变化，请重新读取，未覆盖他人修改');
   for(const v of input){const t=destination(v),previous=v.id?byId.get(v.id):null,prior=previous?targetOf(previous):null;const unchanged=previous&&previous.kind===v.kind&&prior?.type===t?.type&&prior?.targetId===t?.targetId&&previous.banner_type===(v.kind==='banner'?(v.type==='custom'?'custom':v.type==='materials'?'material':'plan'):null);const target=t?targets.get(t.type+':'+t.targetId):null;if(t&&(!target||target.state!=='normal')&&!(unchanged&&!v.enabled))throw failure(422,'INVALID_TARGET','启用或替换的首页目标必须存在且公开');if(v.type==='custom'&&!await auth.media.businessAvailable(files.get(v.bannerMediaId)))throw failure(422,'INVALID_MEDIA','自定义轮播仅可使用有效business图片或MP4');if(v.kind==='banner'&&v.type!=='custom'&&v.enabled){const media=(await contentMediaDTO(tx,t.type,t.targetId)).cover;const [file]=media?await tx.query('SELECT * FROM media_files WHERE id=?',[media.id]):[];if(!await auth.media.imageAvailable(file))throw failure(422,'INVALID_MEDIA','关联内容需要有效的公开封面图');}}
   const changed=[],removed=old.filter(r=>!input.some(v=>v.id===String(r.id)));for(const row of removed){await tx.query('DELETE FROM media_refs WHERE home_item_id=?',[row.id]);await tx.query('DELETE FROM home_items WHERE id=?',[row.id]);changed.push(String(row.id));}
   for(const v of input){const t=destination(v),values=types.map(type=>t?.type===type?t.targetId:null),custom=v.kind==='banner'&&v.type==='custom',mode=v.kind==='recommendation'?null:custom?'custom':v.type==='materials'?'material':'plan',jump=v.kind==='recommendation'?null:custom?v.jumpType:v.type==='materials'?'material':'plan',fields=[v.kind,...values,v.enabled?1:0,v.sortOrder,mode,custom?v.title:null,jump];let itemId=v.id;if(!itemId){const inserted=await tx.query('INSERT INTO home_items(kind,plan_id,material_id,case_id,enabled,sort_order,banner_type,custom_title,jump_type) VALUES (?,?,?,?,?,?,?,?,?)',fields);itemId=String(inserted.insertId);}else await tx.query('UPDATE home_items SET kind=?,plan_id=?,material_id=?,case_id=?,enabled=?,sort_order=?,banner_type=?,custom_title=?,jump_type=? WHERE id=?',[...fields,itemId]);await replaceMedia(tx,'home',itemId,{media:custom?[{id:v.bannerMediaId,sortOrder:0}]:[],coverMediaId:custom&&files.get(v.bannerMediaId).kind==='image'?v.bannerMediaId:null},actor);changed.push(itemId);}
   if(changed.length)await audit(tx,req,actor,'home.save','home_items',null,{changedItemIds:changed,removedItemIds:removed.map(r=>String(r.id)),itemCount:input.length});return {data:await read(tx,true),changed};
  });break;}catch(raw){if(attempt===0&&['ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT'].includes(raw.code))continue;throw mapped(raw);}for(const itemId of result.changed)auth.media.revokeOwner('home',itemId);res.set('ETag',stamp(result.data));ok(res,result.data);
 });return router;
}
