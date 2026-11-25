<script setup>
import {computed,ref,watch} from 'vue';
import {useRoute,useRouter,onBeforeRouteLeave} from 'vue-router';
import AdminLayout from '../../layouts/AdminLayout.vue';
import DesignWorkSnapshot from '../../components/DesignWorkSnapshot.vue';
import {session,identityRevision} from '../../state/session.js';
import {usePageRequest} from '../../utils/page-request.js';
import {validId} from '../../utils/material-values.js';
import {validateWorkDTO,workEtag,workStates,workPreviewURL} from '../../utils/design-work-values.js';
import {getSubmission,getWorkCatalog} from '../../api/design-work.js';
import {beijingTime} from '../../utils/display-time.js';
const route=useRoute(),router=useRouter(),task=usePageRequest(),row=ref(null),etag=ref(''),busy=ref(false),blocked=ref(false),reason=ref(''),error=ref(''),notice=ref(''),trace=ref('');
const catalog=ref({tags:[],materials:[]}),catalogTask=usePageRequest();
const managing=computed(()=>['admin','super_admin'].includes(session.user?.role)),assets=computed(()=>(row.value?.mediaAssets||[]).map(item=>({...item,url:workPreviewURL(item,{submissionId:row.value.id})})));
function accept(result){const data=validateWorkDTO(result.data,'reviews');workEtag('reviews',data.id,result.etag);row.value=data;etag.value=result.etag;blocked.value=false;}
function load(){row.value=null;error.value='';notice.value='';reason.value='';blocked.value=false;if(!validId(route.params.id)){error.value='发布快照ID无效';return;}task.run(signal=>getSubmission(route.params.id,signal),accept);catalogTask.run(signal=>getWorkCatalog(signal),result=>{if(Array.isArray(result.data?.tags)&&Array.isArray(result.data.materials))catalog.value=result.data;});}
onBeforeRouteLeave(()=>!busy.value);watch(()=>route.params.id,load);load();
</script>
<template><AdminLayout><div class="editor-toolbar"><div><span class="eyebrow">不可变提交快照</span><h1>方案发布快照 #{{row?.id||route.params.id}}</h1><p class="muted small">{{workStates[row?.state]||'正在读取'}} · 历史快照只读保留，不直接修改内容</p></div><div class="row-actions"><el-button :disabled="busy" @click="router.push({name:'design-work'})">返回设计方案</el-button><el-button :disabled="busy" @click="load">重新读取真实状态</el-button></div></div>
 <el-alert v-if="error||task.error.value" :title="error||task.error.value" type="error" :closable="false"/><p v-if="trace||task.requestId.value" class="trace">请求编号：{{trace||task.requestId.value}}</p><el-alert v-if="blocked" title="快照结果尚未确认，请先重新读取。不会自动重复发布、重建方案或恢复已归档内容。" type="warning" :closable="false"/><el-alert v-if="notice" :title="notice" type="success" :closable="false"/>
 <template v-if="row"><section class="editor-panel"><h2>提交信息</h2><p>稿件 #{{row.draftId}} · 提交时间 {{beijingTime(row.submittedAt)}}</p><p v-if="managing" class="muted small">归属：{{row.ownerName|| (row.ownerAccountId?'设计师 #'+row.ownerAccountId:'管理员未归属稿')}} · 快照摘要 {{row.snapshotHash}}</p><p v-if="row.returnReason">退回理由：{{row.returnReason}}</p><p v-if="row.publishedPlanId">已发布正式方案 #{{row.publishedPlanId}}，版本 {{row.publishedPlanVersion}}</p></section>
 <DesignWorkSnapshot :payload="row.payload" :media-assets="assets" :tags="catalog.tags" :materials="catalog.materials"/>

 </template><p v-else-if="task.loading.value" role="status">正在读取发布快照…</p>
</AdminLayout></template>
