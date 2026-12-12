import {createPublicDiscovery} from './public-discovery.js';
import {createCustomerProfile} from './customer-profile.js';
import express from 'express';
import { constants } from 'node:fs';
import { access, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadConfig } from './config.js';
import { createDatabase } from './database.js';
import {verifyApplicationPrivileges} from './database-security.js';
import { createAuth, AuthError } from './auth.js';
import { fileURLToPath } from 'node:url';
import { isIP } from 'node:net';
import { createMaterials } from './materials.js';
import { createDesigns } from './designs.js';
import { createFavorites } from './favorites.js';
import { createMedia } from './media.js';
import { createAccounts } from './accounts.js';
import { createHome } from './home.js';
import { createAuditLogs } from './audit-logs.js';
import {createExcelImport} from './excel-import.js';
import {createManualOrder} from './manual-order.js';
import {createDesignerWorkflow} from './designer-workflow.js';
import {createESACache} from './esa-cache.js';
import {createWatermark} from './watermark.js';
import {createMaterialParameters} from './material-parameters.js';

export function createApp(config, database, dependencies = {}) {
const app = express();
app.locals.stopping = false;
app.disable('x-powered-by');
app.set('trust proxy', false);
const proxies=(config.auth?.TRUSTED_PROXY_CIDRS||'').split(',').map(v=>v.trim()).filter(Boolean);
if(proxies.length){
  if(proxies.some(v=>{const [address,bits,...extra]=v.split('/');const family=isIP(address);return !family||extra.length||(bits!==undefined&&(!/^\d+$/.test(bits)||Number(bits)<1||Number(bits)>(family===4?32:128)));})) {
    throw new Error('可信代理配置无效');
  }
  app.set('trust proxy',proxies);
}

app.use((_request, response, next) => {
  response.locals.started=performance.now();
  response.locals.requestId = randomUUID();
  response.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Request-Id': response.locals.requestId });
  next();
});
app.get('/api/v1/health/live', (_request, response) => {
  response.status(app.locals.stopping ? 503 : 200).json({
    data: { status: app.locals.stopping ? 'stopping' : 'alive', uptimeSeconds: Math.floor(process.uptime()) },
    requestId: response.locals.requestId
  });
});
app.get('/api/v1/health/ready', async (_request, response) => {
  const dbReady = await database.check();
  let storageReady = false;
  if (config.storageVerified) {
    try { for(const dir of [config.logDir,...(config.media?[config.media.dir,config.media.uploadDir]:[])])await access(dir, constants.R_OK | constants.W_OK); storageReady = true; }
    catch { storageReady = false; }
  }
  const ready = dbReady && storageReady && !app.locals.stopping;
  response.status(ready ? 200 : 503).json({
    data: { status: ready ? 'ready' : 'not_ready', checks: { database: dbReady, storage: storageReady } },
    requestId: response.locals.requestId
  });
});
// 在任何会话SQL和请求体解析前设置全局在途预算；不恢复普通后台频次限制。
let inFlight=0;
app.use('/api/v1',(req,res,next)=>{
 if(inFlight>=32){res.set('Retry-After','1');return res.status(503).json({error:{code:'REQUEST_BUSY',message:'服务繁忙，请稍后重试'},requestId:res.locals.requestId});}
 inFlight++;let released=false;const release=()=>{if(!released){released=true;inFlight--;}};res.once('finish',release);res.once('close',release);next();
});
app.use(express.json({limit:1048576,strict:true}));
const auth=createAuth(config,database,dependencies);
app.locals.auth=auth;
auth.materialParameters=createMaterialParameters(config,database,auth);
app.use('/api/v1',auth.materialParameters.router);
const watermark=createWatermark(config,database,auth);auth.watermark=config.watermarkEnabled===true?watermark:null;
const media=createMedia(config,database,auth);auth.media=media;
const esaCache=createESACache(config,database,auth,dependencies);app.locals.esaCache=esaCache;auth.esaCache=config.esaEnabled===true?esaCache:null;
app.use('/api/v1',auth.router);
app.use('/api/v1',watermark.router);
app.use('/api/v1',media.router);
app.use('/api/v1',esaCache.router);
app.use('/api/v1',createPublicDiscovery(config,database,auth));
app.use('/api/v1',createCustomerProfile(config,database,auth,dependencies));
const materials=createMaterials(config,database,auth),designs=createDesigns(config,database,auth);
app.use('/api/v1',materials);
app.use('/api/v1',designs);
app.use('/api/v1',createDesignerWorkflow(config,database,auth));
app.use('/api/v1',createExcelImport(config,database,auth,{materials,plans:designs}));
app.use('/api/v1',createFavorites(config,database,auth));
app.use('/api/v1',createAccounts(config,database,auth));
app.use('/api/v1',createHome(config,database,auth));
app.use('/api/v1',createManualOrder(config,database,auth));
app.use('/api/v1',createAuditLogs(config,database,auth));
// 仅公开后台编译产物；不挂载源码、配置或业务媒体。SPA只回退实际已实现页面。
const adminDir=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../admin-public');
// 内网输入IP与端口即可进入后台；保持现有/admin路径及认证守卫。
app.get('/',(_req,res)=>res.redirect(302,'/admin/'));
app.use('/admin',(_req,res,next)=>{
 res.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'");
 res.set('Referrer-Policy','same-origin');next();
});
app.use('/admin/assets',express.static(path.join(adminDir,'assets'),{dotfiles:'deny',index:false,redirect:false,fallthrough:true,maxAge:0,setHeaders(res,file){if(/-[A-Za-z0-9_-]{8,}\.(js|css)$/.test(file))res.setHeader('Cache-Control','public, max-age=31536000, immutable');}}));
app.get(/^\/admin$/,(_req,res)=>res.redirect(308,'/admin/'));
app.get(['/admin/','/admin/login','/admin/change-password','/admin/media','/admin/home-management','/admin/watermark-settings','/admin/esa-cache','/admin/material-parameter-settings','/admin/accounts','/admin/audit-logs','/admin/design-work','/admin/design-work/new',/^\/admin\/design-work\/(?:drafts|submissions)\/[1-9]\d{0,19}$/,'/admin/materials','/admin/materials/new','/admin/plans','/admin/plans/new','/admin/plans/works/new',/^\/admin\/plans\/works\/(?:drafts|records)\/[1-9]\d{0,19}$/,'/admin/cases','/admin/cases/new','/admin/dictionaries/categories','/admin/dictionaries/brands','/admin/dictionaries/tags',/^\/admin\/(?:materials|plans|cases)\/[1-9]\d{0,19}\/edit$/],(_req,res,next)=>{
 res.set('Cache-Control','no-store');res.sendFile('index.html',{root:adminDir,dotfiles:'deny'},err=>{if(err){if(err.code==='ENOENT')return next();next(err);}});
});
app.use((_request, response) => response.status(404).json({
  error: { code: 'NOT_FOUND', message: '接口不存在' }, requestId: response.locals.requestId
}));
app.use((failure, _request, response, _next) => {
  const diagnostic={event:'请求异常',requestId:response.locals.requestId,method:_request.method,elapsedMs:Math.round(performance.now()-response.locals.started),code:/^[A-Z0-9_]{1,64}$/.test(failure.code??'')?failure.code:'INTERNAL_ERROR',transactionOutcome:failure.transactionOutcome??null,
   // 仅提取模块名和行号；异常消息和堆栈首行可能含SQL及参数。
   frames:(failure.stack?.split('\n').slice(1).map(line=>line.match(/(?:src[\\/])([a-z0-9-]+\.js:\d+:\d+)/i)?.[1]).filter(Boolean).slice(0,6))??[]};
  if(dependencies.errorReporter)dependencies.errorReporter(diagnostic);else console.error(JSON.stringify(diagnostic));
  if(response.headersSent||response.destroyed){response.destroy();return;}
  const known=failure instanceof AuthError || ['AUTH_BUSY','INVALID_PASSWORD'].includes(failure.code);
  const status=known?failure.status:failure.type==='entity.too.large'?413:failure.type==='entity.parse.failed'?400:503;
  response.status(status).json({error:{code:known?failure.code:status===400?'INVALID_INPUT':status===413?'BODY_TOO_LARGE':'SERVICE_UNAVAILABLE',message:known?failure.message:status===400?'请求JSON无效':status===413?'请求内容过大':'服务暂时不可用'},requestId:response.locals.requestId});
});
return app;
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
let config;
try { config = loadConfig(); }
catch (error) { console.error(JSON.stringify({ event: '配置校验失败', message: error.message })); process.exit(1); }
const database=createDatabase(config.database);
try{await verifyApplicationPrivileges(database,{watermarkEnabled:config.watermarkEnabled,esaEnabled:config.esaEnabled,materialParametersEnabled:config.materialParametersEnabled});}catch(error){console.error(JSON.stringify({event:'数据库安全门禁失败',code:error.code??'DATABASE_VERIFY_FAILED'}));await database.close();process.exit(1);}
let app;
try{app=createApp(config,database);}catch{console.error(JSON.stringify({event:'配置校验失败'}));await database.close();process.exit(1);}
try{await app.locals.esaCache.start();}catch{console.error(JSON.stringify({event:'ESA队列启动失败',code:'ESA_WORKER_START_FAILED'}));}
async function log(event) {
  const line=JSON.stringify({time:new Date().toISOString(),...event});console.log(line);
  if(config.storageVerified){try{await appendFile(path.join(config.logDir,'基础服务.jsonl'),line+'\n',{mode:0o600});}catch{console.error(JSON.stringify({event:'日志写入失败'}));}}
}
const server = app.listen(config.port, config.host, () => {
  void log({ event: '服务已启动', port: server.address().port });
});
// multipart上传具有独立限时/并发限制；HTTP服务器不得在10秒时截断合法视频。
server.requestTimeout = ((config.media?.timeoutSeconds??600)+5)*1000;
server.headersTimeout = 10000;
server.on('error', (error) => {
  void log({ event: '监听失败', code: error.code ?? 'UNKNOWN' }).finally(() => process.exit(1));
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    if (app.locals.stopping) return;
    app.locals.stopping = true;
    const deadline = setTimeout(() => process.exit(1), 10000).unref();
    server.close(async () => {
      try { await app.locals.esaCache.stop();await database.close(); await log({ event: '服务已停止' }); clearTimeout(deadline); process.exit(0); }
      catch { process.exit(1); }
    });
    server.closeIdleConnections();
  });
}
}

