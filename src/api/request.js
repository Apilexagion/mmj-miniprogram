import {fileDigest} from '../utils/file-digest.js';
const messages={400:'输入有误，请检查后重试',401:'登录已失效，请重新登录',403:'没有访问权限',404:'对象不存在或不可用',409:'引用或操作冲突，请检查后重试',412:'其他人已修改此内容，请重新读取',413:'文件超出大小限制',415:'不支持的媒体格式',422:'字段、引用或筛选含义不合法',428:'缺少数据版本',429:'请求过多或账号已锁定，请稍后重试',503:'服务暂不可用，请稍后重试',507:'可用存储空间不足，请联系管理员'};
export class ApiError extends Error{constructor(code,message,extra={}){super(message);Object.assign(this,{code,...extra});}}
const pendingOperations=new Map();
async function operationDigest(bytes){
 if(globalThis.crypto?.subtle)return new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
 // 已批准HTTP内网没有subtle；此摘要仅索引本机待确认操作，服务端仍核对SHA256正文。
 const input=new Uint8Array(bytes.buffer??bytes,bytes.byteOffset??0,bytes.byteLength),state=new Uint32Array([0x811c9dc5,0x9e3779b9,0x85ebca6b,0xc2b2ae35]);
 for(const byte of input)for(let i=0;i<4;i++)state[i]=Math.imul(state[i]^(byte+i),0x01000193);
 return new Uint8Array(state.buffer);
}
function operationUUID(){if(globalThis.crypto?.randomUUID)return crypto.randomUUID();const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=bytes[6]&15|64;bytes[8]=bytes[8]&63|128;const h=Array.from(bytes,v=>v.toString(16).padStart(2,'0')).join('');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);}

