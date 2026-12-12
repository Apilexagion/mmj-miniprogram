const {getConfig}=require('../config/public');
const session=require('./session');
const cancelled=()=>Object.assign(Error('读取已取消'),{code:'CANCELLED'});
function remove(file){try{wx.getFileSystemManager().unlink({filePath:file,fail(){}});}catch(_){}}
// 原生video不能设置Bearer头；点击后才下载，不冒充流式播放。
// 每次详情独占临时文件，不跨详情、身份或后台停留复用私有缓存。
function create(stillCurrent,onDenied,onEvict=()=>{}){
 const token=session.getSession()?.token,files=new Map(),pending=new Map(),queue=[],active=new Set();
 let disposed=false,total=0;
 const current=()=>!disposed&&!!token&&stillCurrent()&&session.getSession()?.token===token;
 function dispose(){if(disposed)return;disposed=true;for(const job of queue.splice(0))job.reject(cancelled());for(const job of active){job.task?.abort();job.reject(cancelled());}active.clear();for(const row of files.values())remove(row.path);files.clear();pending.clear();total=0;}
 function pump(){
  while(current()&&active.size<2&&queue.length){
   const job=queue.shift();active.add(job);
   job.task=wx.downloadFile({url:job.url,header:{Authorization:'Bearer '+token},timeout:60000,
    success(r){
     if(!current()||job.cancelled){if(r.tempFilePath)remove(r.tempFilePath);job.reject(cancelled());return;}
     if(r.statusCode!==200){if(r.tempFilePath)remove(r.tempFilePath);job.reject(Object.assign(Error('加载失败，点击重试'),{status:r.statusCode}));if([401,403].includes(r.statusCode)){dispose();onDenied();}return;}
     let bytes=job.bytes||0;try{bytes=wx.getFileSystemManager().statSync(r.tempFilePath).size;}catch(_){}
     if(!r.tempFilePath||!Number.isFinite(bytes)||bytes<=0||bytes>(job.video?200000000:15000000)){if(r.tempFilePath)remove(r.tempFilePath);job.reject(Error('文件过大，请稍后再试'));return;}
     while(files.size>=6||total+bytes>220000000){const first=files.entries().next().value;if(!first)break;files.delete(first[0]);total-=first[1].bytes;onEvict(first[1].path);remove(first[1].path);}
     files.set(job.url,{path:r.tempFilePath,bytes});total+=bytes;job.resolve(r.tempFilePath);
    },fail(){job.reject(current()?Error('加载失败，点击重试'):cancelled());},
    complete(){active.delete(job);if(pending.get(job.url)===job.promise)pending.delete(job.url);pump();}
   });
   job.task.onProgressUpdate?.(p=>{job.bytes=p.totalBytesWritten;if(p.totalBytesExpectedToWrite>(job.video?200000000:15000000))job.task.abort();});
  }
 }
 function get(url,{video=false,pin=false}={}){
  const cfg=getConfig();if(!current())return Promise.reject(cancelled());
  const relative=typeof url==='string'&&url.startsWith(cfg.origin)?url.slice(cfg.origin.length):'';
  if(!cfg.secure||!/^\/api\/v1\/media\/[1-9][0-9]{0,19}\/content\?ownerType=plan&ownerId=[1-9][0-9]{0,19}(?:&size=screen)?$/.test(relative))return Promise.reject(Error('资料安全地址无效'));
  if(files.has(url)){const row=files.get(url);files.delete(url);files.set(url,row);return Promise.resolve(row.path);}
  if(pending.has(url))return pending.get(url);
  const job={url,video,pin};const promise=new Promise((resolve,reject)=>Object.assign(job,{resolve,reject}));job.promise=promise;queue.push(job);pending.set(url,promise);pump();return promise;
 }
 function retain(urls){
  const keep=new Set(urls),cancel=job=>{job.cancelled=true;job.reject(cancelled());if(pending.get(job.url)===job.promise)pending.delete(job.url);job.task?.abort();};
  for(let i=queue.length-1;i>=0;i--)if(!queue[i].pin&&!keep.has(queue[i].url))cancel(queue.splice(i,1)[0]);
  for(const job of active)if(!job.pin&&!job.cancelled&&!keep.has(job.url))cancel(job);
 }
 function touch(url){if(!current()||!files.has(url))return;const row=files.get(url);files.delete(url);files.set(url,row);}
 function discard(url,path){
  const row=files.get(url);
  if(!current()||!row||row.path!==path)return;
  files.delete(url);total-=row.bytes;onEvict(row.path);remove(row.path);
 }
 return {get,dispose,retain,touch,discard,has:url=>current()&&files.has(url)};
}
module.exports={create,remove};
