import {ref,onBeforeUnmount} from 'vue';
import {session,identityRevision} from '../state/session.js';
// 有界的页面请求取消和身份/顺序保护，不存放业务数据或凭据。
export function usePageRequest(){
 const loading=ref(false),error=ref(''),requestId=ref('');let alive=true,sequence=0,controller;
 const isCurrent=revision=>alive&&revision===identityRevision()&&session.status==='authenticated';
 function abort(){sequence++;controller?.abort();loading.value=false;}
 async function run(load,apply){
  abort();const seq=sequence,revision=identityRevision();controller=new AbortController();loading.value=true;error.value='';requestId.value='';
  try{const result=await load(controller.signal);if(seq===sequence&&isCurrent(revision))apply(result);}
  catch(e){if(seq===sequence&&isCurrent(revision)&&e.code!=='CANCELLED'){error.value=e.message;requestId.value=e.requestId||'';}}
  finally{if(alive&&seq===sequence)loading.value=false;}
 }
 onBeforeUnmount(()=>{abort();alive=false;});return{loading,error,requestId,run,abort,isCurrent};
}
