import {Router} from 'express';
import multer from 'multer';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {mkdir,lstat,realpath,readFile,open,unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import {validateMedia} from './media-validation.js';
import {contactRegion} from './contact-details.js';
import {failure,keys,invalid,missing,createContentTools} from './content-common.js';
// 沿用accounts.display_name、media_files与现有挂载，无新表或公开头像目录。
export function createCustomerProfile(config,database,auth,{wechatRequest=fetch}={}){
 const router=Router(),{ok}=createContentTools(config,database,auth);
 const guard=auth.requireMini||auth.requireIdentity({channel:'mini',roles:['customer']});
 let credential,credentialPending,active=0;
 const unavailable=()=>failure(503,'CONTENT_CHECK_UNAVAILABLE','微信内容安全检查暂不可用，未保存资料，请稍后重试');
 async function json(url,options={}){
  try{const r=await wechatRequest(url,{...options,redirect:'error',signal:AbortSignal.timeout(8000)});if(!r.ok)throw unavailable();const text=await r.text();if(text.length>16384)throw unavailable();const data=JSON.parse(text);if([40001,40014,42001].includes(data.errcode))credential=null;return data;}catch{throw unavailable();}
 }
 async function accessToken(){
  if(credential&&credential.until>Date.now())return credential.value;if(credentialPending)return credentialPending;
  credentialPending=(async()=>{const raw=config.auth;if(!raw?.WECHAT_APP_ID||!raw?.WECHAT_APP_SECRET)throw unavailable();
   const u=new URL('https://api.weixin.qq.com/cgi-bin/stable_token');
   const data=await json(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({grant_type:'client_credential',appid:raw.WECHAT_APP_ID,secret:raw.WECHAT_APP_SECRET,force_refresh:false})});
   if(typeof data.access_token!=='string'||!Number.isFinite(data.expires_in)||data.expires_in<120)throw unavailable();credential={value:data.access_token,until:Date.now()+(data.expires_in-60)*1000};return credential.value;
  })().finally(()=>{credentialPending=null;});return credentialPending;
 }
 async function check(nickname,file,account){
  if(!nickname&&!file)return;const token=await accessToken();
  if(nickname){const body=await json('https://api.weixin.qq.com/wxa/msg_sec_check?access_token='+encodeURIComponent(token),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:2,scene:1,openid:account.wx_openid,content:nickname,nickname})});
   if(body.errcode===87014||body.result?.suggest==='risky'||body.result?.suggest==='review')throw failure(422,'CONTENT_REJECTED','昵称未通过内容安全检查');if(body.errcode!==0||body.result?.suggest!=='pass')throw unavailable();}
  if(file){const form=new FormData();form.append('media',new Blob([file.bytes],{type:file.mime}),'avatar.'+file.ext);
   const body=await json('https://api.weixin.qq.com/wxa/img_sec_check?access_token='+encodeURIComponent(token),{method:'POST',body:form});
   if(body.errcode===87014)throw failure(422,'CONTENT_REJECTED','头像未通过内容安全检查');if(body.errcode!==0)throw unavailable();}
 }
 async function storage(){const base=path.resolve(config.media.dir);if((await lstat(base)).isSymbolicLink()||await realpath(base)!==base)throw unavailable();const root=path.join(base,'avatars');await mkdir(root,{recursive:true,mode:0o700});const s=await lstat(root);if(!s.isDirectory()||s.isSymbolicLink()||await realpath(root)!==root)throw unavailable();return root;}
 const avatarRow=async(tx,account)=>{const [r]=await tx.query("SELECT id,storage_key,mime_type,size_bytes FROM media_files WHERE uploaded_by=? AND purpose='avatar' AND state='ready' ORDER BY id DESC LIMIT 1",[account]);return r;};
 const mainlandPhone=/^1[3-9]\d{9}$/;
 const requireContactPhone=value=>{if(!value)throw failure(422,'CONTACT_PHONE_REQUIRED','请填写联系电话');if(!mainlandPhone.test(value))throw failure(422,'INVALID_CONTACT_PHONE','请输入正确的11位手机号码');return value;};
 const requireContactRegion=value=>{const region=contactRegion(value);if(!region)throw failure(422,'CONTACT_REGION_REQUIRED','请选择所在地区');return region;};
 const details=a=>{let region=a.profile_region;if(typeof region==='string'){try{region=JSON.parse(region);}catch{region=null;}}const phoneValid=mainlandPhone.test(a.contact_phone||'');return {region:Array.isArray(region)?region:[],gender:a.profile_gender||'undisclosed',maskedPhone:a.contact_phone?String(a.contact_phone).replace(/.(?=.{4})/g,'*'):null,phoneProvided:!!a.contact_phone,contactPhoneValid:phoneValid,contactCompleted:phoneValid&&!!contactRegion(region),phoneVerified:false,profileCompleted:!!a.profile_completed_at};};
 router.get('/me/profile',guard,async(req,res)=>{keys(req.query,[]);const a=req.identity.account,row=await avatarRow(database,a.id);ok(res,{id:String(a.id),accountCode:a.account_code,displayName:a.display_name,avatarVersion:row?String(row.id):null,...details(a),profileCompleted:!!a.profile_completed_at||!!a.display_name?.trim()||!!row});});
 router.get('/me/avatar',guard,async(req,res)=>{keys(req.query,['version']);if(req.query.version&&!/^[1-9]\d{0,19}$/.test(req.query.version))throw invalid();const row=await avatarRow(database,req.identity.account.id);if(!row||req.query.version&&req.query.version!==String(row.id))throw missing();
  if(!/^[a-f0-9-]{36}\.(png|jpg|webp)$/.test(row.storage_key)||!['image/jpeg','image/png','image/webp'].includes(row.mime_type))throw missing();
  const file=path.join(await storage(),row.storage_key),handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);try{const s=await handle.stat();if(!s.isFile()||s.size!==Number(row.size_bytes)||await realpath(file)!==file)throw missing();res.set({'Content-Type':row.mime_type,'Content-Length':String(s.size),'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin'});res.end(await handle.readFile());}finally{await handle.close();}
 });
 router.post('/me/profile',guard,async(req,res)=>{
  keys(req.query,[]);if(!req.is('multipart/form-data'))throw invalid();if(active>=2)throw failure(429,'UPLOAD_BUSY','资料保存繁忙，请稍后重试');active++;
  let saved,temp,savedOwned=false,committed=false,transactionStarted=false,rollbackConfirmed=false,timedOut=false;const timer=setTimeout(()=>{timedOut=true;req.destroy();},40000).unref();
  try{
   if(Number(req.get('content-length')||0)>1100000)throw failure(413,'FILE_TOO_LARGE','头像不得超过1MB');
   const receiver=multer({storage:multer.memoryStorage(),limits:{fileSize:1048576,files:1,fields:4,parts:5,fieldSize:512,fieldNameSize:32}}).single('avatar');
   await new Promise((resolve,reject)=>{const aborted=()=>reject(invalid());req.once('aborted',aborted);receiver(req,res,e=>{req.removeListener('aborted',aborted);e?reject(e):resolve();});});keys(req.body,['nickname','region','gender','contactPhone']);
   const nickname=typeof req.body.nickname==='string'?req.body.nickname.trim().normalize('NFC'):null;
   if(nickname===null||[...nickname].length>20||/[\p{Cc}\p{Cf}<>]/u.test(nickname))throw invalid();
   let region,gender,contactPhone;
   if(Object.hasOwn(req.body,'region'))region=requireContactRegion(req.body.region);
   if(Object.hasOwn(req.body,'gender')){gender=req.body.gender;if(!['undisclosed','male','female'].includes(gender))throw invalid();}
   if(Object.hasOwn(req.body,'contactPhone')){if(typeof req.body.contactPhone!=='string'||req.body.contactPhone.length>32)throw failure(422,'INVALID_CONTACT_PHONE','请输入正确的11位手机号码');contactPhone=requireContactPhone(req.body.contactPhone.trim());}
   else requireContactPhone(req.identity.account.contact_phone);
   requireContactRegion(region===undefined?req.identity.account.profile_region:region);
   const root=await storage();let info;
   if(req.file){temp=path.join(root,'.'+randomUUID()+'.pending');await import('node:fs/promises').then(fs=>fs.writeFile(temp,req.file.buffer,{flag:'wx',mode:0o600}));
    try{info=await validateMedia(temp,{imageMaxBytes:1048576,videoMaxBytes:1048576});}catch{throw failure(422,'INVALID_AVATAR','头像格式或大小不符合要求');}if(info.kind!=='image'||info.width>750||info.height>750)throw failure(422,'INVALID_AVATAR','头像需为不超过750像素的PNG、JPEG或WebP图片');
    await check(nickname,{bytes:req.file.buffer,mime:info.mime,ext:info.ext},req.identity.account);
    saved=path.join(root,randomUUID()+'.'+info.ext);const handle=await open(saved,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);savedOwned=true;try{await handle.writeFile(req.file.buffer);await handle.sync();}finally{await handle.close();}await unlink(temp);temp=null;
   }else await check(nickname,null,req.identity.account);
   if(timedOut||req.aborted)throw invalid();
   transactionStarted=true;
   const value=await database.transaction(async tx=>{const a=await auth.recheckCustomer(tx,req);requireContactPhone(contactPhone===undefined?a.contact_phone:contactPhone);requireContactRegion(region===undefined?a.profile_region:region);const fields=['display_name=?','profile_completed_at=COALESCE(profile_completed_at,UTC_TIMESTAMP(3))'],values=[nickname];
    if(region!==undefined){fields.push('profile_region=?');values.push(region.length?JSON.stringify(region):null);a.profile_region=region;}
    if(gender!==undefined){fields.push('profile_gender=?');values.push(gender);a.profile_gender=gender;}
    if(contactPhone!==undefined){fields.push('contact_phone=?');values.push(contactPhone||null);a.contact_phone=contactPhone||null;}
    values.push(a.id);await tx.query('UPDATE accounts SET '+fields.join(',')+' WHERE id=?',values);a.profile_completed_at=true;let row=await avatarRow(tx,a.id);
    if(info){await tx.query("UPDATE media_files SET state='deleted' WHERE uploaded_by=? AND purpose='avatar' AND state='ready'",[a.id]);await tx.query("INSERT INTO media_files(storage_key,original_name,kind,mime_type,size_bytes,uploaded_by,purpose) VALUES (?,'mmj-avatar','image',?,?,?,'avatar')",[path.basename(saved),info.mime,info.sizeBytes,a.id]);row=await avatarRow(tx,a.id);}
    return {id:String(a.id),accountCode:a.account_code,displayName:nickname,avatarVersion:row?String(row.id):null,...details(a)};});committed=true;ok(res,value);
  }catch(e){rollbackConfirmed=e.transactionOutcome==='rolled_back';if(e instanceof multer.MulterError)throw failure(e.code==='LIMIT_FILE_SIZE'?413:400,'INVALID_PROFILE_UPLOAD','头像或资料超出限制');throw e;}
  finally{clearTimeout(timer);active--;if(temp)await unlink(temp).catch(()=>{});if(savedOwned&&!committed&&(!transactionStarted||rollbackConfirmed))await unlink(saved).catch(()=>{});}
 });return router;
}
