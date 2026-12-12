<script setup>
import {watch} from 'vue';
import {router} from './router/index.js';
import {session} from './state/session.js';
watch(()=>[session.status,session.user?.mustChangePassword],()=>{if(session.status==='anonymous'&&router.currentRoute.value.name!=='login')router.replace({name:'login'});else if(session.status==='authenticated'&&session.user?.mustChangePassword&&router.currentRoute.value.name!=='password')router.replace({name:'password'});});
</script>
<template><div v-if="session.status==='unknown' || (session.status==='checking' && !session.user)" class="checking" role="status">正在校验后台会话…</div><router-view :key="session.user?.id||'anonymous'" v-else-if="session.user || router.currentRoute.value.name==='login'" /></template>
