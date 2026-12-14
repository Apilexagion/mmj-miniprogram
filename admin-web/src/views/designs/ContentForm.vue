<script setup>
import {computed,reactive,ref,watch,onBeforeUnmount} from 'vue';
import {useRoute,useRouter,onBeforeRouteLeave,onBeforeRouteUpdate} from 'vue-router';
import {ElMessageBox} from 'element-plus';
import {useFlash} from '../../utils/use-flash.js';
import AdminLayout from '../../layouts/AdminLayout.vue';
import ContentWorkbench from '../../components/ContentWorkbench.vue';
import ContentPreview from '../../components/ContentPreview.vue';
import {beijingTime} from '../../utils/display-time.js';
import {session} from '../../state/session.js';
import DictionarySelect from '../../components/DictionarySelect.vue';
import AddressField from '../../components/AddressField.vue';
import DesignerSelect from '../../components/DesignerSelect.vue';
import PlanMaterials from '../../components/PlanMaterials.vue';
import ContentMediaEditor from '../../components/ContentMediaEditor.vue';
import {getDesign,createDesign,updateDesign,designType,designState} from '../../api/designs.js';
import {getWorkCatalog} from '../../api/design-work.js';
import {designNames,emptyDesign,designDraft,designChanges,planLinks,planCustomerVisibility,contentEtag,draftNameField} from '../../utils/design-values.js';
import {mediaCollection} from '../../utils/media-values.js';
import {validId,stateNames,tagKinds,canManage} from '../../utils/material-values.js';
import {identityRevision} from '../../state/session.js';
import {usePageRequest} from '../../utils/page-request.js';
const route=useRoute(),router=useRouter(),type=computed(()=>designType(route.meta.contentType)),name=computed(()=>designNames[type.value]),editing=computed(()=>route.name===type.value+'-edit'),readOnly=computed(()=>route.query.view==='1'||session.user?.role==='designer'||original.value?.state==='deleted'),task=usePageRequest();
const draft=reactive(emptyDesign()),original=ref(null),etag=ref(null),ready=ref(false),saving=ref(false),conflicted=ref(false),error=ref(''),requestId=ref(''),notice=ref(''),initialDraft=ref(JSON.stringify(emptyDesign())),relationDirty=ref(false),relationBusy=ref(false),relationKey=ref(0),relationsUpdated=ref(false),imageErrors=ref({}),designers=ref([]);
useFlash(()=>error.value||task.error.value,notice);
const canWorkflowEdit=computed(()=>type.value==='plans'&&original.value?.state==='normal'&&(canManage(session.user)||(session.user?.role==='designer'&&original.value.ownerAccountId!=null&&original.value.ownerAccountId===session.user.id)));
const workflowOwned=computed(()=>type.value==='plans'&&Boolean(original.value?.ownerAccountId));
const mediaEditor=ref(),materialsEditor=ref();
const blankContent=computed(()=>({id:null,version:0,type:type.value,media:[],cover:null,materials:[]}));
const mediaDirty=ref(false),mediaBusy=ref(false),mediaKey=ref(0);
function mediaSaved(result){original.value=result.data;etag.value=result.etag;relationsUpdated.value=false;notice.value='媒体与封面已单独保存；其他字段及材料关系未提交';}
const dirty=computed(()=>!readOnly.value&&JSON.stringify(draft)!==initialDraft.value),pending=computed(()=>saving.value||relationBusy.value||mediaBusy.value);
const visibility=computed(()=>type.value==='plans'?planCustomerVisibility(original.value):null);
const history=kind=>original.value?.tags.filter(tag=>tag.kind===kind)||[];
function validatePlanCollections(content){
 try{
  if(content.mediaComplete===false)throw new Error('服务端未返回全部媒体引用');
  mediaCollection(content,'plans');
  planLinks(content.materials);
 }catch(error){
  throw new Error('方案资料不完整，已暂停保存。请重新读取最新数据。'+error.message,{cause:error});
 }
}
async function load(){task.abort();ready.value=false;mediaDirty.value=false;mediaBusy.value=false;error.value='';requestId.value='';notice.value='';conflicted.value=false;relationDirty.value=false;relationBusy.value=false;relationsUpdated.value=false;
 const rev=identityRevision();getWorkCatalog().then(r=>{if(task.isCurrent(rev)&&Array.isArray(r.data?.designers))designers.value=r.data.designers;}).catch(()=>{});
 if(editing.value&&!validId(route.params.id)){original.value=null;error.value='内容ID无效，未发送请求';return;}
 if(!editing.value){original.value=null;etag.value=null;Object.assign(draft,emptyDesign());draft.designerName=session.user?.displayName||'';initialDraft.value=JSON.stringify(draft);relationKey.value++;mediaKey.value++;ready.value=true;return;}
 const kind=type.value,target=route.params.id;
 task.run(signal=>getDesign(kind,target,signal),result=>{contentEtag(kind,target,result.etag);if(result.data.type!==kind||result.data.id!==target)throw new Error('返回对象与当前页面不一致，禁止编辑');const value=designDraft(result.data);
  if(kind==='plans')validatePlanCollections(result.data);
  else if(!Array.isArray(result.data.media))throw new Error('媒体响应不完整，禁止编辑');
  original.value=result.data;etag.value=result.etag;Object.assign(draft,value);initialDraft.value=JSON.stringify(draft);imageErrors.value={};relationKey.value++;mediaKey.value++;ready.value=true;
 });
}
async function discard(){if(pending.value)return false;if(!dirty.value&&!relationDirty.value&&!mediaDirty.value)return true;try{await ElMessageBox.confirm('基本信息、媒体或材料关系有未保存修改，确认放弃？','放弃未保存内容',{type:'warning',confirmButtonText:'放弃并重新读取或离开',cancelButtonText:'继续编辑'});return true;}catch{return false;}}
onBeforeRouteLeave(discard);onBeforeRouteUpdate(discard);
function unload(e){if(dirty.value||relationDirty.value||mediaDirty.value||pending.value){e.preventDefault();e.returnValue='';}}
window.addEventListener('beforeunload',unload);onBeforeUnmount(()=>window.removeEventListener('beforeunload',unload));
async function reload(){if(await discard())load();}
async function save(){
  if(pending.value||readOnly.value||conflicted.value||!ready.value||workflowOwned.value)return;let data;
 error.value='';requestId.value='';notice.value='';
 try{data=designChanges(draft,original.value,type.value);Object.assign(data,mediaEditor.value.getDraft());if(type.value==='plans')data.materials=materialsEditor.value.getDraft();if(editing.value){contentEtag(type.value,original.value.id,etag.value);if(!Object.keys(data).length){notice.value='基本信息没有实际修改，未发送PATCH';return;}}}catch(e){error.value=e.message;return;}
 const rev=identityRevision(),kind=type.value;saving.value=true;
 try{const result=editing.value?await updateDesign(kind,original.value.id,data,etag.value):await createDesign(kind,data);
  if(!task.isCurrent(rev)||kind!==type.value)return;contentEtag(kind,result.data.id,result.etag);const value=designDraft(result.data);
  if(kind==='plans')validatePlanCollections(result.data);
  original.value=result.data;etag.value=result.etag;Object.assign(draft,value);initialDraft.value=JSON.stringify(draft);notice.value=kind==='plans'?'方案内容已保存':'案例文字、媒体与封面已一并保存并公开';{relationDirty.value=false;mediaDirty.value=false;relationKey.value++;mediaKey.value++;}
  if(!editing.value){saving.value=false;await router.replace({name:kind+'-edit',params:{id:result.data.id}});}
 }catch(e){if(task.isCurrent(rev)&&kind===type.value){error.value=e.status===412?'其他人已修改该内容。未保存输入已保留，请确认放弃后重新读取最新数据。':e.message;requestId.value=e.requestId||'';conflicted.value=e.status===412||['TIMEOUT','NETWORK_ERROR','INVALID_RESPONSE','INVALID_CONTENT','INVALID_VERSION'].includes(e.code)||!e.code;}}
 finally{if(task.isCurrent(rev)&&kind===type.value)saving.value=false;}
}
function linkedSaved(result){etag.value=result.etag;original.value={...original.value,materials:result.items,version:result.version};relationsUpdated.value=true;}
watch(()=>[type.value,route.params.id,route.query.view,route.name],load);load();
const previewMedia=ref(null),tagRows=reactive({label:[],scene:[],style:[]});
const allDirty=computed(()=>dirty.value||mediaDirty.value||relationDirty.value);
const previewTags=computed(()=>[...tagRows.label,...tagRows.scene,...tagRows.style]);
async function changeVisibility(){
 if(!original.value||pending.value||readOnly.value||conflicted.value||allDirty.value||!canManage(session.user))return;
 const restoreMessage=type.value==='plans'?'恢复为正常状态。设置有效图片封面后，客户可看到方案。':'恢复后将重新公开展示。';
 try{await ElMessageBox.confirm(original.value.state==='normal'?'归档后停止公开展示，保留文件和历史关系。':restoreMessage,'确认内容状态操作',{type:'warning',confirmButtonText:'确认操作',cancelButtonText:'取消'});}catch{return;}
 const rev=identityRevision(),kind=type.value;saving.value=true;notice.value='';error.value='';
 try{await designState(kind,original.value.id,original.value.state==='normal'?'archive':'restore',etag.value);if(task.isCurrent(rev)&&kind===type.value)load();}
 catch(e){if(task.isCurrent(rev)&&kind===type.value){error.value=e.message;conflicted.value=e.status===412||['TIMEOUT','NETWORK_ERROR'].includes(e.code);}}
 finally{if(task.isCurrent(rev)&&kind===type.value)saving.value=false;}
}
watch(()=>[type.value,route.params.id],()=>{previewMedia.value=null;});
</script>
<template><AdminLayout><ContentWorkbench :title="readOnly?name+'详情':editing?'编辑'+name:'新增'+name" :subtitle="type==='plans'?'统一编辑并保存方案内容':'案例文字、媒体与封面统一保存，保存后公开'" :dirty="allDirty" :busy="pending" :read-only="readOnly" :conflicted="conflicted">
<template #actions><el-button :disabled="pending" @click="router.push({name:type})">返回{{name}}列表</el-button><el-button v-if="editing" :disabled="pending" @click="reload">重新读取最新数据</el-button><el-button v-if="canWorkflowEdit" :disabled="pending||allDirty" @click="router.push({name:'design-work-new',query:{planId:original.id,version:etag}})">修改内容 / 设计师署名</el-button><el-button v-if="!readOnly&&!workflowOwned" type="primary" :loading="saving" :disabled="pending||!ready||conflicted" @click="save">{{type==='plans'?'保存设计方案':'保存并公开案例'}}</el-button></template>
<template #feedback><p v-if="task.loading.value" role="status">正在读取{{name}}…</p><p v-if="requestId||task.requestId.value" class="trace">请求编号：{{requestId||task.requestId.value}}</p><el-alert v-if="conflicted" title="版本冲突或写入结果尚未确认，输入和关系修改已保留；请重新读取核对。" type="warning" :closable="false"/></template>
 
 <section v-if="ready" class="editor-panel">
 <div class="section-heading"><h2>基本信息</h2><el-tag type="info" size="small">{{editing?name+' #'+original?.id:'新建内容'}}</el-tag></div><p class="panel-description">使用真实场景与风格标签，不将演示选项写入业务数据。</p>
 <div class="editor-state"><span class="status-pill" :class="original?.state">{{original?stateNames[original.state]:'尚未创建'}}</span><span v-if="original">版本 {{original.version}}</span><el-button v-if="original&&!readOnly&&canManage(session.user)" size="small" :disabled="pending||allDirty||conflicted" @click="changeVisibility">{{original.state==='normal'?'归档'+name:(visibility?'恢复正常':'恢复公开')}}</el-button><span v-if="allDirty" class="small muted">先保存或放弃修改，再调整状态</span></div>
 <p v-if="visibility" class="plan-visibility-note"><strong>客户可见性</strong>　{{visibility.label}} · {{visibility.reason}}</p>
 <el-form class="content-form" label-position="top" @submit.prevent="save" :disabled="readOnly||pending||workflowOwned"><div class="form-grid">
 <el-form-item class="full" :label="name+'名称（必填，最多160字符）'"><el-input v-model="draft.title" aria-label="内容标题" placeholder="填写客户可见的真实标题" maxlength="160" show-word-limit/></el-form-item>
 <el-form-item class="full" label="详细介绍（最多12000字符）"><el-input v-model="draft.description" type="textarea" :rows="5" aria-label="内容描述" maxlength="12000" show-word-limit/></el-form-item>
 <el-form-item v-if="type==='plans'" class="full" label="公开简要介绍（最多1000字符）"><el-input v-model="draft.publicDescription" type="textarea" :rows="3" maxlength="1000" aria-label="方案公开简介"/></el-form-item>
 <el-form-item v-if="type==='plans'" label="设计师署名（可空，最多40字符）"><DesignerSelect v-model="draft.designerName" :designers="designers" :disabled="readOnly||pending||workflowOwned"/></el-form-item>
 <el-form-item v-if="type==='plans'" label="面积（最多80字符）"><el-input v-model="draft.area" maxlength="80" aria-label="方案面积" placeholder="如：120㎡"/></el-form-item>
 <el-form-item v-if="type==='plans'" label="地址（最多200字符）"><AddressField v-model="draft.address" :disabled="readOnly||pending||workflowOwned"/></el-form-item>
 <el-form-item v-for="(text,kind) in tagKinds" :key="kind" :label="text" :class="{full:kind==='label'}"><DictionarySelect kind="tags" v-model="draft[kind]" v-model:new-names="draft[draftNameField(kind)]" :allow-create="kind==='label'||canManage(session.user)" :filters="{kind,enabled:true}" :historical="history(kind)" :disabled="readOnly||pending" multiple :label="'内容'+text" @selection="rows=>tagRows[kind]=rows"/></el-form-item>
 </div><p class="editor-slim-note">场景、风格与普通标签合计最多100项，保留历史停用关系。内容只有正常、归档及既有删除流程，没有草稿或审批状态。</p>
 <div v-if="!readOnly&&type!=='plans'" class="form-actions"><el-button native-type="submit" type="primary" :loading="saving" :disabled="pending||conflicted">保存并公开案例</el-button><el-button :disabled="pending" @click="router.back()">取消编辑</el-button></div></el-form>
 <p v-if="original&&!relationsUpdated" class="editor-slim-note">创建：{{beijingTime(original.createdAt)}}；更新：{{beijingTime(original.updatedAt)}}（北京时间）<br/>创建人ID {{original.createdBy}} · 修改人ID {{original.updatedBy}}</p><p v-if="relationsUpdated" class="editor-slim-note">关系及版本已更新，重新读取可刷新操作人和时间。</p>