let hooks={csrf:()=>'',generation:()=>0,unauthorized(){},passwordRequired(){}};
// HTTP仅供指定内网部署；最终来源准入、CSRF及权限仍由后端逐请求校验。
function localHTTP(){const h=globalThis.location?.hostname||'',n=h.split('.').map(Number);return globalThis.location?.protocol==='http:'&&n.length===4&&n.every(v=>Number.isInteger(v)&&v>=0&&v<=255)&&(n[0]===127||n[0]===10||(n[0]===172&&n[1]>=16&&n[1]<=31)||(n[0]===192&&n[1]===168));}
export function bindSession(value){hooks=value;}
export async function request(path,{method='GET',data,query,signal,timeout=10000,ifMatch,onUploadProgress,onDigestProgress,responseType='json'}={}){
 if(!['GET','POST','PATCH','PUT','DELETE'].includes(method)||!/^\/[a-zA-Z0-9_/-]+$/.test(path)||path.includes('..')||path.startsWith('//'))throw new ApiError('INVALID_REQUEST','请求地址或方法无效');
 if(globalThis.location?.protocol!=='https:'&&!localHTTP())throw new ApiError('HTTPS_REQUIRED','管理后台仅支持HTTPS或已配置的内网IP地址');
 if(!['json','blob'].includes(responseType)||(responseType==='blob'&&!(method==='POST'&&path==='/admin/watermark/preview')))throw new ApiError('INVALID_REQUEST','响应类型无效');
 const versionedAction=method==='POST'&&(/^\/admin\/(designer\/plans\/([1-9][0-9]{0,19}\/(edit|submit|publish|rebase)|from-plan\/[1-9][0-9]{0,19})|design-reviews\/[1-9][0-9]{0,19}\/(return|approve))$/.test(path)||path==='/admin/watermark/template');
 if(ifMatch!==undefined&&(typeof ifMatch!=='string'||!/^"[A-Za-z0-9_-]{1,120}"$/.test(ifMatch)||!['PATCH','PUT','DELETE'].includes(method)&&!versionedAction))throw new ApiError('INVALID_VERSION','版本条件无效，请重新读取详情');
 const params=new URLSearchParams();for(const[key,value]of Object.entries(query||{})){if(value!==undefined&&value!==null){if(!(typeof value==='string'||typeof value==='boolean'||Number.isSafeInteger(value)))throw new ApiError('INVALID_QUERY','查询参数无效');params.set(key,String(value));}}
 const creates=method==='POST'&&(/^\/admin\/contents\/(materials|plans|cases)$/.test(path)||['/admin/media','/admin/designer/media','/admin/designer/plans'].includes(path)||/^\/admin\/dictionaries\/(categories|brands|tags)$/.test(path));
 let operation,operationSlot;
 const generation=hooks.generation(),controller=new AbortController();let timedOut=false;
 const abort=()=>controller.abort();if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
 // 仅单文件媒体multipart允许最长600秒；其他请求继续最多30秒。
 const multipart=typeof FormData!=='undefined'&&data instanceof FormData;
 const mediaUpload=method==='POST'&&['/admin/media','/admin/designer/media'].includes(path)&&multipart;
 const excelPreview=method==='POST'&&/^\/admin\/excel-imports\/(materials|plans)\/preview$/.test(path)&&multipart;
 const timer=setTimeout(()=>{timedOut=true;abort();},Math.min(mediaUpload?600000:excelPreview?180000:30000,Math.max(1000,Number.isFinite(timeout)?timeout:10000)));
 try{
  if(controller.signal.aborted)throw Error('CANCELLED');
 if(creates){
  let identity=generation+':'+path+':'+JSON.stringify(data);
  if(typeof FormData!=='undefined'&&data instanceof FormData){const file=data.get('file');if(file instanceof Blob){const digest=await fileDigest(file,controller.signal,onDigestProgress);identity=generation+':'+path+':'+file.name+':'+digest;if(mediaUpload&&data.get('watermarkEnabled')==='false')identity+=':watermarkEnabled=false';}}
  const digest=await operationDigest(new TextEncoder().encode(identity));operationSlot='mmj-operation-'+Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
  try{operation=sessionStorage.getItem(operationSlot);}catch{}
  operation=operation||pendingOperations.get(operationSlot)||operationUUID();pendingOperations.set(operationSlot,operation);try{sessionStorage.setItem(operationSlot,operation);}catch{}
 }

  if(controller.signal.aborted||generation!==hooks.generation())throw new ApiError('CANCELLED','会话或上传任务已变化，未发送文件');
  const binary=typeof Blob!=='undefined'&&data instanceof Blob;
  const header={Accept:'application/json'};if(data!==undefined&&!multipart)header['Content-Type']=binary?'application/octet-stream':'application/json';
  if(ifMatch!==undefined)header['If-Match']=ifMatch;
  if(operation)header['Idempotency-Key']=operation;
  if(method!=='GET'&&path!=='/admin/auth/login'){const csrf=hooks.csrf();if(!csrf)throw new ApiError('SESSION_REQUIRED','请先校验登录会话');header['X-CSRF-Token']=csrf;}
  const url='/api/v1'+path+(params.size?'?'+params:'');
  const response=mediaUpload&&onUploadProgress?await new Promise((resolve,reject)=>{
   const xhr=new XMLHttpRequest(),cancel=()=>xhr.abort();xhr.open(method,url);xhr.withCredentials=true;for(const[k,v]of Object.entries(header))xhr.setRequestHeader(k,v);
   xhr.upload.onprogress=e=>{if(e.lengthComputable)onUploadProgress(Math.min(100,Math.round(e.loaded/e.total*100)));};
   const finish=()=>controller.signal.removeEventListener('abort',cancel);
   xhr.onload=()=>{finish();const headers=new Headers();for(const line of xhr.getAllResponseHeaders().trim().split(/[\r\n]+/)){const i=line.indexOf(':');if(i>0)headers.append(line.slice(0,i),line.slice(i+1).trim());}resolve(new Response(xhr.responseText,{status:xhr.status,headers}));};
   xhr.onerror=()=>{finish();reject(new Error('NETWORK_ERROR'));};xhr.onabort=()=>{finish();reject(new Error('CANCELLED'));};controller.signal.addEventListener('abort',cancel,{once:true});if(controller.signal.aborted){finish();reject(new Error('CANCELLED'));return;}xhr.send(data);
  }):await fetch(url,{method,headers:header,credentials:'same-origin',redirect:'error',cache:'no-store',signal:controller.signal,...(data===undefined?{}:{body:multipart||binary?data:JSON.stringify(data)})});
  const requestId=response.headers.get('x-request-id')||'';
  const etag=response.headers.get('etag')||null;
  if(response.status===204)return{data:null,status:204,requestId,...(etag?{etag}:{})};
  if(response.status===401&&generation===hooks.generation())hooks.unauthorized();
  if(response.ok&&responseType==='blob'){
   if(response.headers.get('content-type')?.split(';')[0]!=='image/jpeg')throw new ApiError('INVALID_RESPONSE','水印预览响应格式无效',{status:response.status,requestId});
   const blob=await response.blob();
   if(controller.signal.aborted||generation!==hooks.generation())throw new ApiError('CANCELLED','会话或预览任务已变化');
   return{data:blob,status:response.status,requestId,etag};
  }
  let body;try{body=await response.json();}catch{throw new ApiError('INVALID_RESPONSE','服务响应格式无效',{status:response.status,requestId});}
  const id=typeof body?.requestId==='string'?body.requestId:requestId;
  if(!response.ok){if(generation===hooks.generation()){if(body?.error?.code==='PASSWORD_CHANGE_REQUIRED')hooks.passwordRequired();}
   const retryAfter=Number(response.headers.get('retry-after'));
   throw new ApiError(body?.error?.code||'HTTP_'+response.status,response.status===429&&retryAfter>0?'操作较频繁，请在'+retryAfter+'秒后重试':body?.error?.message||messages[response.status]||'请求未成功',{status:response.status,requestId:id,retryAfter});}
  if(!body||!Object.hasOwn(body,'data')||typeof body.requestId!=='string')throw new ApiError('INVALID_RESPONSE','服务响应格式无效',{requestId:id});
  if(operationSlot){pendingOperations.delete(operationSlot);try{sessionStorage.removeItem(operationSlot);}catch{}}
  return{data:body.data,status:response.status,requestId:id,etag};
 }catch(e){if(e instanceof ApiError)throw e;throw new ApiError(timedOut?'TIMEOUT':signal?.aborted?'CANCELLED':'NETWORK_ERROR',timedOut?'请求超时，操作结果未确认，请先刷新核查':signal?.aborted?'请求已取消，写入结果未确认，请先刷新核查':'网络连接失败，操作结果未确认，请检查网络',{requestId:''});}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}

