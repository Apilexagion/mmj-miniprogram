const messages={400:'输入有误，请检查后重试',401:'登录已失效，请重新登录',403:'没有访问权限',404:'对象不存在或不可用',409:'引用或操作冲突，请检查后重试',412:'其他人已修改此内容，请重新读取',413:'文件超出大小限制',415:'不支持的媒体格式',422:'字段、引用或筛选含义不合法',428:'缺少数据版本',429:'请求过多或账号已锁定，请稍后重试',503:'服务暂不可用，请稍后重试',507:'可用存储空间不足，请联系管理员'};
export class ApiError extends Error{constructor(code,message,extra={}){super(message);Object.assign(this,{code,...extra});}}
import {admit,businessRequest,limitWait} from '../utils/request-admission.js';
let hooks={csrf:()=>'',generation:()=>0,unauthorized(){},passwordRequired(){}};
// HTTP仅供指定内网部署；最终来源准入、CSRF及权限仍由后端逐请求校验。
function localHTTP(){const h=globalThis.location?.hostname||'',n=h.split('.').map(Number);return globalThis.location?.protocol==='http:'&&n.length===4&&n.every(v=>Number.isInteger(v)&&v>=0&&v<=255)&&(n[0]===127||n[0]===10||(n[0]===172&&n[1]>=16&&n[1]<=31)||(n[0]===192&&n[1]===168));}
export function bindSession(value){hooks=value;}
export async function request(path,{method='GET',data,query,signal,timeout=10000,ifMatch,onUploadProgress}={}){
 if(!['GET','POST','PATCH','PUT','DELETE'].includes(method)||!/^\/[a-zA-Z0-9_/-]+$/.test(path)||path.includes('..')||path.startsWith('//'))throw new ApiError('INVALID_REQUEST','请求地址或方法无效');
 if(globalThis.location?.protocol!=='https:'&&!localHTTP())throw new ApiError('HTTPS_REQUIRED','管理后台仅支持HTTPS或已配置的内网IP地址');
 if(ifMatch!==undefined&&(typeof ifMatch!=='string'||!/^"[A-Za-z0-9_-]{1,120}"$/.test(ifMatch)||!['PATCH','PUT','DELETE'].includes(method)))throw new ApiError('INVALID_VERSION','版本条件无效，请重新读取详情');
 const params=new URLSearchParams();for(const[key,value]of Object.entries(query||{})){if(value!==undefined&&value!==null){if(!(typeof value==='string'||typeof value==='boolean'||Number.isSafeInteger(value)))throw new ApiError('INVALID_QUERY','查询参数无效');params.set(key,String(value));}}
 const generation=hooks.generation(),controller=new AbortController();let timedOut=false;
 if(businessRequest(method,path)){try{await admit(generation,signal,()=>hooks.generation());}catch{throw new ApiError('CANCELLED','请求已取消');}}
 const abort=()=>controller.abort();if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
 // 仅单文件媒体multipart允许最长600秒；其他请求继续最多30秒。
 const multipart=typeof FormData!=='undefined'&&data instanceof FormData;
 const mediaUpload=method==='POST'&&path==='/admin/media'&&multipart;
 const excelPreview=method==='POST'&&/^\/admin\/excel-imports\/(materials|plans)\/preview$/.test(path)&&multipart;
 const timer=setTimeout(()=>{timedOut=true;abort();},Math.min(mediaUpload?600000:excelPreview?180000:30000,Math.max(1000,Number.isFinite(timeout)?timeout:10000)));
 try{
  const binary=typeof Blob!=='undefined'&&data instanceof Blob;
  const header={Accept:'application/json'};if(data!==undefined&&!multipart)header['Content-Type']=binary?'application/octet-stream':'application/json';
  if(ifMatch!==undefined)header['If-Match']=ifMatch;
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
  let body;try{body=await response.json();}catch{throw new ApiError('INVALID_RESPONSE','服务响应格式无效',{status:response.status,requestId});}
  const id=typeof body?.requestId==='string'?body.requestId:requestId;
  if(!response.ok){if(generation===hooks.generation()){if(body?.error?.code==='PASSWORD_CHANGE_REQUIRED')hooks.passwordRequired();}
   const retryAfter=Number(response.headers.get('retry-after'));if(response.status===429&&businessRequest(method,path))limitWait(retryAfter);
   throw new ApiError(body?.error?.code||'HTTP_'+response.status,response.status===429&&retryAfter>0?'操作较频繁，请在'+retryAfter+'秒后重试':body?.error?.message||messages[response.status]||'请求未成功',{status:response.status,requestId:id,retryAfter});}
  if(!body||!Object.hasOwn(body,'data')||typeof body.requestId!=='string')throw new ApiError('INVALID_RESPONSE','服务响应格式无效',{requestId:id});
  return{data:body.data,status:response.status,requestId:id,etag};
 }catch(e){if(e instanceof ApiError)throw e;throw new ApiError(timedOut?'TIMEOUT':signal?.aborted?'CANCELLED':'NETWORK_ERROR',timedOut?'请求超时，操作结果未确认，请先刷新核查':signal?.aborted?'请求已取消，写入结果未确认，请先刷新核查':'网络连接失败，操作结果未确认，请检查网络',{requestId:''});}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}

