export function fileDigest(file,signal,onProgress){
 return new Promise((resolve,reject)=>{let worker;
  const finish=(error,value)=>{signal?.removeEventListener('abort',cancel);worker?.terminate();error?reject(error):resolve(value);};
  const cancel=()=>finish(Object.assign(Error('文件摘要已取消'),{name:'AbortError'}));
  if(signal?.aborted){cancel();return;}
  try{worker=new Worker(new URL('./file-digest.worker.js',import.meta.url),{type:'module'});signal?.addEventListener('abort',cancel,{once:true});worker.onmessage=({data})=>{if(data.error)finish(Error(data.error));else if(data.digest)finish(null,data.digest);else onProgress?.(data.progress);};worker.onerror=()=>finish(Error('文件摘要计算失败'));onProgress?.(0);worker.postMessage(file);}catch(e){finish(e);}
 });
}
