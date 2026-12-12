<script setup>
import {computed,ref,watch,onBeforeUnmount} from 'vue';
import {onBeforeRouteLeave} from 'vue-router';
import {ElMessageBox} from 'element-plus';
import AdminLayout from '../../layouts/AdminLayout.vue';
import {session,identityRevision} from '../../state/session.js';
import {usePageRequest} from '../../utils/page-request.js';
import {parameterSettings,selectedParameterKeys} from '../../utils/material-parameters.js';
import {getMaterialParameterSettings,saveMaterialParameterSettings} from '../../api/material-parameters.js';
const task=usePageRequest(),snapshot=ref(null),selected=ref([]),busy=ref(false),blocked=ref(true),error=ref(''),notice=ref(''),trace=ref('');
const manager=computed(()=>['admin','super_admin'].includes(session.user?.role));
const selection=computed(()=>snapshot.value?selectedParameterKeys(selected.value,snapshot.value.definitions):[]);
const dirty=computed(()=>snapshot.value&&JSON.stringify(selection.value)!==JSON.stringify(selectedParameterKeys(snapshot.value.visibleKeys,snapshot.value.definitions)));
const unavailable=computed(()=>!manager.value||!snapshot.value||busy.value||blocked.value||task.loading.value);
function accept(result){const next=parameterSettings(result);snapshot.value=next;selected.value=[...next.visibleKeys];blocked.value=false;}
function load(){if(busy.value||!manager.value)return;error.value='';notice.value='';trace.value='';blocked.value=true;task.run(getMaterialParameterSettings,accept);}
async function discard(){if(busy.value)return false;if(!dirty.value)return true;try{await ElMessageBox.confirm('放弃尚未保存的小程序展示字段选择？','放弃未保存设置',{confirmButtonText:'放弃并继续',cancelButtonText:'继续编辑',type:'warning'});return true;}catch{return false;}}
async function reload(){if(await discard())load();}
function toggle(key,value){if(unavailable.value)return;selected.value=value?[...selected.value.filter(item=>item!==key),key]:selected.value.filter(item=>item!==key);}
async function save(){
 if(unavailable.value||!dirty.value)return;
 let keys;try{keys=selectedParameterKeys(selected.value,snapshot.value.definitions);}catch(e){error.value=e.message;return;}
 const rev=identityRevision(),version=snapshot.value.version,etag=snapshot.value.etag;busy.value=true;blocked.value=true;error.value='';notice.value='';trace.value='';
 try{
  await saveMaterialParameterSettings(keys,etag);if(!task.isCurrent(rev))return;
  const result=await getMaterialParameterSettings();if(!task.isCurrent(rev))return;
  const next=parameterSettings(result);
  if(next.version<=version||JSON.stringify(selectedParameterKeys(next.visibleKeys,next.definitions))!==JSON.stringify(keys))throw new Error('展示字段保存后读回不一致，请重新读取核对');
  accept(result);notice.value='展示字段已保存，对所有材料统一生效；没有填写值的字段不会显示。';
 }catch(e){if(task.isCurrent(rev)){error.value=(e.status===412?'其他管理员已修改设置，当前选择已保留。':e.message)+' 请重新读取核对，未自动重试。';trace.value=e.requestId||'';}}
 finally{if(task.isCurrent(rev))busy.value=false;}
}
onBeforeRouteLeave(discard);
function unload(event){if(dirty.value||busy.value){event.preventDefault();event.returnValue='';}}
window.addEventListener('beforeunload',unload);onBeforeUnmount(()=>window.removeEventListener('beforeunload',unload));
watch(()=>[session.status,session.user?.id,session.user?.role],()=>{task.abort();snapshot.value=null;selected.value=[];busy.value=false;blocked.value=true;if(session.status==='authenticated'&&manager.value)load();});
load();
</script>
<template><AdminLayout>
 <div class="page-title"><div><h1>小程序展示字段</h1><p class="page-subtitle">统一选择所有材料在小程序详情中展示的商品参数。</p></div><div class="form-actions"><el-button :disabled="busy" @click="reload">重新读取</el-button><el-button type="primary" :loading="busy" :disabled="unavailable||!dirty" @click="save">保存展示字段</el-button></div></div>
 <el-alert v-if="error||task.error.value" :title="error||task.error.value" type="error" :closable="false"/><p v-if="trace||task.requestId.value" class="trace">请求编号：{{trace||task.requestId.value}}</p><el-alert v-if="notice" :title="notice" type="success" :closable="false"/>
 <p v-if="task.loading.value" role="status">正在读取展示字段设置…</p>
 <section v-if="snapshot" class="editor-panel">
  <div class="section-heading"><h2>商品参数</h2><el-tag type="info">已选 {{selected.length}} / {{snapshot.definitions.length}} 项 · 版本 {{snapshot.version}}</el-tag></div>
  <p class="panel-description">勾选后点击保存，选择会统一应用到所有材料。未勾选的参数仅保留在后台；已勾选但为空的字段不展示。材料名称、分类、品牌、介绍及原有筛选属性保持现有展示方式。</p>
  <el-alert title="参考价格、来源库存及来源系统字段默认不勾选；如需向客户展示，请核对数据含义后主动勾选。" type="info" :closable="false"/>
  <div class="parameter-selection" role="group" aria-label="小程序展示字段选择"><label v-for="field in snapshot.definitions" :key="field.key" class="parameter-option"><el-checkbox :model-value="selected.includes(field.key)" :disabled="unavailable" :aria-label="'展示'+field.label" @change="value=>toggle(field.key,value)">{{field.label}}</el-checkbox><span v-if="field.sensitive" class="muted small">默认隐藏</span><span v-if="field.unit" class="muted small">{{field.unit}}</span></label></div>
  <p class="editor-slim-note">{{blocked?'保存结果未确认或设置尚未就绪，请重新读取后核对。':dirty?'有未保存的字段选择。':'当前展示字段已读取。'}}</p>
 </section>
</AdminLayout></template>
<style scoped>.parameter-selection{display:grid;grid-template-columns:repeat(auto-fit,minmax(235px,1fr));gap:12px;margin:20px 0}.parameter-option{display:flex;align-items:center;gap:10px;padding:9px 12px;border:1px solid var(--line);border-radius:9px;min-width:0}.parameter-option .el-checkbox{margin-right:0;min-width:0}.parameter-option :deep(.el-checkbox__label){white-space:normal;overflow-wrap:anywhere}.parameter-option>span{flex:none}</style>
