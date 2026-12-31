<script setup>
import {computed,reactive,ref,watch,onBeforeUnmount} from 'vue';
import {useRoute,useRouter,onBeforeRouteLeave,onBeforeRouteUpdate} from 'vue-router';
import {ElMessageBox} from 'element-plus';
import AdminLayout from '../../layouts/AdminLayout.vue';
import ContentWorkbench from '../../components/ContentWorkbench.vue';
import ContentPreview from '../../components/ContentPreview.vue';
import {beijingTime} from '../../utils/display-time.js';
import {session} from '../../state/session.js';
import DictionarySelect from '../../components/DictionarySelect.vue';
import MaterialOptionSelect from '../../components/MaterialOptionSelect.vue';
import ContentMediaEditor from '../../components/ContentMediaEditor.vue';
import {getMaterial,createMaterial,updateMaterial,materialState} from '../../api/materials.js';
import {findDictionary} from '../../api/dictionaries.js';
import {identityRevision} from '../../state/session.js';
import {emptyMaterial,materialDraft,materialChanges,materialImage,validId,stateNames,canManage} from '../../utils/material-values.js';
import {usePageRequest} from '../../utils/page-request.js';
import {getMaterialParameterSettings} from '../../api/material-parameters.js';
import {parameterSettings,previewParameters,validateParameterValues} from '../../utils/material-parameters.js';
const route=useRoute(),router=useRouter(),task=usePageRequest(),draft=reactive(emptyMaterial()),original=ref(null),etag=ref(null),ready=ref(false),saving=ref(false),conflicted=ref(false),error=ref(''),requestId=ref(''),notice=ref(''),metadataError=ref(''),root=ref(null),category=ref(null),initialRoot=ref(null),resetNotice=ref(''),imageErrors=ref({});
const mediaDirty=ref(false),mediaBusy=ref(false),mediaKey=ref(0),pending=computed(()=>saving.value||mediaBusy.value);
const mediaEditor=ref(),blankContent={id:null,version:0,type:'materials',media:[],cover:null};
const parameterTask=usePageRequest(),parameterConfig=ref(null);
const customerParameters=computed(()=>previewParameters(draft.parameters,parameterConfig.value));
function loadParameterConfig(){parameterTask.run(getMaterialParameterSettings,result=>{parameterConfig.value=parameterSettings(result);});}
const editing=computed(()=>route.name==='material-edit'),readOnly=computed(()=>route.query.view==='1');
const initialDraft=ref(JSON.stringify(emptyMaterial()));
const dirty=computed(()=>!readOnly.value&&JSON.stringify(draft)!==initialDraft.value);
const rootHistory=computed(()=>initialRoot.value?[initialRoot.value]:[]);
const categoryHistory=computed(()=>original.value&&category.value?.id===original.value.categoryId?[category.value]:[]);
const brandHistory=computed(()=>original.value?.brand?[original.value.brand]:[]);
const tagHistory=computed(()=>original.value?.tags||[]);
const childFilters=computed(()=>({parentId:root.value?.id||'null',enabled:true}));
const images=computed(()=>original.value?(original.value.media||[]).filter(m=>materialImage(m,original.value.id)):[]);
const videoCount=computed(()=>original.value?.media?.filter(m=>m.kind==='video').length||0);
async function load(){
 task.abort();error.value='';mediaDirty.value=false;mediaBusy.value=false;previewMedia.value=null;
 if(editing.value&&!validId(route.params.id)){error.value='材料ID无效，未发送请求';ready.value=false;return;}
 if(!editing.value){original.value=null;root.value=null;category.value=null;initialRoot.value=null;metadataError.value='';etag.value=null;Object.assign(draft,emptyMaterial());initialDraft.value=JSON.stringify(draft);ready.value=true;return;}
 const target=route.params.id;
 task.run(async signal=>{
  const result=await getMaterial(target,signal);if(!result.etag)throw new Error('详情缺少服务器ETag，不能安全编辑');
  let cat=null,parent=null,metaError='';
  try{cat=await findDictionary('categories',result.data.categoryId,result.data.category?.name,{},signal);parent=cat.parentId?await findDictionary('categories',cat.parentId,undefined,{parentId:'null'},signal):cat;}
  catch(e){if(e.code==='CANCELLED')throw e;metaError=e.message;}
  return{result,cat,parent,metaError};
 },({result,cat,parent,metaError})=>{
  original.value=result.data;etag.value=result.etag;Object.assign(draft,materialDraft(result.data));initialDraft.value=JSON.stringify(draft);mediaKey.value++;
  category.value=cat;root.value=parent;initialRoot.value=parent;metadataError.value=metaError;imageErrors.value={};ready.value=true;conflicted.value=false;error.value='';requestId.value='';resetNotice.value='';
 });
}
function choose(row,isChild=false){
 if(readOnly.value||metadataError.value)return;
 const next=isChild?(row||root.value):row;
 if(!isChild)root.value=row;
 for(const[n,label]of [['filter1Value','filter1Label'],['filter2Value','filter2Label'],['filter3Value','filter3Label']])if(draft[n]&&(category.value?.[label]!==next?.[label]||(category.value?.id!==next?.id&&(category.value?.[label.replace('Label','Controlled')]||next?.[label.replace('Label','Controlled')])))){draft[n]='';resetNotice.value='分类或受控候选归属发生变化，旧属性值已明确清空，请重新选择。';}
 category.value=next;draft.categoryId=next?.id||'';
}
async function discard(){if(pending.value)return false;if(!dirty.value&&!mediaDirty.value)return true;try{await ElMessageBox.confirm('基本信息或媒体存在未保存输入，确认放弃？','放弃未保存内容',{confirmButtonText:'放弃并离开',cancelButtonText:'继续编辑',type:'warning'});return true;}catch{return false;}}
onBeforeRouteLeave(discard);onBeforeRouteUpdate(discard);
function beforeUnload(event){if(dirty.value||mediaDirty.value||pending.value){event.preventDefault();event.returnValue='';}}
window.addEventListener('beforeunload',beforeUnload);onBeforeUnmount(()=>window.removeEventListener('beforeunload',beforeUnload));
async function reload(){if(await discard()){ready.value=false;await load();}}
async function save(){
 if(pending.value||readOnly.value||conflicted.value||!ready.value)return;
 error.value='';requestId.value='';notice.value='';let changes;
 try{changes=materialChanges(draft,original.value);if(changes.parameters&&Object.keys(changes.parameters).length){if(!parameterConfig.value)throw new Error('商品参数定义尚未读取，请重试后保存');validateParameterValues(changes.parameters,parameterConfig.value.definitions);}if(editing.value&&!Object.keys(changes).length&&!mediaDirty.value){notice.value='没有实际修改，未发送写请求';return;}Object.assign(changes,mediaEditor.value.getDraft());}
 catch(e){error.value=e.message;return;}
 const rev=identityRevision();saving.value=true;
 try{
  const result=editing.value?await updateMaterial(original.value.id,changes,etag.value):await createMaterial(changes);
  if(!task.isCurrent(rev))return;
  original.value=result.data;etag.value=result.etag;Object.assign(draft,materialDraft(result.data));initialDraft.value=JSON.stringify(draft);mediaDirty.value=false;mediaKey.value++;previewMedia.value=null;notice.value='材料已保存';
  if(!editing.value){saving.value=false;await router.replace({name:'material-edit',params:{id:result.data.id}});}
 }catch(e){if(task.isCurrent(rev)){error.value=e.status===412?'其他人已修改此材料。未保存输入已保留；请确认放弃后重新读取最新数据。':e.message;requestId.value=e.requestId||'';conflicted.value=e.status===412||['TIMEOUT','NETWORK_ERROR'].includes(e.code);}}
 finally{if(task.isCurrent(rev))saving.value=false;}
}
watch(()=>[route.name,route.params.id,route.query.view],()=>{ready.value=false;load();});
const previewMedia=ref(null),selectedTags=ref([]),selectedBrand=ref(null);
load();
loadParameterConfig();
const allDirty=computed(()=>dirty.value||mediaDirty.value);
function previewChanged(value){previewMedia.value=value;}
async function changeVisibility(){
 if(!original.value||pending.value||readOnly.value||conflicted.value||allDirty.value||!canManage(session.user))return;
 try{await ElMessageBox.confirm(original.value.state==='normal'?'归档后停止公开展示，保留媒体及历史引用。':'恢复后将重新公开展示。','确认材料状态操作',{type:'warning',confirmButtonText:'确认操作',cancelButtonText:'取消'});}catch{return;}
 const rev=identityRevision();saving.value=true;notice.value='';error.value='';
 try{await materialState(original.value.id,original.value.state==='normal'?'archive':'restore',etag.value);if(task.isCurrent(rev)){ready.value=false;await load();notice.value='状态操作已确认，正在读取最新内容';}}
 catch(e){if(task.isCurrent(rev)){error.value=e.message;conflicted.value=e.status===412||['TIMEOUT','NETWORK_ERROR'].includes(e.code);}}
 finally{if(task.isCurrent(rev))saving.value=false;}
}
watch(()=>[route.name,route.params.id],()=>{previewMedia.value=null;selectedBrand.value=null;});
</script>
<template><AdminLayout><ContentWorkbench :title="readOnly?'材料详情':editing?'编辑材料':'新增材料'" subtitle="统一编辑并保存材料内容" :dirty="allDirty" :busy="pending" :read-only="readOnly" :conflicted="conflicted">
<template #actions><el-button :disabled="pending" @click="router.push({name:'materials'})">返回材料列表</el-button><el-button v-if="editing" :disabled="pending" @click="reload">重新读取最新数据</el-button><el-button v-if="!readOnly" type="primary" :loading="saving" :disabled="pending||!ready||conflicted" @click="save">保存材料</el-button></template>
<template #feedback><p v-if="task.loading.value" role="status">正在读取材料及分类信息…</p><el-alert v-if="error||task.error.value" :title="error||task.error.value" type="error" :closable="false"/><p v-if="requestId||task.requestId.value" class="trace">请求编号：{{requestId||task.requestId.value}}</p><el-alert v-if="notice" :title="notice" type="success" :closable="false"/><el-alert v-if="conflicted" title="版本冲突或保存结果未确认；输入已保留，请重新读取并核对。" type="warning" :closable="false"/></template>
<section v-if="ready" class="editor-panel">
 <div class="section-heading"><h2>基本信息</h2><el-tag type="info" size="small">{{editing?'材料 #'+original?.id:'新建内容'}}</el-tag></div><p class="panel-description">填写材料名称、分类和特点，商品规格及其他参数可在下方维护。</p>
 <div class="editor-state"><span class="status-pill" :class="original?.state">{{original?stateNames[original.state]:'尚未创建'}}</span><span v-if="original">版本 {{original.version}}</span><el-button v-if="original&&!readOnly&&canManage(session.user)" size="small" :disabled="pending||allDirty||conflicted" @click="changeVisibility">{{original.state==='normal'?'归档材料':'恢复公开'}}</el-button><span v-if="allDirty" class="muted small">先保存或放弃修改，再调整状态</span></div>
 <el-form class="content-form" label-position="top" @submit.prevent="save" :disabled="readOnly||pending">
 <div class="form-grid">
 <el-form-item class="full" label="材料名称（必填，最多160字符）"><el-input v-model="draft.title" name="material-title" aria-label="材料标题" placeholder="填写真实材料名称" maxlength="160" show-word-limit/></el-form-item>
 <el-form-item class="full" label="详细介绍（最多12000字符）"><el-input v-model="draft.description" type="textarea" :rows="5" aria-label="材料描述" placeholder="特点、适用场景与使用说明" maxlength="12000" show-word-limit/></el-form-item>
 <el-form-item label="一级分类"><DictionarySelect kind="categories" :model-value="root?.id||null" :historical="rootHistory" :filters="{parentId:'null',enabled:true}" :disabled="readOnly||pending||!!metadataError" label="材料一级分类" empty-text="暂无一级分类，请先到材料分类管理中添加" empty-route="dictionary-categories" empty-action-label="前往材料分类管理" @select="row=>choose(row)"/></el-form-item>
 <el-form-item v-if="root" label="二级分类 / 规格组（可不选）"><DictionarySelect kind="categories" :model-value="category?.parentId?category.id:null" :historical="categoryHistory" :filters="childFilters" :disabled="readOnly||pending||root.enabled===false||!!metadataError" label="材料二级分类" @select="row=>choose(row,true)"/></el-form-item>
 <el-form-item label="品牌（可不选）"><DictionarySelect kind="brands" v-model="draft.brandId" :historical="brandHistory" :disabled="readOnly||pending" label="材料品牌" @select="row=>selectedBrand=row"/></el-form-item>
 <el-form-item v-if="category?.filter1Label||draft.filter1Value" :label="category?.filter1Label||'原行业属性1（保留原值）'"><MaterialOptionSelect v-if="category?.filter1Controlled" v-model="draft.filter1Value" :category-id="category.id" slot="filter1" :historical-value="original?.categoryId===category.id?original.filter1Value||'':''" :disabled="readOnly||pending||!!metadataError" :label="category.filter1Label"/><el-input v-else v-model="draft.filter1Value" :disabled="!!metadataError||!category?.filter1Label" maxlength="100" aria-label="行业属性1"/></el-form-item>
 <el-form-item v-if="category?.filter2Label||draft.filter2Value" :label="category?.filter2Label||'原行业属性2（保留原值）'"><MaterialOptionSelect v-if="category?.filter2Controlled" v-model="draft.filter2Value" :category-id="category.id" slot="filter2" :historical-value="original?.categoryId===category.id?original.filter2Value||'':''" :disabled="readOnly||pending||!!metadataError" :label="category.filter2Label"/><el-input v-else v-model="draft.filter2Value" :disabled="!!metadataError||!category?.filter2Label" maxlength="100" aria-label="行业属性2"/></el-form-item>
 <el-form-item v-if="category?.filter3Label||draft.filter3Value" :label="category?.filter3Label||'原行业属性3（保留原值）'"><MaterialOptionSelect v-if="category?.filter3Controlled" v-model="draft.filter3Value" :category-id="category.id" slot="filter3" :historical-value="original?.categoryId===category.id?original.filter3Value||'':''" :disabled="readOnly||pending||!!metadataError" :label="category.filter3Label"/><el-input v-else v-model="draft.filter3Value" :disabled="!!metadataError||!category?.filter3Label" maxlength="100" aria-label="行业属性3"/></el-form-item>
 <el-form-item class="full" label="内容标签（最多100项）"><DictionarySelect kind="tags" v-model="draft.tagIds" v-model:new-names="draft.tagNames" allow-create :filters="{kind:'label',enabled:true}" :historical="tagHistory" :disabled="readOnly||pending" multiple label="材料普通标签" @selection="rows=>selectedTags=rows"/></el-form-item>
 </div>
 <el-alert v-if="metadataError" :title="metadataError+'；分类及属性暂不可改，文字编辑保留原引用。'" type="warning" :closable="false"/><el-alert v-if="resetNotice" :title="resetNotice" type="warning" :closable="false"/>
 <p class="editor-slim-note">使用当前服务器真实分类及属性候选；没有候选的属性保留原有自由文本语义。受控候选由服务端校验。未改动的历史停用分类、品牌及标签保留。</p>
 </el-form>
 <p v-if="original" class="editor-slim-note">创建：{{beijingTime(original.createdAt)}}；更新：{{beijingTime(original.updatedAt)}}（北京时间）<br/>创建人ID {{original.createdBy}} · 修改人ID {{original.updatedBy}}</p>
