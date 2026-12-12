// 单进程有界滑动窗口；拒绝的请求不消耗下一窗口，绝不按转发头识别管理员。
export function slidingLimit(clock=Date.now,capacity=10000){
 const entries=new Map();
 return {take(key,windows){
  const now=clock(),longest=Math.max(...windows.map(w=>w.ms));
  let times=(entries.get(key)||[]).filter(t=>t>now-longest);
  if(!entries.has(key)&&entries.size>=capacity){for(const[k,v]of entries)if(!v.some(t=>t>now-longest))entries.delete(k);if(entries.size>=capacity)return {allowed:false,retryAfter:60};}
  let wait=0;for(const{ms,max}of windows){const active=times.filter(t=>t>now-ms);if(active.length>=max)wait=Math.max(wait,active[active.length-max]+ms-now);}
  if(wait){entries.set(key,times);return {allowed:false,retryAfter:Math.max(1,Math.ceil(wait/1000))};}
  times.push(now);entries.set(key,times);return {allowed:true,retryAfter:0};
 }};
}
export function adminRequestClass(method,path){
 if(/^\/media\/[1-9]\d*\/content$/.test(path))return 'media';
 if(/^\/admin\/contents\/plans\/[1-9]\d*(?:\/materials\/[1-9]\d*)?\/media\/[1-9]\d*\/preview$/.test(path))return 'media';
 if(path.startsWith('/admin/auth/')||path==='/auth/logout')return 'security';
 if(/^\/admin\/excel-imports(?:\/|$)/.test(path)||/^\/admin\/(?:import-limits|import-templates|import-examples)(?:\/|$)/.test(path))return 'transfer';
 if(method==='POST'&&['/admin/media','/admin/designer/media'].includes(path)||/^\/admin\/(?:designer\/)?media\/[1-9]\d*\/(?:preview|content)$/.test(path))return 'media';
 if((method!=='GET')&&(/^\/admin\/(?:accounts|design-access)(?:\/|$)/.test(path)))return 'security';
 return 'business';
}