</section>
<template #media><ContentMediaEditor v-if="ready" ref="mediaEditor" unified :key="mediaKey" :content="original||blankContent" :type="type" :etag="etag||''" :read-only="readOnly||workflowOwned" :blocked="saving||relationBusy||conflicted" :content-dirty="dirty" @saved="mediaSaved" @dirty="v=>mediaDirty=v" @busy="v=>mediaBusy=v" @conflict="conflicted=true" @preview-change="value=>previewMedia=value"/><section v-else-if="ready" class="editor-panel"><h2>封面 · 图片 · 演示视频</h2><div class="editor-empty-media">先保存{{name}}基本信息，取得真实ID后维护图片、封面和视频。后端新建默认正常公开状态，尚无草稿能力。</div></section></template>
<template #related><PlanMaterials v-if="ready&&type==='plans'" ref="materialsEditor" unified :key="relationKey" :plan="original||blankContent" :etag="etag||''" :read-only="readOnly||workflowOwned" :blocked="saving||mediaBusy||conflicted" :content-dirty="dirty" @dirty="value=>relationDirty=value" @busy="value=>relationBusy=value" @saved="linkedSaved" @conflict="conflicted=true"/><section v-else-if="ready&&type==='plans'" class="editor-panel"><h2>关联装修材料</h2><p class="editor-slim-note">先创建方案取得真实ID，再维护真实材料关联及排序。</p></section><p v-if="ready&&type==='cases'" class="editor-slim-note">装修案例暂无材料关联数据结构，此页不提供虚构的材料关联功能。</p></template>
<template #preview><ContentPreview v-if="ready" :title="draft.title" :description="draft.description" :type="type" :content="original" :items="previewMedia?.items||original?.media||[]" :cover-id="previewMedia?previewMedia.coverId:(original?.cover?.id||null)" :tags="previewTags" :relation-count="type==='plans'&&original?original.materials?.length??0:null" :dirty="allDirty"/></template>
</ContentWorkbench></AdminLayout></template>
<style scoped>
.plan-visibility-note{margin:0 0 20px;font-size:13px;color:var(--sub)}
</style>
