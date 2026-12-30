<script setup>
import {beijingTime} from '../utils/display-time.js';
import {computed,reactive,ref,watch,onBeforeUnmount} from 'vue';
import {ElMessageBox,ElDescriptions,ElDescriptionsItem,ElCheckbox} from 'element-plus';
import {session,identityRevision} from '../state/session.js';
import {usePageRequest} from '../utils/page-request.js';
import {getAccount,createAccount,updateAccount,updateAccountCode} from '../api/accounts.js';
import {accountDTO,accountRoles,accountStatuses,permissions,changes,createBody} from '../utils/account-values.js';
import PlanAccessPanel from './PlanAccessPanel.vue';
const accessBusy=ref(false);
const props=defineProps({accountId:String});const emit=defineEmits(['saved','created','close','dirty','busy','access-changed']);const task=usePageRequest(),original=ref(null),etag=ref(''),ready=ref(!props.accountId),busy=ref(false),blocked=ref(false),error=ref(''),trace=ref(''),notice=ref('');
const draftCode=ref(''),codeError=ref('');
const form=reactive({loginName:'',displayName:'',password:'',role:props.accountId?'':'employee',status:'active',newPassword:'',mustChangePassword:true,canViewDesigns:false}),reset=ref(false),baseline=ref('');
const signature=()=>JSON.stringify([form.loginName,form.displayName,form.role,form.status,form.mustChangePassword,form.canViewDesigns]);baseline.value=signature();
const dirty=computed(()=>signature()!==baseline.value||Boolean(form.password||form.newPassword)||(session.user?.role==='super_admin'&&!!original.value&&draftCode.value!==original.value.accountCode)),p=computed(()=>permissions(session.user,original.value));
watch(dirty,v=>emit('dirty',v),{immediate:true});watch(()=>busy.value||accessBusy.value,v=>emit('busy',v));
function clearPasswords(){form.password='';form.newPassword='';reset.value=false;}
function accept(r){const row=accountDTO(r.data);if(!r.etag)throw new Error('账号详情没有真实ETag，禁止保存');original.value=row;draftCode.value=row.accountCode;codeError.value='';etag.value=r.etag;Object.assign(form,{loginName:row.loginName||'',displayName:row.displayName,status:row.status,role:'',canViewDesigns:row.canViewDesigns});clearPasswords();baseline.value=signature();ready.value=true;blocked.value=false;}
function load(){ready.value=false;task.run(signal=>getAccount(props.accountId,signal),accept);}
async function reload(){if(busy.value||accessBusy.value)return;if(dirty.value)try{await ElMessageBox.confirm('放弃尚未保存的账号修改并重新读取？密码输入会清除。','重新读取账号',{confirmButtonText:'放弃并重新读取',cancelButtonText:'保留输入',type:'warning'});}catch{return;}clearPasswords();error.value='';notice.value='';load();}
async function save(){if(busy.value||accessBusy.value||blocked.value||!ready.value)return;error.value='';trace.value='';notice.value='';let data;
 try{data=props.accountId?changes({...form,resetPassword:reset.value,newPassword:reset.value?form.newPassword:''},original.value,session.user):createBody(form,session.user);if(props.accountId&&!Object.keys(data).length){notice.value=draftCode.value!==original.value.accountCode?'编号请使用单独的“修改编号”按钮保存':'没有实际修改，未发送PATCH';return;}}catch(e){error.value=e.message;return;}
 const rev=identityRevision();busy.value=true;
 try{const risks=[];if(data.status==='disabled')risks.push('禁用后该账号现有会话将立即失效。');if(data.status==='active')risks.push('重新启用不会恢复已撤销的旧会话，须重新登录。');if(data.role)risks.push('角色变更后该账号全部旧会话失效。');if(data.newPassword)risks.push('重置将撤销全部旧会话，重新登录必须再次改密；请通过安全渠道通知账号持有人。');if(data.mustChangePassword===false)risks.push('该账号首次登录后可直接进入后台，初始密码会持续有效，直到账号持有人主动修改。');if(risks.length)await ElMessageBox.confirm(risks.join(' '),'确认账号敏感修改',{confirmButtonText:'确认保存账号修改',cancelButtonText:'继续编辑',type:'warning'});
  if(!task.isCurrent(rev))return;if(props.accountId){await updateAccount(props.accountId,data,etag.value);if(!task.isCurrent(rev))return;const latest=await getAccount(props.accountId);if(!task.isCurrent(rev))return;accept(latest);notice.value='账号修改已确认并重新读取快照。状态、角色和重置密码的会话规则由服务端执行。';emit('saved');}
  else{const r=await createAccount(data);if(!task.isCurrent(rev))return;const row=accountDTO(r.data);if(row.mustChangePassword!==form.mustChangePassword||row.canViewDesigns!==form.canViewDesigns)throw new Error('创建结果与表单选择不一致，请重新查询');clearPasswords();baseline.value=signature();emit('created',row.mustChangePassword?'账号已创建，首次登录需要修改密码；请通过安全渠道交付凭据。':'账号已创建，首次登录无需强制修改密码；请通过安全渠道安全交付凭据。');}
 }catch(e){if(task.isCurrent(rev)&&!['cancel','close'].includes(e)){error.value=e.message;trace.value=e.requestId||'';if(e.status===412){blocked.value=true;error.value='账号快照已变化，未保存的非密码输入已保留；密码已清除，请重新读取核对。';}if(['TIMEOUT','NETWORK_ERROR'].includes(e.code)||!e.code){blocked.value=true;error.value+='；写入结果未确认，未自动重试，请重新读取核查。';}}}
 finally{if(data){delete data.password;delete data.newPassword;}clearPasswords();if(task.isCurrent(rev))busy.value=false;}
}
async function saveCode(){
 if(busy.value||accessBusy.value||blocked.value||!original.value||session.user?.role!=='super_admin')return;codeError.value='';notice.value='';
 if(!/^\d{6}$/.test(draftCode.value)){codeError.value='请填写固定六位数字，可保留前导零';return;}
 if(signature()!==baseline.value||form.password||form.newPassword){codeError.value='请先保存或放弃其他账号修改，再单独修改编号';return;}
 if(draftCode.value===original.value.accountCode){notice.value='编号没有变化';return;}
 const next=draftCode.value,cross=original.value.role==='customer'?!(next>='100000'&&next<='999999'):!(next>='000001'&&next<='009999'),rev=identityRevision();busy.value=true;
 try{await ElMessageBox.confirm('将编号 '+original.value.accountCode+' 改为 '+next+'。'+(cross?'该编号跨出此角色默认分配区间，请确认。':'')+'仅修改业务编号，不改变身份、权限或登录会话。','确认修改编号',{confirmButtonText:'确认修改编号',cancelButtonText:'取消',type:'warning'});if(!task.isCurrent(rev))return;await updateAccountCode(props.accountId,next,etag.value,cross);const latest=await getAccount(props.accountId);if(!task.isCurrent(rev))return;accept(latest);notice.value='编号已保存并重新读取';emit('saved');}
 catch(e){if(task.isCurrent(rev)&&!['cancel','close'].includes(e)){codeError.value=e.message;if(e.status===412||['TIMEOUT','NETWORK_ERROR'].includes(e.code)||!e.code){blocked.value=true;codeError.value+='；请重新读取账号，未自动重试';}}}finally{if(task.isCurrent(rev))busy.value=false;}
}
onBeforeUnmount(()=>{clearPasswords();emit('dirty',false);emit('busy',false);});if(props.accountId)load();
</script>
<template><div><el-alert v-if="error||task.error.value" :title="error||task.error.value" type="error" :closable="false"/><p v-if="trace||task.requestId.value" class="trace">请求编号：{{trace||task.requestId.value}}</p><el-alert v-if="notice" :title="notice" type="success" :closable="false"/><p v-if="task.loading.value" role="status">正在读取账号详情…</p>
<el-descriptions v-if="original" :column="1" border><el-descriptions-item label="六位编号">{{original.accountCode}}</el-descriptions-item><el-descriptions-item label="内部ID">{{original.id}}</el-descriptions-item><el-descriptions-item label="角色">{{accountRoles[original.role]}}</el-descriptions-item><el-descriptions-item label="登录名">{{original.loginName||'微信客户'}}</el-descriptions-item><el-descriptions-item label="首次改密">{{original.mustChangePassword?'需要':'不需要'}}</el-descriptions-item><el-descriptions-item label="创建时间（北京时间）">{{beijingTime(original.createdAt)}}</el-descriptions-item></el-descriptions>
<div v-if="original&&p.code" class="account-code-editor"><el-form-item label="六位业务编号（超级管理员）"><el-input v-model="draftCode" maxlength="6" inputmode="numeric" aria-label="六位业务编号" :disabled="busy||accessBusy||blocked"/><el-button type="primary" :loading="busy" :disabled="!ready||blocked" @click="saveCode">修改编号</el-button></el-form-item><p class="muted small">编号单独保存；可跨默认区间调整，所有角色共用唯一编号。不会修改账号身份或权限。</p><el-alert v-if="codeError" :title="codeError" type="error" :closable="false"/></div>
<PlanAccessPanel v-if="ready && original?.role==='customer'" :account="original" :blocked="busy||blocked||dirty" @busy="v=>accessBusy=v" @access-changed="value=>emit('access-changed',value)"/>
<el-form label-position="top" autocomplete="off" @submit.prevent="save" :disabled="busy||accessBusy||!ready||blocked">
<el-form-item v-if="!accountId" label="登录名（3～64位，创建后不可修改）"><el-input v-model="form.loginName" aria-label="新账号登录名" autocomplete="off"/></el-form-item>
<el-form-item label="显示名称（最多80个Unicode字符）"><el-input v-model="form.displayName" aria-label="账号显示名称" :disabled="!!accountId&&!p.display" autocomplete="off"/></el-form-item>
<el-form-item v-if="!accountId" label="账号角色"><el-select v-model="form.role" aria-label="新建账号角色"><el-option label="设计师（仅本人作品，直接发布本人方案）" value="designer"/><el-option label="员工" value="employee"/><el-option v-if="session.user?.role==='super_admin'" label="管理员" value="admin"/></el-select></el-form-item>
<el-form-item v-else label="账号状态"><el-select v-model="form.status" aria-label="账号状态" :disabled="!p.status"><el-option v-for="(label,key) in accountStatuses" :key="key" :label="label" :value="key"/></el-select></el-form-item>
<el-form-item v-if="accountId&&p.role" label="允许的角色调整"><el-select v-model="form.role" aria-label="账号角色调整"><el-option label="保持当前角色" value=""/><el-option label="设计师" value="designer"/><el-option label="员工" value="employee"/><el-option label="管理员" value="admin"/></el-select><p class="muted small">不能在线授予超级管理员；修改本人角色禁止。现有超级管理员降权受服务端最后有效账号保护。设计师角色变更不转交作品归属。</p></el-form-item>
<el-form-item v-if="!accountId" label="初始密码（6～128个字符，必须主动输入）"><el-input v-model="form.password" type="password" aria-label="新账号初始密码" autocomplete="new-password"/><p class="muted small">不提供默认密码；创建成功后清除输入。</p></el-form-item>
<el-form-item v-if="!accountId" label="首次登录安全策略"><el-checkbox v-model="form.mustChangePassword" :disabled="session.user?.role!=='super_admin'" aria-label="首次登录必须修改密码">首次登录必须修改密码</el-checkbox><p class="muted small">默认开启；仅超级管理员可关闭。密码重置后的再次改密规则保持不变。</p></el-form-item>
<el-form-item v-if="!accountId" label="查看设计方案"><el-checkbox v-model="form.canViewDesigns" aria-label="查看设计方案">查看设计方案</el-checkbox><p class="muted small">默认不勾选；勾选后随用户资料保存，作为小程序端「首页」「灵感」可见的加权标记。</p></el-form-item>
<template v-if="accountId&&p.password"><el-checkbox v-model="reset" @change="form.newPassword=''" aria-label="重置后台密码">重置后台密码</el-checkbox><el-form-item v-if="reset" label="重置密码（6～128个字符）"><el-input v-model="form.newPassword" type="password" aria-label="账号重置密码" autocomplete="new-password"/></el-form-item></template>
<p v-if="original?.id===session.user?.id" class="muted">本账号不能自我禁用、改角色或在此重置密码。修改本人密码请使用顶部入口。</p><p v-if="original?.role==='customer'" class="muted">客户的微信身份、昵称和密码不在此编辑；仅超级管理员可单独修改业务编号。</p>
<div class="form-actions"><el-button type="primary" native-type="submit" :loading="busy" :disabled="blocked">{{accountId?'保存账号修改':'创建账号'}}</el-button><el-button :disabled="busy||accessBusy" @click="emit('close')">关闭</el-button></div></el-form><el-button v-if="accountId" :disabled="busy||accessBusy" @click="reload">重新读取最新账号</el-button></div></template>
