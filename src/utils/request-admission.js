import {ref} from 'vue';
export const waitingRequests=ref(0);
let revision=-1,times=[],blockedUntil=0,tail=Promise.resolve();
export function businessRequest(method,path){return path.startsWith('/admin/')&&!path.startsWith('/admin/auth/')&&!/^\/admin\/(excel-imports|import-limits|import-templates|import-examples)(\/|$)/.test(path)&&!(method==='POST'&&path==='/admin/media')&&!/^\/admin\/media\/[1-9]\d*\/(preview|content)$/.test(path)&&!(method!=='GET'&&/^\/admin\/(accounts|design-access)(\/|$)/.test(path));}
function delay(ms,signal){return new Promise((resolve,reject)=>{const done=()=>{signal?.removeEventListener('abort',abort);resolve();},timer=setTimeout(done,ms),abort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(Error('CANCELLED'));};if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});});}
export async function admit(generation,signal,current){
 waitingRequests.value++;const before=tail;let release;tail=new Promise(r=>release=r);
 try{await before;if(signal?.aborted||generation!==current())throw Error('CANCELLED');if(revision!==generation){revision=generation;times=[];blockedUntil=0;}
  for(;;){const now=Date.now();times=times.filter(t=>t>now-60100);const recent=times.filter(t=>t>now-10100);const wait=Math.max(0,blockedUntil-now,recent.length>=5?recent[recent.length-5]+10100-now:0,times.length>=30?times[times.length-30]+60100-now:0);if(!wait)break;await delay(wait,signal);if(generation!==current())throw Error('CANCELLED');}
  times.push(Date.now());
 }finally{waitingRequests.value--;release();}
}
export function limitWait(seconds){if(Number.isFinite(seconds))blockedUntil=Math.max(blockedUntil,Date.now()+Math.min(60,Math.max(1,seconds))*1000);}
