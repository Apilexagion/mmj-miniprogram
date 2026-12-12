export function createDerivedCache({maxBytes=32*1024*1024,maxEntryBytes=8*1024*1024,maxConcurrent=6}={}){
 const ready=new Map(),pending=new Map();let bytes=0,active=0;
 const peek=key=>{const value=ready.get(key);if(value){ready.delete(key);ready.set(key,value);}return value;};
 async function get(key,generate){
  const value=peek(key);if(value)return value;if(pending.has(key))return pending.get(key);
  if(active>=maxConcurrent)throw Object.assign(Error('预览繁忙'),{code:'PREVIEW_BUSY'});
  active++;
  const work=(async()=>{const buffer=await generate();if(buffer.length<=maxEntryBytes&&buffer.length<=maxBytes){while(bytes+buffer.length>maxBytes){const [old,data]=ready.entries().next().value;ready.delete(old);bytes-=data.length;}ready.set(key,buffer);bytes+=buffer.length;}return buffer;})();
  pending.set(key,work);try{return await work;}finally{pending.delete(key);active--;}
 }
 return {get,peek,stats:()=>({bytes,entries:ready.size,active})};
}
