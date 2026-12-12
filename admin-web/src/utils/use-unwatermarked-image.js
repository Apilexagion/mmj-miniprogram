import {computed,ref,watch,onMounted,onBeforeUnmount} from 'vue';
import {session,identityRevision} from '../state/session.js';
import {getWatermarkAccess} from '../api/watermark.js';
import {unwatermarkedPreviewURL,watermarkAccessDTO} from './watermark-values.js';

// 清图只存在本组件内存中的Blob；不使用localStorage、IndexedDB或通用图片缓存。
export function useUnwatermarkedImage({media,url,expanded}){
 const allowed=ref(false),active=ref(false),loading=ref(false),error=ref(''),objectURL=ref(''),endsAt=ref(null);
 const path=computed(()=>expanded()&&media()?.watermarkEnabled!==false?unwatermarkedPreviewURL(media(),url()):'');
 let alive=true,sequence=0,imageSequence=0,accessController,imageController,pollTimer,deadlineTimer,deadline=null;
 const eligible=()=>alive&&Boolean(path.value)&&session.status==='authenticated'&&!session.user?.mustChangePassword;
 function hide(){imageSequence++;imageController?.abort();imageController=null;loading.value=false;active.value=false;if(objectURL.value)URL.revokeObjectURL(objectURL.value);objectURL.value='';}
 function reset(){sequence++;accessController?.abort();accessController=null;clearTimeout(pollTimer);clearTimeout(deadlineTimer);hide();allowed.value=false;endsAt.value=null;deadline=null;error.value='';}
 function current(seq,revision){return eligible()&&seq===sequence&&revision===identityRevision();}
 function expire(){allowed.value=false;deadline=null;endsAt.value=null;hide();}
 async function refresh(){
  if(!eligible())return;accessController?.abort();clearTimeout(pollTimer);
  const seq=++sequence,revision=identityRevision(),own=new AbortController(),started=Date.now();accessController=own;
  try{const result=await getWatermarkAccess(own.signal);if(!current(seq,revision))return;const value=watermarkAccessDTO(result.data,started);clearTimeout(deadlineTimer);allowed.value=value.allowed;endsAt.value=value.endsAt;deadline=value.deadline;
   if(!value.allowed)hide();else if(deadline!==null)deadlineTimer=setTimeout(expire,Math.min(2147483000,Math.max(0,deadline-Date.now())));
  }catch(e){if(current(seq,revision)){expire();if(e.code!=='CANCELLED')error.value='无水印权限未确认，已恢复水印图';}}
  finally{if(current(seq,revision))pollTimer=setTimeout(refresh,10000);}
 }
 async function toggle(){
  error.value='';if(active.value||loading.value){hide();return;}
  if(!eligible()||!allowed.value)return;
  await refresh();if(!eligible()||!allowed.value||(deadline!==null&&deadline<=Date.now()))return;
  const revision=identityRevision(),seq=++imageSequence,target=path.value,own=new AbortController();imageController=own;loading.value=true;
  const timeout=setTimeout(()=>own.abort(),30000);
  try{const response=await fetch(target,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:own.signal});
   if(!response.ok)throw new Error(response.status===401?'登录已失效':response.status===403?'无水印授权已失效或当前图片不可访问':'无水印图片读取失败');
   if(!['image/jpeg','image/png','image/webp'].includes(response.headers.get('content-type')?.split(';')[0]))throw new Error('无水印图片响应格式无效');
   const blob=await response.blob();if(!eligible()||seq!==imageSequence||revision!==identityRevision()||target!==path.value||!allowed.value||(deadline!==null&&deadline<=Date.now()))return;
   if(objectURL.value)URL.revokeObjectURL(objectURL.value);objectURL.value=URL.createObjectURL(blob);active.value=true;
  }catch(e){if(eligible()&&seq===imageSequence&&revision===identityRevision()){hide();allowed.value=false;error.value=own.signal.aborted?'无水印图片读取已取消或超时':e.message;}}
  finally{clearTimeout(timeout);if(seq===imageSequence)loading.value=false;}
 }
 function failed(){hide();error.value='无水印图片无法显示，已恢复水印图';}
 function visibility(){if(document.visibilityState==='hidden')hide();else if(eligible())refresh();}
 watch(()=>[path.value,session.status,session.user?.id,session.user?.role,session.user?.mustChangePassword],()=>{reset();if(eligible())refresh();},{immediate:true});
 onMounted(()=>document.addEventListener('visibilitychange',visibility));
 onBeforeUnmount(()=>{alive=false;reset();document.removeEventListener('visibilitychange',visibility);});
 return{allowed,active,loading,error,url:objectURL,endsAt,toggle,hide,failed};
}
