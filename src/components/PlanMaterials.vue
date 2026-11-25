<script setup>
import {computed,ref,watch} from 'vue';
import {ElMessageBox} from 'element-plus';
import {listMaterials} from '../api/materials.js';
import {replacePlanMaterials} from '../api/designs.js';
import {planLinks,relationItems,contentEtag} from '../utils/design-values.js';
import {materialImage,validId} from '../utils/material-values.js';
import {businessPreviewURL} from '../utils/media-values.js';
import {identityRevision} from '../state/session.js';
import {usePageRequest} from '../utils/page-request.js';
import MediaPreviewDialog from './MediaPreviewDialog.vue';
const props=defineProps({plan:{type:Object,required:true},etag:{type:String,required:true},readOnly:Boolean,blocked:Boolean,contentDirty:Boolean,unified:Boolean});
const emit=defineEmits(['dirty','busy','saved','conflict']);
const task=usePageRequest(),base=ref([]),links=ref([]),complete=ref(false),saving=ref(false),relationError=ref(''),relationId=ref(''),notice=ref(''),uncertain=ref(false),failedImages=ref({});
const q=ref(''),page=ref(1),candidates=ref([]),total=ref(0);
const previewCover=ref(null);
function coverURL(row){return row.available?(row.material.cover?.adminPreviewUrl?businessPreviewURL(row.material.cover)+'?size=screen':materialImage(row.material.cover,row.materialId)):'';}
function canPreviewCover(row){return Boolean(coverURL(row)&&businessPreviewURL(row.material.cover));}
const signature=rows=>JSON.stringify(rows.map(row=>({materialId:row.materialId,sortOrder:row.sortOrder})).sort((a,b)=>a.materialId<b.materialId?-1:a.materialId>b.materialId?1:0));
const dirty=computed(()=>signature(links.value)!==signature(base.value));
watch(dirty,value=>emit('dirty',value),{immediate:true});watch(saving,value=>emit('busy',value));
// 编辑期间不因数字输入重排行，避免表格复用数字控件时错显原行值；保存后采用服务器的稳定顺序。
const displayed=computed(()=>links.value);
const disabled=computed(()=>props.readOnly||props.blocked||saving.value||!complete.value);
watch(()=>[props.plan.id,props.plan.version,props.etag],()=>{
 try{
  if(props.plan.id)contentEtag('plans',props.plan.id,props.etag);const incoming=planLinks(props.plan.materials);
  if(complete.value&&dirty.value&&signature(incoming)!==signature(base.value)){relationError.value='服务端关联集合已变化，未提交修改已保留；请重新读取并人工核对';complete.value=false;emit('conflict');return;}
  if(!dirty.value)links.value=incoming.map(row=>({...row}));
  else{const fresh=new Map(incoming.map(row=>[row.materialId,row]));links.value=links.value.map(row=>fresh.has(row.materialId)?{...fresh.get(row.materialId),sortOrder:row.sortOrder}:row);}
  base.value=incoming.map(row=>({...row}));complete.value=true;
 }catch(e){complete.value=false;relationError.value=e.message;}
},{immediate:true});
function load(){candidates.value=[];if([...q.value].length>100){task.abort();task.error.value='关键词最多100字符';return;}
 task.run(signal=>listMaterials({q:q.value.trim()||undefined,state:'normal',page:page.value,pageSize:20},signal),res=>{const last=Math.max(1,Math.ceil(res.data.total/20));if(page.value>last){page.value=last;load();return;}candidates.value=res.data.items;total.value=res.data.total;});
}
function search(){page.value=1;load();}
function add(row){
 if(disabled.value)return;
 if(!validId(row.id)||row.type!=='materials'||row.state!=='normal'){relationError.value='只能新增正常材料';return;}
 if(links.value.some(link=>link.materialId===row.id)){notice.value='该材料已在关联集合中，不重复添加';return;}
 if(links.value.length>=100){relationError.value='关联材料最多100项';return;}
 links.value.push({materialId:row.id,sortOrder:0,available:true,material:row});notice.value='已加入待保存集合；尚未提交到服务器';
}
function remove(id){if(!disabled.value)links.value=links.value.filter(row=>row.materialId!==id);}
async function save(){
 if(disabled.value||uncertain.value||props.contentDirty)return;
 relationError.value='';relationId.value='';notice.value='';let items;
 try{items=relationItems(links.value);contentEtag('plans',props.plan.id,props.etag);if(!dirty.value){notice.value='关联没有实际变化，未发送PUT';return;}}catch(e){relationError.value=e.message;return;}
 const rev=identityRevision(),target=props.plan.id,etag=props.etag;saving.value=true;
 try{
  if(!items.length&&base.value.length)await ElMessageBox.confirm('确认清空此方案的全部材料关联？只解除关系，不删除任何材料或媒体。','确认清空全部关联',{type:'warning',confirmButtonText:'确认清空关联',cancelButtonText:'保留关联'});
  if(!task.isCurrent(rev)||props.plan.id!==target)return;
  const result=await replacePlanMaterials(target,items,etag);if(!task.isCurrent(rev)||props.plan.id!==target)return;
  contentEtag('plans',target,result.etag);const saved=planLinks(result.data.items);
  if(result.data.id!==target||!Number.isInteger(result.data.version)||signature(saved)!==signature(items))throw new Error('服务器关联结果与提交集合不一致，请重新读取核对');
  base.value=saved.map(row=>({...row}));links.value=saved.map(row=>({...row}));notice.value='材料关系已单独保存；与基本信息保存是两个独立请求';
  emit('saved',{...result.data,etag:result.etag});
 }catch(e){if(task.isCurrent(rev)&&!['cancel','close'].includes(e)){
  relationError.value=e.status===412?'关联版本冲突，未提交的关联修改已保留。请重新读取并人工核对，未自动重试。':e.message;relationId.value=e.requestId||'';
  if(e.status===412||['TIMEOUT','NETWORK_ERROR'].includes(e.code)||!e.code){uncertain.value=true;emit('conflict');}
 }}finally{if(task.isCurrent(rev))saving.value=false;}
}
let dragMaterial=null;
function dragLink(e,row){if(disabled.value){e.preventDefault();return;}dragMaterial=row.materialId;e.dataTransfer.setData('application/x-mmj-link',row.materialId);}
function dropLink(e,row){const id=e.dataTransfer.getData('application/x-mmj-link');if(disabled.value||!id||id!==dragMaterial)return;const ordered=[...displayed.value],from=ordered.findIndex(r=>r.materialId===id),to=ordered.findIndex(r=>r.materialId===row.materialId);if(from<0||to<0)return;const [m]=ordered.splice(from,1);ordered.splice(to,0,m);links.value=ordered.map((r,i)=>({...r,sortOrder:i*10}));dragMaterial=null;notice.value='关联顺序已加入草稿，请统一保存设计方案';}
function move(index,step){if(disabled.value)return;const next=index+step;if(next<0||next>=links.value.length)return;[links.value[index],links.value[next]]=[links.value[next],links.value[index]];links.value.forEach((row,i)=>row.sortOrder=i*10);}
function getDraft(){
 if(!complete.value||uncertain.value)throw new Error('材料关联未确认。请重新读取最新数据后再保存。');
 return relationItems(links.value);
}
defineExpose({dirty,saving,getDraft});
if(!props.readOnly)load();
</script>
<template><section class="plan-materials">
<div class="section-heading"><h2>关联装修材料</h2><el-tag type="info" size="small">{{links.length}}项</el-tag></div><p class="panel-description">关联材料及排序随方案统一保存。移除关系不会删除材料、媒体或其他内容。</p>
<el-alert v-if="!unified&&contentDirty&&!readOnly" title="请先保存基本信息，再使用最新ETag保存材料关系；这些请求不是一个原子事务。" type="info" :closable="false"/><el-alert v-if="relationError" :title="relationError" type="error" :closable="false"/><p v-if="relationId" class="trace">请求编号：{{relationId}}</p><el-alert v-if="notice" :title="notice" type="info" :closable="false"/>
<div v-for="(row,index) in displayed" :key="row.materialId" class="related-row" @dragover.prevent @drop.prevent="dropLink($event,row)"><button v-if="!readOnly" class="order-handle" :disabled="disabled" draggable="true" @dragstart="dragLink($event,row)" @dragend="dragMaterial=null" aria-label="拖动关联材料">⠿</button>
 <button v-if="canPreviewCover(row)" type="button" class="plan-cover-trigger" :aria-label="'打开关联材料大图：'+row.material.title" @click="previewCover=row.material.cover"><img loading="lazy" decoding="async" v-if="!failedImages[row.materialId]" class="table-cover" :src="coverURL(row)" alt="" @error="failedImages[row.materialId]=true"/><span v-else title="缩略图未加载，可打开大图后重试">打开大图</span></button>
 <span v-else class="muted small">无可用封面</span>
 <div class="related-info"><strong>{{row.available?row.material.title:'已下架或不可用的历史材料'}}</strong><p class="muted">材料ID {{row.materialId}} · {{row.available?(row.material.category?.name||'未取得分类'):(row.state==='archived'?'已归档':row.state==='deleted'?'已删除':'不可用')}}</p></div>
 <div v-if="!readOnly" class="related-controls"><el-input-number v-model="row.sortOrder" :min="-2147483648" :max="2147483647" :precision="0" :disabled="disabled" :aria-label="'材料'+row.materialId+'关联排序'"/><el-button size="small" :disabled="disabled||index===0" @click="move(index,-1)">上移</el-button><el-button size="small" :disabled="disabled||index===links.length-1" @click="move(index,1)">下移</el-button><el-button type="danger" plain size="small" :disabled="disabled" @click="remove(row.materialId)">移除关联</el-button></div><span v-else class="muted small">排序 {{row.sortOrder}}</span>