</section>
<section v-if="ready" class="editor-panel material-parameters">
 <div class="section-heading"><h2>商品参数</h2><el-button v-if="!readOnly&&canManage(session.user)" text @click="router.push({name:'material-parameter-settings'})">设置小程序展示字段</el-button></div>
 <p class="panel-description">参数随当前材料一并保存。是否向客户展示由全站“小程序展示字段”统一控制，空值不展示。保留来源字段原意，不自动换算价格或库存。</p>
 <p v-if="parameterTask.loading.value" role="status">正在读取商品参数字段…</p><el-alert v-if="parameterTask.error.value" :title="parameterTask.error.value+'；已有参数仍保留，请重试读取。'" type="warning" :closable="false"/><el-button v-if="parameterTask.error.value" :disabled="pending" @click="loadParameterConfig">重新读取参数字段</el-button>
 <el-form v-if="parameterConfig" class="content-form" label-position="top" :disabled="readOnly||pending" @submit.prevent="save"><div class="form-grid">
  <el-form-item v-for="field in parameterConfig.definitions" :key="field.key" :class="{'full':field.maxLength>300}" :label="field.label+(field.unit?'（'+field.unit+'）':'')"><el-input v-model="draft.parameters[field.key]" :type="field.maxLength>300?'textarea':'text'" :rows="field.maxLength>300?3:undefined" :maxlength="field.maxLength||300" :inputmode="field.valueType==='text'?'text':field.valueType==='integer'?'numeric':'decimal'" :aria-label="field.label" :placeholder="field.valueType==='text'?'未填写则不展示':'填写原始数值，0也会保留'" show-word-limit/><span class="parameter-visibility">{{parameterConfig.visibleKeys.includes(field.key)?'小程序展示（有值时）':'仅后台保存'}}</span></el-form-item>
 </div></el-form>
</section>
<template #media><ContentMediaEditor v-if="ready" ref="mediaEditor" unified :key="mediaKey" :content="original||blankContent" type="materials" :etag="etag||''" :read-only="readOnly" :blocked="saving||conflicted" :content-dirty="dirty" @dirty="v=>mediaDirty=v" @busy="v=>mediaBusy=v" @conflict="conflicted=true" @preview-change="previewChanged"/></template>
<template #preview><ContentPreview v-if="ready" :title="draft.title" :description="draft.description" type="materials" :content="original" :items="previewMedia?.items||original?.media||[]" :cover-id="previewMedia?previewMedia.coverId:(original?.cover?.id||null)" :tags="selectedTags" :category="category?.name||original?.category?.name" :brand="selectedBrand?.name||original?.brand?.name" :parameters="customerParameters" :dirty="allDirty"/></template>
</ContentWorkbench></AdminLayout></template>
<style scoped>.parameter-visibility{display:block;width:100%;margin-top:5px;color:var(--sub);font-size:11px}.material-parameters .el-input,.material-parameters .el-textarea{width:100%}</style>
