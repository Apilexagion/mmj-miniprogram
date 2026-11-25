<script setup>
import {computed,ref,watch} from 'vue';
import {useRouter} from 'vue-router';
import AdminLayout from '../../layouts/AdminLayout.vue';
import ListPagination from '../../components/ListPagination.vue';
import {session} from '../../state/session.js';
import {usePageRequest} from '../../utils/page-request.js';
import {beijingTime} from '../../utils/display-time.js';
import {listDrafts} from '../../api/design-work.js';
const props=defineProps({embedded:{type:Boolean,default:false}});
const router=useRouter(),task=usePageRequest(),managing=computed(()=>['admin','super_admin'].includes(session.user?.role));
const q=ref(''),state=ref(''),page=ref(1),pageSize=ref(20),total=ref(0),items=ref([]);
const states={draft:'私人草稿',submitted:'待发布（历史提交）',returned:'可修改',published:'已发布',pending:'待发布（历史提交）',approved:'已发布'};
function load(){items.value=[];const query={page:page.value,pageSize:pageSize.value};if(q.value.trim())query.q=q.value.trim();if(state.value)query.state=state.value;
 task.run(signal=>listDrafts(query,signal),result=>{if(!Array.isArray(result.data?.items)||!Number.isSafeInteger(result.data.total))throw Error('稿件列表响应不完整');items.value=result.data.items;total.value=result.data.total;});}
function search(){page.value=1;load();}
watch(()=>[session.user?.id,session.user?.role],()=>{state.value='';search();});load();
</script>
<template><component :is="props.embedded?'div':AdminLayout">
 <div class="page-title"><div><span class="eyebrow">本人作品 · 直接发布</span><h1 v-if="!props.embedded">设计方案</h1></div><el-button type="primary" @click="router.push({name:'design-work-new'})">新建设计方案</el-button></div>
 <el-form class="filter-bar" label-position="top" @submit.prevent="search"><el-form-item label="方案标题"><el-input v-model="q" maxlength="100" placeholder="搜索稿件标题" clearable/></el-form-item><el-form-item label="稿件状态"><el-select v-model="state" clearable placeholder="全部状态"><el-option v-for="key in ['draft','submitted','returned','published']" :key="key" :value="key" :label="states[key]"/></el-select></el-form-item><div class="filter-actions"><el-button type="primary" native-type="submit" :loading="task.loading.value">查询</el-button><el-button @click="load">重新读取</el-button></div></el-form>
 <el-alert v-if="task.error.value" :title="task.error.value" type="error" :closable="false"/><p v-if="task.requestId.value" class="trace">请求编号：{{task.requestId.value}}</p><p v-if="task.loading.value" role="status">正在读取稿件…</p>
 <div class="table-wrap"><el-table :data="items" row-key="id" empty-text="暂无符合条件的方案稿件"><el-table-column label="方案" min-width="230"><template #default="{row}"><strong>{{row.title||row.payload?.title||row.snapshot?.title||'未命名方案'}}</strong><p class="muted small">稿件 #{{row.draftId||row.id}}<template v-if="row.planId"> · 正式方案 #{{row.planId}}</template></p></template></el-table-column><el-table-column v-if="managing" label="作品归属" min-width="160"><template #default="{row}">{{row.ownerName||(row.ownerAccountId?'设计师 #'+row.ownerAccountId:'管理员未归属稿')}}</template></el-table-column><el-table-column label="状态" width="140"><template #default="{row}"><el-tag>{{states[row.state]||'状态未确认'}}</el-tag></template></el-table-column><el-table-column label="更新时间 · 北京" min-width="180"><template #default="{row}">{{beijingTime(row.updatedAt||row.submittedAt||row.createdAt)}}</template></el-table-column><el-table-column label="操作" width="160"><template #default="{row}"><el-button @click="router.push({name:'design-work-edit',params:{id:row.id}})">{{row.state==='submitted'?'打开并发布':'编辑 / 查看'}}</el-button></template></el-table-column></el-table></div>
 <ListPagination v-model:page="page" v-model:page-size="pageSize" :total="total" :disabled="task.loading.value" @change="load"/>
</component></template>