</div><p v-if="!links.length" class="editor-empty-media">尚未关联装修材料</p>
<template v-if="!readOnly"><div v-if="!unified" class="form-actions"><el-button type="primary" :disabled="disabled||contentDirty||uncertain||!dirty" :loading="saving" @click="save">保存材料关系</el-button><span class="muted small">{{dirty?'有未保存关联修改':'关联未修改'}}</span></div><p v-if="uncertain" class="field-error">请使用页面顶部重新读取，放弃前会保留输入。</p>
<h3>从真实材料库添加</h3><el-form class="filter-bar" @submit.prevent="search"><el-input v-model="q" aria-label="候选材料关键词" placeholder="搜索材料名称或描述" :disabled="disabled"/><el-button native-type="submit" :disabled="disabled" :loading="task.loading.value">搜索材料</el-button></el-form><el-alert v-if="task.error.value" :title="task.error.value" type="error" :closable="false"/>
<div class="table-wrap"><el-table :data="candidates" row-key="id" empty-text="暂无可关联的正常材料"><el-table-column prop="title" label="候选材料" min-width="150"/><el-table-column label="分类 / 品牌" min-width="140"><template #default="{row}">{{row.category?.name||'—'}} / {{row.brand?.name||'—'}}</template></el-table-column><el-table-column label="操作" width="110"><template #default="{row}"><el-button size="small" :disabled="disabled||links.some(link=>link.materialId===row.id)||links.length>=100" @click="add(row)">{{links.some(link=>link.materialId===row.id)?'已关联':'添加材料'}}</el-button></template></el-table-column></el-table></div><el-pagination v-model:current-page="page" :page-size="20" :total="total" :disabled="disabled" layout="total, prev, pager, next" @current-change="load"/>
</template>
<MediaPreviewDialog :media="previewCover" rotate-images @close="previewCover=null"/>
</section></template>
