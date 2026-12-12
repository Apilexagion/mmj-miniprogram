<script setup>
import {computed,reactive,ref,watch,onBeforeUnmount} from 'vue';
import {ElMessageBox,ElConfigProvider} from 'element-plus';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import {session,identityRevision} from '../state/session.js';
import {usePageRequest} from '../utils/page-request.js';
import {beijingTime} from '../utils/display-time.js';
import {accountDTO,accountRoles} from '../utils/account-values.js';
import {staffWatermarkRoles,watermarkGrantDTO,watermarkGrantBody} from '../utils/watermark-values.js';
import {listAccounts,getAccount} from '../api/accounts.js';
import {listWatermarkGrants,getWatermarkGrant,saveWatermarkGrant} from '../api/watermark.js';

const emit=defineEmits(['busy','dirty']);
const listTask=usePageRequest(),searchTask=usePageRequest(),grantTask=usePageRequest();
const q=ref(''),page=ref(1),total=ref(0),items=ref([]),staffQuery=ref(''),staffRole=ref('employee'),staff=ref([]),selected=ref(null),original=ref(null),ready=ref(false),blocked=ref(false),busy=ref(false),error=ref(''),notice=ref(''),trace=ref('');
const form=reactive({enabled:true,startsAt:'',endsAt:''});let baseline='',alive=true;
const signature=()=>JSON.stringify(form),dirty=computed(()=>Boolean(original.value&&signature()!==baseline));
const disabled=computed(()=>busy.value||blocked.value||!ready.value||!selected.value||session.status!=='authenticated'||session.user?.role!=='super_admin');
watch(busy,value=>emit('busy',value));watch(dirty,value=>emit('dirty',value));
function loadList(){items.value=[];total.value=0;if(session.user?.role!=='super_admin')return;if([...q.value].length>100){listTask.error.value='关键词最多100字符';return;}listTask.run(signal=>listWatermarkGrants({page:page.value,pageSize:20,...(q.value.trim()?{q:q.value.trim()}:{})},signal),result=>{if(!Array.isArray(result.data?.items)||!Number.isSafeInteger(result.data.total)||result.data.total<0)throw new Error('授权列表响应无效');items.value=result.data.items;total.value=result.data.total;});}
function search(){page.value=1;loadList();}
function findStaff(){staff.value=[];if([...staffQuery.value].length>100){searchTask.error.value='关键词最多100字符';return;}searchTask.run(signal=>listAccounts({page:1,pageSize:20,role:staffRole.value,status:'active',...(staffQuery.value.trim()?{q:staffQuery.value.trim()}:{})},signal),result=>{if(!Array.isArray(result.data?.items))throw new Error('员工列表响应无效');const rows=result.data.items.map(accountDTO);if(rows.some(row=>!staffWatermarkRoles.includes(row.role)||row.status!=='active'||row.role!==staffRole.value))throw new Error('员工列表超出请求范围，已拒绝显示');staff.value=rows;});}
function accept(result){const value=watermarkGrantDTO(result,selected.value.id);original.value=value;Object.assign(form,{enabled:value.enabled,startsAt:value.startsAt?beijingTime(value.startsAt):beijingTime(new Date()),endsAt:value.endsAt?beijingTime(value.endsAt):beijingTime(new Date(Date.now()+3600000))});baseline=signature();ready.value=true;blocked.value=false;}
async function discard(){if(busy.value)return false;if(dirty.value)try{await ElMessageBox.confirm('放弃该员工尚未保存的无水印授权修改？','切换授权对象',{confirmButtonText:'放弃修改',cancelButtonText:'继续编辑',type:'warning'});}catch{return false;}return true;}
async function choose(account){
 if(!await discard())return;const id=account?.accountId||account?.account?.id||account?.id;if(!id)return;
 ready.value=false;blocked.value=true;original.value=null;selected.value=null;error.value='';notice.value='';
 grantTask.run(async signal=>{const[person,grant]=await Promise.all([getAccount(id,signal),getWatermarkGrant(id,signal)]);return{person,grant};},result=>{const person=accountDTO(result.person.data);if(!staffWatermarkRoles.includes(person.role))throw new Error('仅可为员工、设计师或管理员授权');selected.value=person;accept(result.grant);});
}
function reread(){if(selected.value)choose(selected.value);}
async function save(revoke=false){
 if(disabled.value)return;let data;try{data=watermarkGrantBody(revoke?false:form.enabled,form.startsAt,form.endsAt);if(data.enabled&&selected.value.status!=='active')throw new Error('账号已禁用，不能授予无水印权限');}catch(e){error.value=e.message;return;}
 const id=selected.value.id,etag=original.value.etag,revision=identityRevision();busy.value=true;error.value='';notice.value='';trace.value='';
 try{await ElMessageBox.confirm(data.enabled?'该员工将仅在指定时间段内查看其原本可访问图片的无水印版本。':'撤销后该员工后续请求将无法取得无水印版本。已下载或截图的内容无法收回。',data.enabled?'确认无水印授权':'确认撤销授权',{confirmButtonText:data.enabled?'确认保存授权':'确认撤销',cancelButtonText:'取消',type:'warning'});
  if(!grantTask.isCurrent(revision))return;blocked.value=true;await saveWatermarkGrant(id,data,etag);if(!grantTask.isCurrent(revision))return;
  const[latest,person]=await Promise.all([getWatermarkGrant(id),getAccount(id)]);if(!grantTask.isCurrent(revision))return;selected.value=accountDTO(person.data);accept(latest);notice.value=data.enabled?'授权已保存并重新读取。':'授权已撤销并重新读取。';loadList();
 }catch(e){if(grantTask.isCurrent(revision)&&!['cancel','close'].includes(e)){blocked.value=true;error.value=(e.message||'操作未成功')+'；请重新读取授权核对，未自动重试。';trace.value=e.requestId||'';}}
 finally{if(alive&&revision===identityRevision())busy.value=false;}
}
watch(staffRole,()=>{staff.value=[];searchTask.abort();});
watch(()=>[session.status,session.user?.id,session.user?.role],()=>{listTask.abort();searchTask.abort();grantTask.abort();staff.value=[];items.value=[];total.value=0;selected.value=null;original.value=null;ready.value=false;busy.value=false;blocked.value=true;error.value='';notice.value='';if(session.status==='authenticated'&&session.user?.role==='super_admin')loadList();});
onBeforeUnmount(()=>{alive=false;emit('busy',false);emit('dirty',false);staff.value=[];items.value=[];selected.value=null;original.value=null;});loadList();
</script>
<template><ElConfigProvider :locale="zhCn"><section class="editor-panel watermark-grants">
 <h2>员工无水印授权</h2><p class="muted small">超级管理员默认可查看无水印。其他员工仅在指定时间段内获得查看权，不改变其原有作品和方案权限。</p>
 <div class="grant-grid"><section><h3>选择员工</h3><el-form class="staff-search" label-position="top" @submit.prevent="findStaff"><el-form-item label="角色"><el-select v-model="staffRole" :disabled="busy" aria-label="无水印授权员工角色"><el-option v-for="role in staffWatermarkRoles" :key="role" :value="role" :label="accountRoles[role]"/></el-select></el-form-item><el-form-item label="显示名称或登录名"><el-input v-model="staffQuery" :disabled="busy" maxlength="100" clearable aria-label="无水印授权员工搜索"/></el-form-item><el-button native-type="submit" :disabled="busy" :loading="searchTask.loading.value">搜索员工</el-button></el-form>
  <el-alert v-if="searchTask.error.value" :title="searchTask.error.value" type="error" :closable="false"/><ul class="staff-results"><li v-for="person in staff" :key="person.id"><span><strong>{{person.displayName||person.loginName}}</strong><small>{{accountRoles[person.role]}} · {{person.accountCode}}</small></span><el-button size="small" :disabled="busy" @click="choose(person)">选择</el-button></li></ul>
  <p v-if="staff.length===20" class="muted small">仅显示前20名，请缩小关键词范围。</p>
 </section>
 <section class="grant-editor"><h3>授权时间</h3><p v-if="!selected&&!grantTask.loading.value" class="muted small">请选择员工，或从下方记录中编辑。</p><p v-if="grantTask.loading.value" role="status">正在读取授权…</p>
  <el-alert v-if="error||grantTask.error.value" :title="error||grantTask.error.value" type="error" :closable="false"/><p v-if="trace||grantTask.requestId.value" class="trace">请求编号：{{trace||grantTask.requestId.value}}</p><el-alert v-if="notice" :title="notice" type="success" :closable="false"/>
  <template v-if="selected"><p><strong>{{selected.displayName||selected.loginName}}</strong> · {{accountRoles[selected.role]}} · {{selected.accountCode}}</p><p v-if="selected.status!=='active'" class="field-error">账号当前已禁用，不能授予查看权限。</p>
   <el-form label-position="top" :disabled="disabled" @submit.prevent="save(false)"><el-form-item label="授权状态"><el-switch v-model="form.enabled" active-text="启用" inactive-text="停用"/></el-form-item><el-form-item label="开始时间（北京时间）"><el-date-picker v-model="form.startsAt" type="datetime" value-format="YYYY-MM-DD HH:mm:ss" format="YYYY-MM-DD HH:mm:ss" :disabled="disabled||!form.enabled" placeholder="选择开始时间"/></el-form-item><el-form-item label="结束时间（北京时间）"><el-date-picker v-model="form.endsAt" type="datetime" value-format="YYYY-MM-DD HH:mm:ss" format="YYYY-MM-DD HH:mm:ss" :disabled="disabled||!form.enabled" placeholder="选择结束时间"/></el-form-item><el-button type="primary" native-type="submit" :loading="busy" :disabled="disabled||!dirty">保存授权</el-button><el-button type="danger" plain :disabled="disabled||!original?.enabled" @click="save(true)">撤销授权</el-button></el-form><el-button class="grant-reload" :disabled="busy" @click="reread">重新读取该员工授权</el-button><p class="muted small">{{blocked?'请重新读取并核对后再操作':'开始时间包含，结束时间不包含；以服务器时间为准。'}}</p>
  </template>
 </section></div>
 <div class="grant-record-heading"><h3>授权记录</h3><el-form inline @submit.prevent="search"><el-form-item><el-input v-model="q" maxlength="100" placeholder="名称或登录名" clearable aria-label="授权记录关键词"/></el-form-item><el-button native-type="submit" :loading="listTask.loading.value">查询记录</el-button><el-button @click="loadList">刷新</el-button></el-form></div>
 <el-alert v-if="listTask.error.value" :title="listTask.error.value" type="error" :closable="false"/>
 <div class="table-wrap"><el-table :data="items" row-key="accountId" empty-text="暂无授权记录"><el-table-column label="员工" min-width="150"><template #default="{row}">{{row.account?.displayName||row.displayName||row.account?.loginName||'账号 '+row.accountId}}</template></el-table-column><el-table-column label="设置状态" width="100"><template #default="{row}"><el-tag :type="row.enabled?'success':'info'">{{row.enabled?'已启用':'已停用'}}</el-tag></template></el-table-column><el-table-column label="开始（北京时间）" min-width="185"><template #default="{row}">{{beijingTime(row.startsAt)}}</template></el-table-column><el-table-column label="结束（北京时间）" min-width="185"><template #default="{row}">{{beijingTime(row.endsAt)}}</template></el-table-column><el-table-column label="操作" width="100"><template #default="{row}"><el-button :disabled="busy" @click="choose(row)">编辑</el-button></template></el-table-column></el-table></div><el-pagination v-model:current-page="page" :page-size="20" :total="total" layout="total, prev, pager, next" @current-change="loadList"/>
</section></ElConfigProvider></template>
<style scoped>
.watermark-grants{margin-top:24px}.grant-grid{display:grid;grid-template-columns:minmax(260px,1fr) minmax(300px,1fr);gap:28px;margin-top:24px}.grant-grid>section{min-width:0}.staff-search{display:grid;grid-template-columns:140px minmax(0,1fr);gap:0 12px}.staff-search>.el-button{justify-self:start;grid-column:1/-1}.staff-results{padding:0;list-style:none;max-height:340px;overflow:auto}.staff-results li{display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:1px solid var(--line);padding:12px 0;font-size:12px}.staff-results small{display:block;color:var(--sub);margin-top:5px}.grant-editor{border-left:1px solid var(--line);padding-left:28px}.grant-editor .el-date-editor{width:100%;max-width:360px}.grant-reload{margin-top:12px}.grant-record-heading{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;margin-top:24px}.grant-record-heading .el-form{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.grant-record-heading .el-form-item{margin:0}.grant-record-heading .el-button{margin:0}@media(max-width:950px){.grant-grid{grid-template-columns:minmax(0,1fr)}.grant-editor{border:0;border-top:1px solid var(--line);padding:20px 0 0}.staff-search{grid-template-columns:minmax(0,1fr)}}
</style>
