import {allocateAccountCode,validAccountCode} from './account-codes.js';
import { Router } from 'express';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { hashPassword, verifyPassword, validPassword, validNewPassword } from './passwords.js';
import {slidingLimit,adminRequestClass} from './request-limits.js';

export class AuthError extends Error {
  constructor(status,code,message){super(message);this.status=status;this.code=code;}
}
const error=(status,code,message)=>new AuthError(status,code,message);
const backendRoles=['employee','admin','super_admin','designer'];
const miniRoles=['customer',...backendRoles];
const digest=token=>createHash('sha256').update(token).digest();
const cookieName='__Host-mmj_session';
const lanCookieName='mmj_lan_session';
const cookieFlags={secure:true,httpOnly:true,sameSite:'strict',path:'/'};
const webCookie=req=>({name:req.secure?cookieName:lanCookieName,flags:{...cookieFlags,secure:Boolean(req.secure||req.mmjProxyHttps)}});
function privateIPv4(value){const v=value.split('.');if(v.length!==4||v.some(n=>!/^\d{1,3}$/.test(n)||String(Number(n))!==n||Number(n)>255))return false;const [a,b]=v.map(Number);return a===10||a===127||(a===172&&b>=16&&b<=31)||(a===192&&b===168);}
export function lanAdminOrigins(value=''){
 return value.split(',').map(v=>v.trim()).filter(Boolean).map(v=>{let u;try{u=new URL(v);}catch{throw error(503,'AUTH_NOT_CONFIGURED','内网后台来源配置无效');}if(u.protocol!=='http:'||!privateIPv4(u.hostname)||u.username||u.password||u.pathname!=='/'||u.search||u.hash||u.origin!==v)throw error(503,'AUTH_NOT_CONFIGURED','内网后台仅允许明确的本机或私有IPv4来源');return u.origin;});
}
export function proxyHttpsOrigins(value=''){
 return value.split(',').map(v=>v.trim()).filter(Boolean).map(v=>{let u;try{u=new URL(v);}catch{throw error(503,'AUTH_NOT_CONFIGURED','后台HTTPS代理来源配置无效');}if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash||u.origin!==v)throw error(503,'AUTH_NOT_CONFIGURED','后台HTTPS代理必须使用明确的HTTPS来源');return u.origin;});
}
// 小程序加权标记（查看设计方案）随微信登录、账密登录和 /me 返回，供客户端判定「首页/灵感」可见性。
const publicUser=a=>({id:String(a.id),role:a.role,status:a.status,displayName:a.display_name,accountCode:a.account_code,...(a.role==='customer'?{canViewDesigns:Boolean(a.can_view_designs)}:{loginName:a.login_name,mustChangePassword:Boolean(a.must_change_password)})});
// mini通道的后台员工账号以客户形态对外暴露：只授予灵感访问权，绝不返回后台角色或web凭据。
const miniUser=a=>a.role==='customer'?publicUser(a):{id:String(a.id),accountCode:a.account_code,role:'customer',status:a.status,displayName:a.display_name||a.login_name,canViewDesigns:true};
const invalid=()=>error(400,'INVALID_INPUT','请求参数无效');
function objectBody(body,keys){if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!keys.includes(k)))throw invalid();}
function settings(raw={}) {
 const integer=(name,fallback,min,max)=>{
   const text=raw[name]||String(fallback);if(!/^\d+$/.test(text)||Number(text)<min||Number(text)>max)throw error(503,'AUTH_NOT_CONFIGURED','认证配置不可用');return Number(text);
 };
 return {webHours:integer('AUTH_WEB_TTL_HOURS',8,1,24),miniDays:integer('AUTH_MINI_TTL_DAYS',7,1,30),failLimit:integer('LOGIN_FAIL_LIMIT',5,1,10),lockMinutes:integer('LOGIN_LOCK_MINUTES',15,1,1440),loginLimit:integer('LOGIN_IP_LIMIT_PER_MINUTE',30,1,100),apiLimit:integer('API_RATE_LIMIT_PER_MINUTE',120,1,1000),wechatTimeout:integer('WECHAT_TIMEOUT_MS',5000,100,10000)};
}
// 单进程有界计数。容量满拒绝新键，不以驱逐活跃键绕过限流，不创建后台任务。
export function boundedCounter(clock=Date.now,capacity=10000){
 const entries=new Map();
 return {take(key,limit,windowMs){
   const now=clock();let entry=entries.get(key);
   if(entry&&entry.until<=now){entries.delete(key);entry=null;}
   if(!entry){
     if(entries.size>=capacity){for(const [k,v] of entries){if(v.until<=now)entries.delete(k);}}
     if(entries.size>=capacity)return false;
     entry={count:0,until:now+windowMs};entries.set(key,entry);
   }
   entry.count=Math.min(entry.count+1,limit+1);return entry.count<=limit;
 },size:()=>entries.size};
}
function credential(req){
 const header=req.get('authorization');
 const values=(req.get('cookie')||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(cookieName+'=')||s.startsWith(lanCookieName+'='));
 if(values.length>1 || (header&&values.length))throw invalid();
 if(header){const m=/^Bearer ([a-f0-9]{64})$/.exec(header);if(!m)throw invalid();return {channel:'mini',token:m[1]};}
 if(values.length){const name=webCookie(req).name;if(!values[0].startsWith(name+'='))throw invalid();const token=values[0].slice(name.length+1);if(!/^[a-f0-9]{64}$/.test(token))throw invalid();return {channel:'web',token};}
 return null;
}
export function createAuth(config,database,{wechatRequest=fetch,clock=Date.now}={}) {
 const raw=config.auth||{},router=Router();
 const allowedLAN=lanAdminOrigins(raw.ADMIN_LAN_HTTP_ORIGINS);
 const allowedProxyHttps=proxyHttpsOrigins(raw.ADMIN_PROXY_HTTPS_ORIGINS);
 const loginIPs=boundedCounter(clock), apiIPs=boundedCounter(clock), unknownFailures=boundedCounter(clock),adminRequests=slidingLimit(clock);
 function webRequest(req,write=false){
   if(!req.secure){
     const expected='http://'+req.get('host');
     if(!allowedLAN.includes(expected))throw error(400,'HTTPS_REQUIRED','仅指定内网地址允许HTTP后台访问');
     const origin=req.get('origin');
     // 已批准的本机/内网入口可由精确HTTPS站点代理；不信任任意Host或转发头。
     const proxyHttps=Boolean(origin&&allowedProxyHttps.includes(origin));
     if((write&&!origin)||(origin&&origin!==expected&&!proxyHttps)||req.get('sec-fetch-site')==='cross-site')throw error(403,'ORIGIN_DENIED','请求来源不允许');
     if(proxyHttps)req.mmjProxyHttps=true;
     return;
   }
   let base;
   try{base=new URL(raw.PUBLIC_BASE_URL);}catch{throw error(503,'AUTH_NOT_CONFIGURED','后台HTTPS来源尚未配置');}
   if(base.protocol!=='https:'||base.username||base.password||base.pathname!=='/'||base.search||base.hash)throw error(503,'AUTH_NOT_CONFIGURED','后台HTTPS来源配置无效');
   if(!req.secure)throw error(400,'HTTPS_REQUIRED','后台认证必须通过HTTPS');
   const origin=req.get('origin');
   if((write&&origin!==base.origin)||(origin&&origin!==base.origin)||req.get('sec-fetch-site')==='cross-site')throw error(403,'ORIGIN_DENIED','请求来源不允许');
 }
 function csrf(req,a){
   const value=req.get('x-csrf-token');
   if(!value||!/^[a-f0-9]{64}$/.test(value)||!Buffer.isBuffer(a.csrf_token)||a.csrf_token.length!==32||!timingSafeEqual(Buffer.from(value,'hex'),a.csrf_token))throw error(403,'CSRF_DENIED','请求校验失败');
 }
 async function audit(tx,req,action,result,accountId=null,reason=null){
   await tx.query('INSERT INTO audit_logs(actor_account_id,action,target_type,target_id,result,request_id,ip,details) VALUES (?,?,?,?,?,?,INET6_ATON(?),?)',
     [accountId,action,'accounts',accountId,result,req.res.locals.requestId,req.ip,JSON.stringify(reason?{reason}: {})]);
 }
 async function session(tx,c,lock=false){
   const rows=await tx.query(`SELECT a.*,s.channel,s.csrf_token,s.expires_at FROM auth_sessions s JOIN accounts a ON a.id=s.account_id WHERE s.token_hash=?${lock?' FOR UPDATE':''}`,[digest(c.token)]);
   return rows[0];
 }
 function validSession(a){return a&&a.status==='active'&&new Date(a.expires_at).getTime()>clock()&&((a.channel==='mini'&&miniRoles.includes(a.role))||(a.channel==='web'&&backendRoles.includes(a.role)));}
 function requireIdentity({channel,roles,allowPasswordChange=false,write=false}={}){
   return async(req,_res,next)=>{try{
     const c=credential(req);if(!c)throw error(401,'UNAUTHORIZED','请先登录');
     const a=await session(database,c);
     if(!validSession(a))throw error(401,'UNAUTHORIZED','登录已失效');
     if(c.channel!==a.channel || (channel&&channel!==a.channel)||(roles&&!roles.includes(a.role)))throw error(403,'FORBIDDEN','无权访问');
     if(a.channel==='web'){
       webRequest(req,write);if(write)csrf(req,a);
       if(a.must_change_password&&!allowPasswordChange)throw error(403,'PASSWORD_CHANGE_REQUIRED','请先修改密码');
     }
     req.identity={account:a,credential:c};next();
   }catch(e){next(e);}};
 }
 async function newSession(tx,a,channel,cfg){
   const token=randomBytes(32).toString('hex'),csrfToken=channel==='web'?randomBytes(32):null;
   const expiresAt=new Date(clock()+(channel==='web'?cfg.webHours*3600000:cfg.miniDays*86400000));
   await tx.query('INSERT INTO auth_sessions(token_hash,account_id,channel,csrf_token,expires_at) VALUES (?,?,?,?,?)',[digest(token),a.id,channel,csrfToken,expiresAt]);
   return {token,csrfToken:csrfToken?.toString('hex'),expiresAt:expiresAt.toISOString()};
 }
 const ok=(req,res,data)=>res.json({data,requestId:res.locals.requestId});
 const loginLimit=req=>{const cfg=settings(raw);if(!loginIPs.take(req.ip,cfg.loginLimit,60000)){req.res.set('Retry-After','60');throw error(429,'LOGIN_LIMITED','登录请求过多，请稍后重试');}return cfg;};
 const clientLimit=(req,res,cfg,account=null)=>{
  // 只使用已验证的数据库账号；无效/伪造Bearer不能生成任意新额度。
  // 原有120次/分钟额度不变，媒体读取独立，且不信任转发头。
  const media=['GET','HEAD'].includes(req.method)&&(/^\/media\/[1-9]\d{0,19}\/content$/.test(req.path)||req.path==='/me/avatar');
  const scope=(account?'customer':'guest')+(media?'-media':'-business');
  res.set('X-RateLimit-Scope',scope);
  if(!apiIPs.take(scope+':'+(account?account.id:req.ip),cfg.apiLimit,60000)){
   res.set({'Retry-After':'60','X-RateLimit-Source':'mmj-node'});throw error(429,'RATE_LIMITED','请求过多，请稍后重试');
  }
 };
 router.use(async(req,res,next)=>{try{
  const cfg=settings(raw);let c;try{c=credential(req);}catch(e){clientLimit(req,res,cfg);throw e;}
  if(c){
   const a=await session(database,c);
   if(c.channel==='mini'&&validSession(a)&&a.channel==='mini'){
    clientLimit(req,res,cfg,a);return next();
   }
   if(c.channel==='web'&&validSession(a)&&a.channel==='web'){
    webRequest(req,!['GET','HEAD','OPTIONS'].includes(req.method));
    const group=adminRequestClass(req.method,req.path);
    // 有效后台身份的普通业务不计次数；接口自身继续检查RBAC、CSRF和并发版本。
    // 必须在旧IP计数器前返回，避免公司出口/代理共享额度再次拦截后台。
    if(group==='business'){res.set('X-RateLimit-Scope','admin-business-unlimited');return next();}
    const windows=group==='security'?[{ms:60000,max:30}]:group==='media'?[{ms:10000,max:240},{ms:60000,max:1200}]:[{ms:10000,max:40},{ms:60000,max:240}];
    const result=adminRequests.take(group+':'+a.id,windows);res.set('X-RateLimit-Scope','admin-'+group);
    if(!result.allowed){res.set('Retry-After',String(result.retryAfter));res.set('X-RateLimit-Source','mmj-node');throw error(429,'ADMIN_RATE_LIMITED','操作较频繁，请在'+result.retryAfter+'秒后重试');}
    return next();
   }
  }
  clientLimit(req,res,cfg);next();
 }catch(e){next(e);}});

 async function wechatIdentity(code,cfg){
   if(!/^wx[a-fA-F0-9]{16}$/.test(raw.WECHAT_APP_ID||'')||!raw.WECHAT_APP_SECRET)throw error(503,'WECHAT_NOT_CONFIGURED','微信登录尚未配置');
   const url=new URL('https://api.weixin.qq.com/sns/jscode2session');
   url.search=new URLSearchParams({appid:raw.WECHAT_APP_ID,secret:raw.WECHAT_APP_SECRET,js_code:code,grant_type:'authorization_code'}).toString();
   const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),cfg.wechatTimeout);
   try{
     const response=await wechatRequest(url,{signal:abort.signal,redirect:'error'});
     if(!response.ok)throw error(503,'WECHAT_UNAVAILABLE','微信登录暂不可用');
     const reader=response.body?.getReader();if(!reader)throw error(502,'WECHAT_INVALID_RESPONSE','微信登录响应无效');
     const chunks=[];let size=0;
     while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>4096){await reader.cancel();throw error(502,'WECHAT_INVALID_RESPONSE','微信登录响应无效');}chunks.push(Buffer.from(value));}
     let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw error(502,'WECHAT_INVALID_RESPONSE','微信登录响应无效');}
     if(!body||typeof body!=='object'||Array.isArray(body))throw error(502,'WECHAT_INVALID_RESPONSE','微信登录响应无效');
     if(body.errcode!==undefined&&body.errcode!==0){
       if(body.errcode===40029||body.errcode===40163)throw error(401,'WECHAT_LOGIN_FAILED','微信登录凭据无效');
       if(body.errcode===45011)throw error(429,'WECHAT_LIMITED','微信登录请求过多');
       throw error(503,'WECHAT_UNAVAILABLE','微信登录暂不可用');
     }
     if(typeof body.openid!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(body.openid))throw error(502,'WECHAT_INVALID_RESPONSE','微信登录响应无效');
     return body.openid; // 不保存/返回微信session_key、unionid或原始响应。
   }catch(e){if(e instanceof AuthError)throw e;if(abort.signal.aborted)throw error(504,'WECHAT_TIMEOUT','微信登录请求超时');throw error(503,'WECHAT_UNAVAILABLE','微信登录暂不可用');}
   finally{clearTimeout(timer);}
 }
 router.post('/auth/wechat',async(req,res)=>{
   const cfg=loginLimit(req);objectBody(req.body,['code']);
   // code只作有界可打印ASCII校验，交给URLSearchParams编码；不臆定平台票据仅含字母数字。
   if(typeof req.body.code!=='string'||! /^[\x21-\x7E]{1,256}$/.test(req.body.code))throw invalid();
   let openid;
   try{openid=await wechatIdentity(req.body.code,cfg);}catch(e){await database.transaction(tx=>audit(tx,req,'auth.wechat.login','failure',null,e.code||'UPSTREAM_FAILED'));throw e;}
   const establish=()=>database.transaction(async tx=>{
     let [a]=await tx.query('SELECT * FROM accounts WHERE wx_appid=? AND wx_openid=? FOR UPDATE',[raw.WECHAT_APP_ID,openid]);
     if(!a){try{await allocateAccountCode(tx,'customer',code=>tx.query("INSERT INTO accounts(role,wx_appid,wx_openid,account_code) VALUES ('customer',?,?,?)",[raw.WECHAT_APP_ID,openid,code]));}catch(e){if(e.code!=='ER_DUP_ENTRY'||!/uq_accounts_wx/.test(e.sqlMessage||e.message||''))throw e;}
      [a]=await tx.query('SELECT * FROM accounts WHERE wx_appid=? AND wx_openid=? FOR UPDATE',[raw.WECHAT_APP_ID,openid]);}
     if(!a||!validAccountCode(a.account_code))throw error(503,'ACCOUNT_CODE_INCOMPLETE','用户编号尚未准备完成，请稍后重试');
     if(a.status!=='active'||a.role!=='customer'){await audit(tx,req,'auth.wechat.login','failure',a.id,'ACCOUNT_UNAVAILABLE');return null;}
     const s=await newSession(tx,a,'mini',cfg);await audit(tx,req,'auth.wechat.login','success',a.id);return {...s,user:publicUser(a)};
   });
   let result;for(let attempt=0;attempt<3;attempt++){try{result=await establish();break;}catch(e){if(attempt<2&&['ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT'].includes(e.code))continue;throw e;}}
   if(!result)throw error(401,'UNAUTHORIZED','无法登录');
   ok(req,res,{token:result.token,expiresAt:result.expiresAt,user:result.user});
 });
 router.post('/auth/password',async(req,res)=>{
  const cfg=loginLimit(req);objectBody(req.body,['loginName','password']);
  if(typeof req.body.loginName!=='string'||!/^[A-Za-z0-9_.-]{3,64}$/.test(req.body.loginName)||!validPassword(req.body.password))throw invalid();
  const name=req.body.loginName.toLowerCase();
  // 公司全员凭后台预创建账密登录小程序；只签发mini会话，不设置后台Cookie，也不受首次改密限制。
  const outcome=await database.transaction(async tx=>{
    const [a]=await tx.query('SELECT * FROM accounts WHERE login_name=? FOR UPDATE',[name]);
    const verified=await verifyPassword(req.body.password,a?.password_hash);
    const isLocked=a?.locked_until&&new Date(a.locked_until).getTime()>clock();
    if(!a){
      const permitted=unknownFailures.take(digest(name).toString('hex'),cfg.failLimit-1,cfg.lockMinutes*60000);
      await audit(tx,req,'auth.mini.password.login','failure',null,'INVALID_CREDENTIALS');return {failure:permitted?401:429};
    }
    if(isLocked){await audit(tx,req,'auth.mini.password.login','failure',a.id,'INVALID_CREDENTIALS');return {failure:429};}
    if(a.status!=='active'||!backendRoles.includes(a.role)){await audit(tx,req,'auth.mini.password.login','failure',a.id,'INVALID_CREDENTIALS');return {failure:401};}
    if(!verified){
      const count=(a.locked_until?0:Number(a.failed_login_count))+1,locked=count>=cfg.failLimit;
      await tx.query('UPDATE accounts SET failed_login_count=?,locked_until=? WHERE id=?',[Math.min(count,cfg.failLimit),locked?new Date(clock()+cfg.lockMinutes*60000):null,a.id]);
      await audit(tx,req,'auth.mini.password.login','failure',a.id,'INVALID_CREDENTIALS');return {failure:locked?429:401};
    }
    await tx.query('UPDATE accounts SET failed_login_count=0,locked_until=NULL WHERE id=?',[a.id]);
    const s=await newSession(tx,a,'mini',cfg);await audit(tx,req,'auth.mini.password.login','success',a.id);return {s,user:miniUser(a)};
  });
  if(outcome.failure)throw error(outcome.failure,outcome.failure===429?'LOGIN_LIMITED':'UNAUTHORIZED',outcome.failure===429?'账号或密码错误次数过多，请稍后重试':'账号或密码错误');
  ok(req,res,{token:outcome.s.token,expiresAt:outcome.s.expiresAt,user:outcome.user});
 });
 router.get('/me',requireIdentity({channel:'mini',roles:miniRoles}),async(req,res)=>{
  if(Object.keys(req.query).length)throw invalid();
  const [counts]=await database.query('SELECT COUNT(material_id) AS materials,COUNT(plan_id) AS plans,COUNT(case_id) AS cases FROM favorites WHERE account_id=?',[req.identity.account.id]);
  ok(req,res,{...miniUser(req.identity.account),favorites:{materials:Number(counts.materials),plans:Number(counts.plans),cases:Number(counts.cases)}});
 });
 router.post('/admin/auth/login',async(req,res)=>{
   const cfg=loginLimit(req);webRequest(req,true);objectBody(req.body,['loginName','password']);
   if(typeof req.body.loginName!=='string'||!/^[A-Za-z0-9_.-]{3,64}$/.test(req.body.loginName)||!validPassword(req.body.password))throw invalid();
   const name=req.body.loginName.toLowerCase();
   const outcome=await database.transaction(async tx=>{
     const [a]=await tx.query('SELECT * FROM accounts WHERE login_name=? FOR UPDATE',[name]);
     const verified=await verifyPassword(req.body.password,a?.password_hash);
     const isLocked=a?.locked_until&&new Date(a.locked_until).getTime()>clock();
     if(!a){
       const permitted=unknownFailures.take(digest(name).toString('hex'),cfg.failLimit-1,cfg.lockMinutes*60000);
       await audit(tx,req,'auth.web.login','failure',null,'INVALID_CREDENTIALS');return {failure:permitted?401:429};
     }
     if(isLocked){await audit(tx,req,'auth.web.login','failure',a.id,'INVALID_CREDENTIALS');return {failure:429};}
     if(a.status!=='active'||!backendRoles.includes(a.role)){await audit(tx,req,'auth.web.login','failure',a.id,'INVALID_CREDENTIALS');return {failure:401};}
     if(!verified||!backendRoles.includes(a.role)||a.status!=='active'){
       const count=(a.locked_until?0:Number(a.failed_login_count))+1,locked=count>=cfg.failLimit;
       await tx.query('UPDATE accounts SET failed_login_count=?,locked_until=? WHERE id=?',[Math.min(count,cfg.failLimit),locked?new Date(clock()+cfg.lockMinutes*60000):null,a.id]);
       await audit(tx,req,'auth.web.login','failure',a.id,'INVALID_CREDENTIALS');return {failure:locked?429:401};
     }
     await tx.query('UPDATE accounts SET failed_login_count=0,locked_until=NULL WHERE id=?',[a.id]);
     const s=await newSession(tx,a,'web',cfg);await audit(tx,req,'auth.web.login','success',a.id);return {s,user:publicUser(a)};
   });
   if(outcome.failure)throw error(outcome.failure,outcome.failure===429?'LOGIN_LIMITED':'UNAUTHORIZED',outcome.failure===429?'登录请求过多，请稍后重试':'账号或密码错误');
   const cookie=webCookie(req);res.cookie(cookie.name,outcome.s.token,{...cookie.flags,maxAge:cfg.webHours*3600000});
   ok(req,res,{user:outcome.user,csrfToken:outcome.s.csrfToken,expiresAt:outcome.s.expiresAt});
 });
 router.get('/admin/auth/session',requireIdentity({channel:'web',roles:backendRoles,allowPasswordChange:true}),async(req,res)=>{
   ok(req,res,{user:publicUser(req.identity.account),csrfToken:req.identity.account.csrf_token.toString('hex'),expiresAt:new Date(req.identity.account.expires_at).toISOString()});
 });
 router.patch('/admin/auth/password',requireIdentity({channel:'web',roles:backendRoles,allowPasswordChange:true,write:true}),async(req,res)=>{
   loginLimit(req);
   objectBody(req.body,['oldPassword','newPassword']);
   if(!validPassword(req.body.oldPassword))throw invalid();
   if(!validNewPassword(req.body.newPassword))throw error(422,'INVALID_NEW_PASSWORD','新密码须为6至128字符，不能含控制字符');
   if(req.body.newPassword===req.body.oldPassword)throw error(422,'SAME_PASSWORD','当前密码和新密码不能相同');
   const changed=await database.transaction(async tx=>{
     const a=await session(tx,req.identity.credential,true);
     if(!validSession(a)||a.channel!=='web')throw error(401,'UNAUTHORIZED','登录已失效');
     csrf(req,a);
     if(!await verifyPassword(req.body.oldPassword,a.password_hash)){await audit(tx,req,'auth.password.change','failure',a.id,'INVALID_CREDENTIALS');return false;}
     const passwordHash=await hashPassword(req.body.newPassword);
     await tx.query('UPDATE accounts SET password_hash=?,must_change_password=0,failed_login_count=0,locked_until=NULL WHERE id=?',[passwordHash,a.id]);
     await tx.query('DELETE FROM auth_sessions WHERE account_id=?',[a.id]);
     await audit(tx,req,'auth.password.change','success',a.id);return true;
   });
   if(!changed)throw error(401,'UNAUTHORIZED','原密码无效');
    authMediaRevoke(req.identity.account.id);
   const cookie=webCookie(req);res.clearCookie(cookie.name,cookie.flags);res.status(204).end();
 });
 router.post('/auth/logout',async(req,res)=>{
   const c=credential(req);
    let revokedAccount=null;
   if(c?.channel==='web')webRequest(req,true);
   if(c)await database.transaction(async tx=>{
     const a=await session(tx,c,true);
     if(!a)return;
     if(a.channel!==c.channel)throw error(403,'FORBIDDEN','无权访问');
     if(c.channel==='web')csrf(req,a);
     await tx.query('DELETE FROM auth_sessions WHERE token_hash=?',[digest(c.token)]);
     await audit(tx,req,'auth.logout','success',a.id);
      revokedAccount=String(a.id);
   });
    if(revokedAccount!==null)authMediaRevoke(revokedAccount);
   if(c?.channel==='web'){const cookie=webCookie(req);res.clearCookie(cookie.name,cookie.flags);}
   res.status(204).end();
 });
 // 业务写入在同一事务内重新锁定账号与会话，避免等待锁期间禁用/改角色绕过授权。
 async function recheckWrite(tx,req,roles){
   if(!req.identity)throw error(401,'UNAUTHORIZED','请先登录');
   await tx.query('SELECT id FROM accounts WHERE id=? FOR UPDATE',[req.identity.account.id]);
   const a=await session(tx,req.identity.credential,true);
   if(!validSession(a))throw error(401,'UNAUTHORIZED','登录已失效');
   if(a.channel!=='web'||req.identity.credential.channel!=='web'||!roles.includes(a.role))throw error(403,'FORBIDDEN','无权访问');
   webRequest(req,true);csrf(req,a);
   if(a.must_change_password)throw error(403,'PASSWORD_CHANGE_REQUIRED','请先修改密码');
   return a;
 }
 async function recheckCustomer(tx,req){
  if(!req.identity)throw error(401,'UNAUTHORIZED','请先登录');
  await tx.query('SELECT id FROM accounts WHERE id=? FOR UPDATE',[req.identity.account.id]);
  const a=await session(tx,req.identity.credential,true);
  if(!validSession(a))throw error(401,'UNAUTHORIZED','登录已失效');
  if(a.channel!=='mini'||req.identity.credential.channel!=='mini'||!miniRoles.includes(a.role))throw error(403,'FORBIDDEN','无权访问');
  return a;
 }
 async function recheckWeb(tx,req,roles){
   const c=req.identity?.credential??credential(req);
   if(!c||c.channel!=='web')throw error(401,'UNAUTHORIZED','请先登录');
   // 无需CSRF的只读预览也复核当前会话、账号状态和强制改密。
   const a=await session(tx,c);
   if(!validSession(a))throw error(401,'UNAUTHORIZED','登录已失效');
   if(a.channel!=='web'||!roles.includes(a.role))throw error(403,'FORBIDDEN','无权访问');
   webRequest(req,false);if(a.must_change_password)throw error(403,'PASSWORD_CHANGE_REQUIRED','请先修改密码');return a;
 }
  // 媒体模块在createApp装配后挂到返回对象，避免闭包持有过期引用。
  const requireMini=(req,res,next)=>requireIdentity({channel:'mini',roles:miniRoles})(req,res,next);
  const api={router,requireIdentity,requireMini,recheckWrite,recheckCustomer,recheckWeb};
  function authMediaRevoke(accountId){api.media?.revokeAccount(String(accountId));}
  return api;
}
