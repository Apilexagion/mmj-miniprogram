import {computed,onBeforeUnmount} from 'vue';
import {onBeforeRouteLeave,onBeforeRouteUpdate} from 'vue-router';
import {ElMessageBox} from 'element-plus';
// 所有关闭入口和路由更新共用同一保护；原生卸载只显示浏览器自身确认。
export function useDialogGuard({open,busy,form,initial}){
 const dirty=computed(()=>open.value&&JSON.stringify(form)!==initial.value);
 let confirming;
 async function allow(){if(busy.value)return false;if(!dirty.value)return true;if(confirming)return confirming;confirming=ElMessageBox.confirm('有未保存修改，确认放弃？','离开编辑',{confirmButtonText:'放弃修改',cancelButtonText:'继续编辑',type:'warning'}).then(()=>true,()=>false).finally(()=>{confirming=null;});return confirming;}
 async function close(done){if(await allow()){open.value=false;if(typeof done==='function')done();return true;}return false;}
 onBeforeRouteLeave(allow);onBeforeRouteUpdate(allow);
 const unload=e=>{if(dirty.value||busy.value){e.preventDefault();e.returnValue='';}};
 window.addEventListener('beforeunload',unload);onBeforeUnmount(()=>window.removeEventListener('beforeunload',unload));
 return {dirty,allow,close};
}
