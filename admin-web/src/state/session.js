import {reactive,readonly} from 'vue';
import * as auth from '../api/auth.js';
import {bindSession,ApiError} from '../api/request.js';
const state=reactive({user:null,status:'unknown',error:'',requestId:'',busy:false});
let csrf='',generation=0,pending,working=false,allowRestore=true;
export const session=readonly(state);
// 页面请求只读使用身份修订号，阻止旧身份响应恢复已退出或已切换账号的数据。
export const identityRevision=()=>generation;
export function clear(){generation++;allowRestore=false;csrf='';state.user=null;state.status='anonymous';state.error='';state.requestId='';}
function accept(data){const u=data?.user;if(!u||typeof u.id!=='string'||!/^[1-9][0-9]{0,19}$/.test(u.id)||(u.id.length===20&&u.id>'18446744073709551615')||!['designer','employee','admin','super_admin'].includes(u.role)||u.status!=='active'||typeof u.mustChangePassword!=='boolean'||!/^[a-f0-9]{64}$/.test(data.csrfToken)||!(Date.parse(data.expiresAt)>Date.now()))throw new ApiError('INVALID_SESSION','后台会话响应无效');
 if(state.user&&state.user.id!==u.id)generation++;csrf=data.csrfToken;allowRestore=true;state.user={id:u.id,role:u.role,loginName:u.loginName,displayName:u.displayName,mustChangePassword:u.mustChangePassword};state.status='authenticated';state.error='';state.requestId='';}
bindSession({csrf:()=>state.status==='checking'?'':csrf,generation:()=>generation,unauthorized:clear,passwordRequired(){if(state.user)state.user.mustChangePassword=true;}});
export function restore(force=false){
 if(!allowRestore&&!force)return Promise.resolve();
 if(pending?.generation===generation)return pending.promise;const current=generation;state.status='checking';
 const promise=auth.session().then(r=>{if(current===generation)accept(r.data);}).catch(e=>{if(current!==generation)return;if(e.status===401){clear();return;}csrf='';state.user=null;state.status='unavailable';state.error=e.message;state.requestId=e.requestId||'';}).finally(()=>{if(pending?.promise===promise)pending=null;});
 pending={generation:current,promise};return promise;
}
export async function signIn(body){if(working)return;working=true;const current=++generation;state.busy=true;state.user=null;csrf='';try{const r=await auth.login(body);if(current===generation)accept(r.data);}catch(e){if(current===generation)clear();throw e;}finally{working=false;state.busy=false;}}
export async function signOut(){if(working)return;working=true;const action=csrf?auth.logout():Promise.resolve();clear();state.busy=true;try{await action;}catch(e){if(e.status!==401)throw new ApiError(e.code,'本机资料已清除，服务端退出未确认；关闭页面不等于撤销会话',{requestId:e.requestId});}finally{working=false;state.busy=false;}}
export async function changePassword(body){if(working)return;working=true;state.busy=true;const current=generation;try{await auth.changePassword(body);if(current===generation)clear();}finally{working=false;state.busy=false;}}
export const roleNames={designer:'设计师',employee:'员工',admin:'管理员',super_admin:'超级管理员'};
export function menus(role){if(role==='designer')return ['我的作品'];const items=['材料','设计方案','装修案例','媒体管理'];if(['admin','super_admin'].includes(role))items.push('分类、品牌和标签','归档恢复','首页轮播与推荐','客户与员工','操作日志');if(role==='super_admin')items.push('管理员账号与角色','水印设置','ESA缓存管理');return items;}
