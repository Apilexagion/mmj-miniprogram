import https from 'node:https';
import {lookup} from 'node:dns/promises';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {isIP} from 'node:net';
import {publicESAAddress} from './esa-origin.js';
import {normalizeESAUrl} from './esa-resources.js';

const MiB=1024*1024;
const clean=value=>String(value??'').replace(/[\u0000-\u001f\u007f]/g,'').slice(0,240);
const fields=(response,name)=>{const distinct=response.headersDistinct?.[name];return Array.isArray(distinct)?distinct.map(String):response.headers[name]===undefined?[]:[String(response.headers[name])];};
const failure=(code,message,attempts=[])=>({ok:false,code,message,attempts});
const round=value=>Math.round(value*1000)/1000;

/**
 * 官方Complete之后独立读取完整正文；不发送Cookie、Authorization、Range或绕过缓存头。
 * 只使用已签发的公开URL，不跟随跳转，固定公网DNS，正文只流式摘要不落盘。
 * 最多两次串行GET：第一遍可完成填充，第二遍用于确认热对象完整且快速可读。
 */
export async function verifyESAEdge(resource,{expected,resolver=lookup,request=https.request,timeoutMs=90000,maxBytes=64*MiB,minBytesPerSecond=MiB,maxAttempts=2,now=()=>performance.now()}={}){
 let url;
 try{url=new URL(resource?.url);normalizeESAUrl(resource.url,url.hostname);}catch{return failure('EDGE_URL_INVALID','边缘正文验证地址不是本站规范公开媒体URL');}
 const etag=expected?.etag,length=Number(expected?.contentLength),expectedSHA=expected?.sha256;
 if(typeof etag!=='string'||!/^"[^"\\]+"$/.test(etag)||!Number.isSafeInteger(length)||length<1||length>maxBytes||expectedSHA!==undefined&&!/^[a-f0-9]{64}$/.test(expectedSHA))return failure('EDGE_EXPECTATION_REQUIRED','源站未返回可验证的强ETag及完整正文长度，不能确认预热成功');
 const deadlineMs=Number.isInteger(timeoutMs)&&timeoutMs>0?Math.min(timeoutMs,120000):90000,limit=Number.isInteger(maxAttempts)?Math.min(2,Math.max(1,maxAttempts)):2,attempts=[];
 if(!Number.isFinite(minBytesPerSecond)||minBytesPerSecond<=0||!Number.isSafeInteger(maxBytes)||maxBytes<1)return failure('EDGE_VERIFIER_INVALID','边缘正文核验参数无效');
 for(let attempt=0;attempt<limit;attempt++){
  const result=await new Promise(resolve=>{
   const started=now();let req,response,finished=false,firstByteAt=null,bytes=0,responseETag='',headerAt=null,cacheStatus='',sha256=null;const hash=createHash('sha256');
   const destroy=()=>{try{response?.destroy?.();}catch{}try{req?.destroy?.();}catch{}};
   const metrics=()=>{const elapsed=Math.max(0,now()-started),body=Math.max(0,elapsed-(headerAt??elapsed));return {attempt:attempt+1,status:Number(response?.statusCode)||0,cacheStatus,bytes,sha256,etag:clean(responseETag),ttfbMs:headerAt===null?null:round(headerAt),firstBodyMs:firstByteAt===null?null:round(firstByteAt),bodyMs:round(body),totalMs:round(elapsed),bytesPerSecond:body>0?round(bytes*1000/body):0,age:clean(response?.headers.age),cachetime:clean(response?.headers['x-swift-cachetime']),savetime:clean(response?.headers['x-swift-savetime']),via:clean(response?.headers.via),node:clean(response?.headers['x-swift-cache-status']??response?.headers['x-cache']),requestId:clean(response?.headers['x-request-id'])};};
   const finish=(ok,code,message)=>{if(finished)return;finished=true;clearTimeout(deadline);const result={ok,code,message,metrics:metrics()};destroy();resolve(result);};
   const deadline=setTimeout(()=>finish(false,'EDGE_BODY_TIMEOUT','边缘完整正文读取超时，未确认预热成功'),deadlineMs);
   void(async()=>{
    let answers;try{answers=await resolver(url.hostname,{all:true,verbatim:true});}catch{answers=[];}
    if(finished)return;
    if(!Array.isArray(answers)||!answers.length||answers.some(address=>!publicESAAddress(address?.address)||isIP(address.address)!==address.family))return finish(false,'EDGE_DNS_UNSAFE','边缘域名未解析到可信公网地址，未发送正文请求');
    const address=answers[0];
    try{
     req=request(url,{method:'GET',agent:false,maxHeaderSize:32768,timeout:deadlineMs,lookup:(_host,options,done)=>done(null,options.all?[address]:address.address,address.family),headers:{'User-Agent':'MMJ-ESA-Body-Verification/1','Accept':'*/*','Accept-Encoding':'identity'}},res=>{
      response=res;if(finished){destroy();return;}headerAt=Math.max(0,now()-started);cacheStatus=clean(res.headers['x-site-cache-status']).toUpperCase();
      const etags=fields(res,'etag'),lengths=fields(res,'content-length'),vary=fields(res,'vary').join(',').split(',').map(value=>value.trim().toLowerCase());responseETag=etags[0]??'';
      if(res.statusCode!==200)return finish(false,'EDGE_HTTP_STATUS','边缘正文验证未返回完整HTTP200图片');
      const controls=fields(res,'cache-control'),directives=controls.length===1?controls[0].toLowerCase().split(',').map(value=>value.trim()):[];
      if(controls.length!==1||directives.length!==4||new Set(directives).size!==4||!directives.includes('public')||!directives.includes('max-age=0')||!directives.includes('must-revalidate')||!directives.some(value=>/^s-maxage=[1-9][0-9]*$/.test(value)))return finish(false,'EDGE_CACHE_CONTRACT_INVALID','边缘缓存契约缺失、重复或未启用共享TTL，不能确认就绪');
      if(etags.length!==1||responseETag!==etag||lengths.length!==1||!/^\d+$/.test(lengths[0])||Number(lengths[0])!==length||fields(res,'content-encoding').length||fields(res,'content-range').length||vary.some(value=>['*','authorization','cookie'].includes(value)))return finish(false,'EDGE_REPRESENTATION_MISMATCH','边缘响应长度、强ETag或身份Vary与公开源站表示不一致');
      res.on('data',chunk=>{if(finished)return;if(firstByteAt===null)firstByteAt=Math.max(0,now()-started);bytes+=chunk.length;if(bytes>length||bytes>maxBytes)return finish(false,'EDGE_BODY_TOO_LARGE','边缘正文超过可信长度或读取上限');hash.update(chunk);});
      res.on('aborted',()=>finish(false,'EDGE_BODY_INCOMPLETE','边缘正文读取中断，未确认预热成功'));
      res.on('error',()=>finish(false,'EDGE_BODY_INCOMPLETE','边缘正文读取失败，未确认预热成功'));
      res.on('end',()=>{
       if(finished)return;sha256=hash.digest('hex');
       if(bytes!==length||res.complete===false)return finish(false,'EDGE_BODY_INCOMPLETE','边缘正文长度不完整，未确认预热成功');
       if(expectedSHA&&sha256!==expectedSHA)return finish(false,'EDGE_BODY_HASH_MISMATCH','边缘正文SHA256与可信源站不一致');
       const reading=metrics(),fast=length>=MiB?reading.bytesPerSecond>=minBytesPerSecond:reading.totalMs<=10000;
       if(cacheStatus!=='HIT')return finish(false,'EDGE_CACHE_NOT_READY','正文完整但尚未确认缓存HIT，继续有界核验');
       if(!fast)return finish(false,'EDGE_BODY_NOT_FAST','缓存HIT正文完整但读取速度未达到就绪门槛，继续有界核验');
       finish(true,null,null);
      });
      res.on('close',()=>{if(!finished&&res.complete!==true)finish(false,'EDGE_BODY_INCOMPLETE','边缘正文连接提前关闭，未确认预热成功');});
     });
     req.on('error',()=>finish(false,'EDGE_UNAVAILABLE','边缘连接失败，未确认预热成功'));req.on('timeout',()=>finish(false,'EDGE_BODY_TIMEOUT','边缘完整正文读取超时，未确认预热成功'));req.on('close',()=>{if(!response)finish(false,'EDGE_UNAVAILABLE','边缘连接提前结束，未确认预热成功');});
     if(finished){destroy();return;}req.end();
    }catch{finish(false,'EDGE_UNAVAILABLE','边缘连接失败，未确认预热成功');}
   })().catch(()=>finish(false,'EDGE_UNAVAILABLE','边缘正文验证失败，未确认预热成功'));
  });
  attempts.push(result.metrics);
  if(result.ok)return {ok:true,attempts};
  if(!['EDGE_CACHE_NOT_READY','EDGE_BODY_NOT_FAST'].includes(result.code)||attempt+1===limit)return failure(result.code,result.message,attempts);
 }
 return failure('EDGE_CACHE_NOT_READY','边缘完整正文尚未就绪',attempts);
}
