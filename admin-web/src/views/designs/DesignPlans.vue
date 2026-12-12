<script setup>
import {computed,ref,watch} from 'vue';
import {useRoute,useRouter} from 'vue-router';
import AdminLayout from '../../layouts/AdminLayout.vue';
import ContentList from './ContentList.vue';
import DesignWorkList from '../design-work/DesignWorkList.vue';
import {session} from '../../state/session.js';
const route=useRoute(),router=useRouter(),managing=computed(()=>['admin','super_admin'].includes(session.user?.role)),designer=computed(()=>session.user?.role==='designer');
const tab=ref((managing.value||designer.value)&&route.query.section==='works'?'works':'published');
watch(()=>[session.user?.role,route.query.section],()=>{tab.value=(managing.value||designer.value)&&route.query.section==='works'?'works':'published';});
function switchTab(value){router.replace({name:'plans',query:value==='works'?{section:'works'}:{}});}
</script>
<template><AdminLayout><div class="page-title"><h1>设计方案</h1></div>
<el-radio-group v-if="managing||designer" :model-value="tab" @change="switchTab" class="plan-sections" aria-label="设计方案分区"><el-radio-button value="published">全部方案</el-radio-button><el-radio-button value="works">{{designer?'我的草稿':'创作与草稿'}}</el-radio-button></el-radio-group>
<DesignWorkList v-if="tab==='works'&&(managing||designer)" embedded/><ContentList v-else embedded/>
</AdminLayout></template>
<style scoped>.plan-sections{margin-bottom:20px}</style>
