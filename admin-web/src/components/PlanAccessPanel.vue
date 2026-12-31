<script setup>
import {ref,computed,watch,onBeforeUnmount} from 'vue';
import {session,identityRevision} from '../state/session.js';
import {request} from '../api/request.js';
import {usePageRequest} from '../utils/page-request.js';
const props=defineProps({account:Object,blocked:Boolean});const emit=defineEmits(['busy','access-changed']);
const task=usePageRequest(),authorized=ref(null),etag=ref(''),busy=ref(false),error=ref(''),notice=ref('');
const manage=computed(()=>['admin','super_admin'].includes(session.user?.role));
let sequence=0,controller;
function accept(r,account){
  if(r.data?.scope!=='all_plans'||typeof r.data.authorized!=='boolean'||!new RegExp('^"design-access-'+account.id+'-v[0-9]+"$').test(r.etag||''))throw Error('授权状态未确认，请重新读取');
  const code=r.data.customer?.accountCode||r.data.accountCode;if(code!==account.accountCode)throw Error('客户编号已变化，请重新读取账号');
  authorized.value=r.data.authorized;etag.value=r.etag;
}
async function read(){
  controller?.abort();controller=new AbortController();const seq=++sequence,rev=identityRevision(),account={...props.account};
  authorized.value=null;etag.value='';error.value='';
  if(!manage.value||account.role!=='customer')return;
  try{const r=await request('/admin/design-access',{query:{accountCode:account.accountCode},signal:controller.signal});if(seq===sequence&&task.isCurrent(rev))accept(r,account);}
  catch(e){if(seq===sequence&&task.isCurrent(rev)&&e.code!=='CANCELLED')error.value=e.message;}
}
async function change(value){
  if(busy.value||props.blocked||!manage.value||authorized.value===null||!etag.value||props.account.status!=='active')return;
  const rev=identityRevision(),seq=sequence,account={...props.account},version=etag.value;
  if(value===authorized.value)return;busy.value=true;emit('busy',true);error.value='';notice.value='';
  try{
    const r=await request('/admin/design-access',{method:'PUT',data:{accountCode:account.accountCode,authorized:value},ifMatch:version});
    if(seq!==sequence||!task.isCurrent(rev))return;
    accept(r,account);emit('access-changed',{id:account.id,authorized:authorized.value});notice.value=authorized.value?'历史兼容授权记录已启用':'历史兼容授权记录已停用';
  }catch(e){
    if(seq!==sequence||!task.isCurrent(rev))return;
    const message=e.status===412?'授权已被其他人修改，已重新读取':e.message;
    // 不回滚到过期的本地值；失败（含超时）重新查询真实服务端状态，禁止自动重试写入。
    await read();if(task.isCurrent(rev)&&props.account?.id===account.id){
      emit('access-changed',{id:account.id,authorized:authorized.value});
      error.value=message+(authorized.value===null?'；状态未确认，请重试读取':'');
    }
  }finally{if(task.isCurrent(rev)){busy.value=false;emit('busy',false);}}
}
watch(()=>[props.account?.id,props.account?.accountCode,props.account?.status,session.user?.id,session.user?.role,session.status],()=>{notice.value='';read();},{immediate:true});
onBeforeUnmount(()=>{sequence++;controller?.abort();emit('busy',false);});
</script>
<template><section v-if="manage && account?.role === 'customer'" class="editor-panel">
  <p class="muted small">设计方案受隐私保护，仅加权账号可在小程序看到「首页」「灵感」；此处与用户「查看设计方案」权限同步。</p>
  <p v-if="authorized === null && !error" role="status">正在读取授权状态…</p>
  <el-checkbox v-else-if="authorized !== null" :model-value="authorized" :disabled="busy || blocked || account.status !== 'active'" @change="change">查看设计方案（小程序加权）</el-checkbox>
  <p class="muted small">勾选后同步写入用户资料，作为小程序端显示「首页」「灵感」的加权标记。</p>
  <el-alert v-if="error" :title="error" type="error" :closable="false"/>
  <el-alert v-if="notice" :title="notice" type="success" :closable="false"/>
  <el-button v-if="error" :disabled="busy || blocked" @click="read">重新读取授权状态</el-button>
</section></template>
