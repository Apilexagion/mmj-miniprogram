<script setup>
import {ref,onUnmounted} from 'vue';
import {useRouter} from 'vue-router';
import {session,changePassword,signOut} from '../state/session.js';
import {passwordChangeBody} from '../utils/account-values.js';
const router=useRouter(),oldPassword=ref(''),newPassword=ref(''),error=ref(''),requestId=ref('');
onUnmounted(()=>{oldPassword.value='';newPassword.value='';});
async function submit(){if(session.busy)return;error.value='';requestId.value='';try{await changePassword(passwordChangeBody(oldPassword.value,newPassword.value));await router.replace({name:'login',query:{notice:'password'}});}catch(e){error.value=e.message;requestId.value=e.requestId||'';}finally{oldPassword.value='';newPassword.value='';}}
async function logout(){try{await signOut();await router.replace('/login');}catch(e){await router.replace({name:'login',query:{notice:'logout-unconfirmed'}});}}
</script>
<template><main class="password-shell"><el-card><p class="eyebrow">美美佳 · 账号安全</p><h1>修改本人密码</h1><el-alert v-if="session.user?.mustChangePassword" title="首次登录必须修改密码，完成后请重新登录。" type="warning" :closable="false"/><p class="muted">新密码为6～128个字符，无需强制混合字母、数字或符号。当前密码填写现有登录密码，新密码填写你要设置的密码，二者不能相同。修改成功将撤销此账号的全部会话。</p><el-form label-position="top" @submit.prevent="submit"><el-form-item label="当前密码"><el-input v-model="oldPassword" name="current-password" type="password" autocomplete="current-password" placeholder="填写现在用于登录的密码" show-password maxlength="128" :disabled="session.busy"/></el-form-item><el-form-item label="新密码"><el-input v-model="newPassword" name="new-password" type="password" autocomplete="new-password" placeholder="填写准备设置的新密码，至少6个字符" show-password maxlength="128" :disabled="session.busy"/></el-form-item><el-alert v-if="error" :title="error" type="error" :closable="false"/><p v-if="requestId" class="trace">请求编号：{{requestId}}</p><el-button type="primary" native-type="submit" :loading="session.busy">修改密码并重新登录</el-button><el-button :disabled="session.busy" @click="logout">退出登录</el-button><el-button v-if="!session.user?.mustChangePassword" :disabled="session.busy" @click="router.push('/')">返回工作台</el-button></el-form></el-card></main></template>
