<script setup>
import {computed,ref,watch} from 'vue';
import {ElMessageBox} from 'element-plus';
import {updateMaterial} from '../api/materials.js';
import {updateDesign} from '../api/designs.js';
import {getWorkCatalog,createAreaTag} from '../api/design-work.js';
import {mediaCollection,mediaBody,mediaSignature,mediaURL,businessPreviewURL} from '../utils/media-values.js';
import {identityRevision} from '../state/session.js';
import {usePageRequest} from '../utils/page-request.js';
import MediaPicker from './MediaPicker.vue';
import MediaPreview from './MediaPreview.vue';
import MediaPreviewDialog from './MediaPreviewDialog.vue';
import MediaUpload from './MediaUpload.vue';
const props=defineProps({content:{type:Object,required:true},type:{type:String,required:true},etag:{type:String,default:''},readOnly:Boolean,blocked:Boolean,contentDirty:Boolean,unified:Boolean});
const emit=defineEmits(['saved','dirty','busy','conflict','preview-change']);const task=usePageRequest();
const items=ref([]),cover=ref(null),base=ref(''),complete=ref(false),saving=ref(false),uploading=ref(false),picker=ref(false),error=ref(''),trace=ref(''),notice=ref(''),uncertain=ref(false);
const preview=ref(null),areaTags=ref([]),areaBusy=ref(false);
if(props.type==='plans')getWorkCatalog().then(result=>{if(Array.isArray(result.data?.tags))areaTags.value=result.data.tags.filter(tag=>tag.kind==='area');}).catch(()=>{});
// 上传排序只保存在本组件内，不进入媒体DTO或保存请求。
const uploadOrder=new Map();
 function collection(){return props.unified&&!props.content.id?{items:[],coverMediaId:null}:mediaCollection(props.content,props.type);}
const signature=()=>mediaSignature(items.value,cover.value),dirty=computed(()=>complete.value&&signature()!==base.value),busy=computed(()=>saving.value||uploading.value||areaBusy.value),disabled=computed(()=>props.readOnly||props.blocked||busy.value||!complete.value||uncertain.value);
watch(dirty,v=>emit('dirty',v),{immediate:true});watch(busy,v=>emit('busy',v));
watch(()=>[props.content.id,props.content.version,props.etag],()=>{try{const value=collection(),next=mediaSignature(value.items,value.coverMediaId);
 if(complete.value&&dirty.value&&next!==base.value){error.value='服务端媒体集合已变化，当前选择已保留，请重新读取核对';complete.value=false;emit('conflict');return;}
 if(!dirty.value){items.value=value.items;cover.value=value.coverMediaId;uploadOrder.clear();}
 base.value=next;complete.value=true;
 }catch(e){complete.value=false;error.value=e.message;}},{immediate:true});
function add(row,order){if(props.readOnly||props.blocked||saving.value||!complete.value||uncertain.value||row.state!=='ready')return;if(items.value.some(m=>m.id===row.id)){notice.value='媒体已在集合中，不重复添加';return;}if(items.value.length>=100){error.value='最多100项媒体';return;}
 if(order?.group&&Number.isSafeInteger(order.index)&&order.index>0){const next=items.value.findIndex(m=>{const prior=uploadOrder.get(m.id);return prior?.group===order.group&&prior.index>order.index;});uploadOrder.set(row.id,order);items.value.splice(next<0?items.value.length:next,0,{...row,sortOrder:0});items.value.forEach((m,i)=>m.sortOrder=i*10);}
 else items.value.push({...row,sortOrder:items.value.length*10});notice.value='已加入待保存集合；未关联新文件保持私有，保存后使用内容所有者地址。';}
