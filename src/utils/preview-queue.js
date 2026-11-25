// 整个页面共享两个加载名额，覆盖HEAD及浏览器实际图片/视频元数据读取。
const waiting=[];let active=0;
function pump(){while(active<2&&waiting.length){const item=waiting.shift();if(item.signal.aborted)continue;active++;item.signal.removeEventListener('abort',item.cancel);let released=false;item.resolve(()=>{if(released)return;released=true;active--;pump();});}}
export function acquirePreview(signal,priority=false){
 return new Promise((resolve,reject)=>{
  const item={signal,resolve,cancel(){const i=waiting.indexOf(item);if(i>=0)waiting.splice(i,1);reject(new DOMException('已取消','AbortError'));}};
  if(signal.aborted){item.cancel();return;}
  signal.addEventListener('abort',item.cancel,{once:true});
  if(priority)waiting.unshift(item);
  else waiting.push(item);
  pump();
 });
}
