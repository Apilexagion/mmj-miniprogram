import {watch} from 'vue';
import {ElMessage} from 'element-plus';

// 把一次性通知（错误/成功）改为 3 秒自动消失的轻提示弹窗。
// error/notice 可为 ref 或返回字符串的 getter；空值不弹。需要用户处理的
// 状态（版本冲突、写入结果待核对等）不在此列，仍由页面常驻提示承担。
export function useFlash(errorSource,noticeSource,{duration=3000}={}){
 const resolve=source=>typeof source==='function'?source():source?.value;
 if(errorSource)watch(()=>resolve(errorSource),value=>{if(value)ElMessage.error({message:String(value),duration,showClose:true});});
 if(noticeSource)watch(()=>resolve(noticeSource),value=>{if(value)ElMessage.success({message:String(value),duration,showClose:true});});
}