function move(index,step){if(disabled.value)return;const next=index+step;if(next<0||next>=items.value.length)return;uploadOrder.clear();[items.value[index],items.value[next]]=[items.value[next],items.value[index]];items.value.forEach((m,i)=>m.sortOrder=i*10);}
function remove(id){if(disabled.value)return;uploadOrder.clear();items.value=items.value.filter(m=>m.id!==id);if(cover.value===id){cover.value=null;notice.value='已移除原封面，最终封面现为无；可重新选择图片。';}}
function discard(){if(disabled.value)return;const value=collection();uploadOrder.clear();items.value=value.items;cover.value=value.coverMediaId;notice.value='已取消尚未提交的媒体修改；已上传文件仍保留在媒体库。';}
async function clear(){if(disabled.value)return;try{await ElMessageBox.confirm('清空此内容的全部媒体引用和封面？不会删除物理文件。','确认清空媒体',{confirmButtonText:'确认清空媒体',cancelButtonText:'保留媒体',type:'warning'});uploadOrder.clear();items.value=[];cover.value=null;}catch{}}
async function save(){
 if(disabled.value||props.contentDirty)return;error.value='';trace.value='';notice.value='';let data;
 try{data=mediaBody(items.value,cover.value);if(!dirty.value){notice.value='媒体没有变化，未发送PATCH';return;}}catch(e){error.value=e.message;return;}
 const rev=identityRevision(),target=props.content.id,kind=props.type;saving.value=true;
 try{if(!items.value.length&&mediaCollection(props.content,kind).items.length)await ElMessageBox.confirm('确认将完整媒体集合保存为空并清空封面？','保存空媒体集合',{confirmButtonText:'确认保存空集合',cancelButtonText:'继续编辑',type:'warning'});
  if(!task.isCurrent(rev))return;const r=kind==='materials'?await updateMaterial(target,data,props.etag):await updateDesign(kind,target,data,props.etag);
  if(!task.isCurrent(rev))return;const value=mediaCollection(r.data,kind);
  if(r.data.id!==target||!r.etag||mediaSignature(value.items,value.coverMediaId)!==signature())throw new Error('媒体保存响应不完整，请重新读取核对');
  items.value=value.items;cover.value=value.coverMediaId;uploadOrder.clear();base.value=signature();notice.value='媒体和封面已在同一次PATCH中保存；其他字段及方案材料关系未提交。';emit('saved',r);
 }catch(e){if(task.isCurrent(rev)&&!['cancel','close'].includes(e)){error.value=e.status===412?'媒体版本冲突，当前媒体选择、排序与封面已保留，请重新读取核对。':e.message;trace.value=e.requestId||'';if(e.status===412||['TIMEOUT','NETWORK_ERROR','CANCELLED'].includes(e.code)||!e.code){uncertain.value=true;emit('conflict');}}}
 finally{if(task.isCurrent(rev))saving.value=false;}
}
function setArea(row,value){if(disabled.value)return;row.areaTagId=value||null;}
async function onAreaChange(row,value){
 if(disabled.value)return;
 const text=typeof value==='string'?value.trim():'';
 if(text&&!areaTags.value.some(tag=>tag.id===value)){
  const matched=areaTags.value.find(tag=>tag.name===text);
  if(matched){setArea(row,matched.id);return;}
  if([...text].length>20){error.value='区域名称最多20个字符';return;}
  areaBusy.value=true;error.value='';
  try{
   const result=await createAreaTag(text),tag=result.data;
   if(!tag||tag.kind!=='area'||!tag.id||typeof tag.name!=='string')throw Error('区域标签响应无效');
   if(!areaTags.value.some(item=>item.id===tag.id))areaTags.value.push({id:tag.id,kind:'area',name:tag.name});
   row.areaTagId=tag.id;
  }catch(e){error.value=e.message||'创建区域标签失败';}
  finally{areaBusy.value=false;}
  return;
 }
 setArea(row,value||null);
}
function beginDrag(e,index){if(disabled.value){e.preventDefault();return;}e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('application/x-mmj-media-index',String(index));}
function dropMedia(e,index){if(disabled.value)return;const raw=e.dataTransfer.getData('application/x-mmj-media-index');if(!/^\d+$/.test(raw))return;const from=Number(raw);if(from===index||from>=items.value.length)return;uploadOrder.clear();const [row]=items.value.splice(from,1);items.value.splice(index,0,row);items.value.forEach((m,i)=>m.sortOrder=i*10);}
function getDraft(){
 if(!complete.value||uncertain.value)throw new Error('媒体集合未确认。请重新读取最新数据后再保存。');
 return mediaBody(items.value,cover.value);
}
defineExpose({getDraft});
watch([items,cover],()=>emit('preview-change',{items:items.value.map(row=>({...row})),coverId:cover.value}),{deep:true,immediate:true});
</script>
<template><section class="content-media-editor">
<div class="section-heading"><h2>封面 · 图片 · 演示视频</h2><el-tag type="info" size="small">{{items.length}}个业务媒体</el-tag></div>
<p class="panel-description">使用真实业务媒体ID。排序、封面及引用作为一个完整集合保存；解除引用不会删除文件。</p>
<el-alert v-if="!unified&&contentDirty&&!readOnly" title="基本信息未保存。请先保存基本信息，再使用新版本单独保存媒体；两次请求不是一个事务。" type="info" :closable="false"/>
<el-alert v-if="error" :title="error" type="error" :closable="false"/><p v-if="trace" class="trace">请求编号：{{trace}}</p><el-alert v-if="notice" :title="notice" type="info" :closable="false"/>
<div v-if="!readOnly" class="form-actions"><el-button :disabled="disabled" @click="picker=!picker">{{picker?'收起媒体选择':'添加或上传媒体'}}</el-button><el-button :disabled="disabled||cover===null" @click="cover=null">明确不设置封面</el-button></div>
<div class="media-picker-panel" v-if="picker&&!readOnly"><h3>选择业务媒体</h3><p class="editor-slim-note">仅使用后端已确认purpose=business的结果，客户头像不会进入业务媒体选择。</p><MediaPicker browse-only :disabled="saving||blocked||uncertain||!complete" @select="add" @busy="v=>uploading=v"/></div>
<MediaUpload v-if="!readOnly" :disabled="blocked||saving||uncertain||!complete" @uploaded="add" @busy="v=>uploading=v"/>
<div class="media-stack">
<article v-for="(row,index) in items" :key="row.id" class="media-asset" :draggable="!disabled" @dragstart="beginDrag($event,index)" @dragover.prevent @drop.prevent.stop="dropMedia($event,index)" :class="{'is-cover':cover===row.id}">
 <button v-if="!readOnly" class="order-handle" :disabled="disabled" :draggable="!disabled" @dragstart.stop="beginDrag($event,index)" :aria-label="'拖动媒体'+row.id">⠿</button><MediaPreview :media="row" :url="businessPreviewURL(row)" :openable="type==='plans'" @open-image="preview=row"/>
 <div class="media-asset-info"><div class="media-asset-title">{{row.originalName||('业务媒体 #'+row.id)}} <el-tag v-if="cover===row.id" size="small">封面</el-tag></div><p class="media-asset-meta">{{row.kind==='image'?'图片':'视频'}} · {{row.mimeType}} · {{row.sizeBytes}}字节 · 顺序{{index+1}}</p>
 <div v-if="type==='plans'&&row.kind==='image'" class="area-tag-row"><span class="muted small">区域标签</span><el-select :model-value="row.areaTagId||''" :disabled="disabled" size="small" filterable allow-create default-first-option :reserve-keyword="false" :loading="areaBusy" placeholder="选择区域，或输入自定义名称回车" @update:model-value="value=>onAreaChange(row,value)"><el-option label="未标注" value=""/><el-option v-for="tag in areaTags" :key="tag.id" :label="tag.name" :value="tag.id"/><el-option v-if="row.areaTagId&&!areaTags.some(tag=>tag.id===row.areaTagId)" :label="'历史区域 #'+row.areaTagId" :value="row.areaTagId"/></el-select></div>
 <div class="media-asset-actions"><el-button @click="preview=row">预览</el-button><template v-if="!readOnly"><el-button :disabled="disabled||row.kind!=='image'||cover===row.id" :aria-label="'将媒体'+row.id+'设为封面'" @click="cover=row.id">设为封面</el-button><el-button :disabled="disabled||index===0" :aria-label="'上移媒体'+row.id" @click="move(index,-1)">上移</el-button><el-button :disabled="disabled||index===items.length-1" :aria-label="'下移媒体'+row.id" @click="move(index,1)">下移</el-button><el-button type="danger" plain :disabled="disabled" :aria-label="'移除媒体引用'+row.id" @click="remove(row.id)">移除引用</el-button></template></div>
 </div>
</article></div>
<div v-if="!items.length" class="editor-empty-media">尚无关联图片或视频{{readOnly?'':'，可从业务媒体库选择或安全上传。'}}</div>
<div v-if="!readOnly&&!unified" class="form-actions"><el-button type="primary" :disabled="disabled||contentDirty||!dirty" :loading="saving" @click="save">保存媒体与封面</el-button><el-button :disabled="disabled||!dirty" @click="discard">取消媒体修改</el-button><el-button :disabled="disabled||!items.length" @click="clear">清空全部媒体</el-button><span class="muted small">{{dirty?'有未保存的媒体修改':'媒体未修改'}}</span></div>
<p class="editor-slim-note">共享文件可能关联多个内容。此处只管理引用，不提供物理文件删除；待保存媒体通过受认证的后台入口预览；预览使用后台鉴权入口。</p>
<MediaPreviewDialog :media="preview" :rotate-images="type==='plans'" @close="preview=null"/>
</section></template>
