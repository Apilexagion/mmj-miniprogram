<script setup>
import ManualOrder from '../../components/ManualOrder.vue';
import {computed,ref,watch} from 'vue';
import {useRoute,useRouter} from 'vue-router';
import {ElMessageBox} from 'element-plus';
import AdminLayout from '../../layouts/AdminLayout.vue';
import ExcelImport from '../../components/ExcelImport.vue';
import {beijingTime} from '../../utils/display-time.js';
import DictionarySelect from '../../components/DictionarySelect.vue';
import MaterialOptionSelect from '../../components/MaterialOptionSelect.vue';
import ListPagination from '../../components/ListPagination.vue';
import {listMaterials,getMaterial,materialState,deleteMaterial,batchMaterialState} from '../../api/materials.js';
import {findDictionary} from '../../api/dictionaries.js';
import {session,identityRevision} from '../../state/session.js';
import {validId,queryPage,canManage,stateNames,materialImage} from '../../utils/material-values.js';
import {usePageRequest} from '../../utils/page-request.js';
const route=useRoute(),router=useRouter(),task=usePageRequest(),optionsTask=usePageRequest(),items=ref([]),total=ref(0),selection=ref([]),busy=ref(false),uncertain=ref(false),notice=ref(''),actionError=ref(''),actionRequestId=ref(''),batchResult=ref(null),failedImages=ref({});
const initial=route.query;
const filters=ref({q:typeof initial.q==='string'?initial.q:'',categoryId:validId(initial.categoryId)?initial.categoryId:null,brandId:validId(initial.brandId)?initial.brandId:null,state:['normal','archived'].includes(initial.state)?initial.state:'',filter1:typeof initial.filter1==='string'?initial.filter1:'',filter2:typeof initial.filter2==='string'?initial.filter2:'',filter3:typeof initial.filter3==='string'?initial.filter3:'',tagIds:typeof initial.tagIds==='string'?initial.tagIds.split(',').filter(validId):[]});
const page=ref(queryPage(initial.page)),pageSize=ref([20,50,100].includes(Number(initial.pageSize))?Number(initial.pageSize):20),root=ref(null),child=ref(null);
const managing=computed(()=>canManage(session.user)),table=ref(null);
const allSelected=computed(()=>items.value.length>0&&selection.value.length===items.value.length);
const eligible=action=>selection.value.filter(row=>row.state===(action==='archive'?'normal':'archived'));
function selectAll(checked){if(!table.value)return;table.value.clearSelection();if(checked)for(const row of items.value)table.value.toggleRowSelection(row,true);}
const categoryFilters=computed(()=>({parentId:'null'}));
const childFilters=computed(()=>({parentId:root.value?.id||'null'}));
const selectedCategory=computed(()=>child.value||root.value);
const attributeCategory=computed(()=>selectedCategory.value?.parentId?selectedCategory.value:null);
function params(){return{page:page.value,pageSize:pageSize.value,...Object.fromEntries(Object.entries(filters.value).filter(([,value])=>Array.isArray(value)?value.length:value!==null&&value!=='' ).map(([key,value])=>[key,Array.isArray(value)?value.join(','):value]))};}
async function load(){selection.value=[];items.value=[];const query=params();if([...filters.value.q].length>100){task.abort();task.error.value='关键词最多100字符';return;}
 task.run(signal=>listMaterials(query,signal),res=>{
  const last=Math.max(1,Math.ceil(res.data.total/pageSize.value));if(page.value>last){page.value=last;search(false);return;}
  items.value=res.data.items;total.value=res.data.total;failedImages.value={};
  if(uncertain.value){uncertain.value=false;actionError.value='';}
 });
}
function search(reset=true){if(reset)page.value=1;const query=Object.fromEntries(Object.entries(params()).map(([key,value])=>[key,String(value)]));router.replace({name:'materials',query}).then(failure=>{if(failure)load();}).catch(()=>{});}
function categoryChange(row,isChild=false){optionsTask.abort();if(isChild)child.value=row;else{root.value=row;child.value=null;}filters.value.categoryId=(child.value||root.value)?.id||null;filters.value.filter1='';filters.value.filter2='';filters.value.filter3='';search();}
function clear(){filters.value={q:'',categoryId:null,brandId:null,state:'',filter1:'',filter2:'',filter3:'',tagIds:[]};root.value=null;child.value=null;search();}
function pagination(){selection.value=[];search(false);}
function open(row,view=false){router.push({name:'material-edit',params:{id:row.id},...(view?{query:{view:'1'}}:{})});}
async function stateAction(row,action){
 if(busy.value||uncertain.value||!managing.value)return;busy.value=true;actionError.value='';notice.value='';const rev=identityRevision();
 try{
  const current=await getMaterial(row.id);if(!task.isCurrent(rev))return;
  if(current.data.version!==row.version){actionError.value='其他人已修改此材料，请先重新加载列表；没有执行状态操作。';return;}
  await ElMessageBox.confirm(action==='delete'?`删除“${current.data.title}”？普通后台不能恢复；不会删除共享媒体文件。`:`确认${action==='archive'?'归档（停止公开展示）':'恢复公开展示'}“${current.data.title}”？`,'确认材料操作',{type:'warning',confirmButtonText:'确认'+(action==='delete'?'删除':action==='archive'?'归档':'恢复'),cancelButtonText:'取消'});
  if(!task.isCurrent(rev))return;if(!current.etag)throw new Error('详情未返回ETag，已停止操作');
  if(action==='delete')await deleteMaterial(row.id,current.etag);else await materialState(row.id,action,current.etag);
  if(task.isCurrent(rev)){notice.value='操作成功';await load();}
 }catch(e){if(task.isCurrent(rev)&&!['cancel','close'].includes(e)){actionError.value=e.message||'操作未完成';actionRequestId.value=e.requestId||'';uncertain.value=['TIMEOUT','NETWORK_ERROR'].includes(e.code);}}
 finally{if(task.isCurrent(rev))busy.value=false;}
}
async function batch(action){
 if(busy.value||uncertain.value||!managing.value)return;
 if(!selection.value.length||selection.value.length>100){actionError.value='请选择1～100条材料';return;}
 try{await ElMessageBox.confirm(`对选中的${selection.value.length}条材料执行批量${action==='archive'?'归档':'恢复'}？逐项处理，可能部分失败。`,'确认批量状态操作',{confirmButtonText:'确认执行',cancelButtonText:'取消',type:'warning'});}catch{return;}
 const rev=identityRevision();busy.value=true;actionError.value='';batchResult.value=null;
 const targets=eligible(action).map(row=>({id:row.id,version:row.version}));if(!targets.length){busy.value=false;return;}
 try{const result=await batchMaterialState(action,targets);if(task.isCurrent(rev)){batchResult.value=result.data;await load();}}
 catch(e){if(task.isCurrent(rev)){actionError.value=e.message;actionRequestId.value=e.requestId||'';uncertain.value=['TIMEOUT','NETWORK_ERROR'].includes(e.code);}}
 finally{if(task.isCurrent(rev))busy.value=false;}
}
watch(()=>route.query,query=>{
 const allowed=['q','categoryId','brandId','state','filter1','filter2','filter3','tagIds','page','pageSize'];
 const invalid=Object.entries(query).some(([key,value])=>!allowed.includes(key)||typeof value!=='string')
  ||['categoryId','brandId'].some(key=>query[key]!==undefined&&!validId(query[key]))
  ||query.state!==undefined&&!['normal','archived'].includes(query.state)
  ||query.tagIds!==undefined&&(query.tagIds.split(',').length>100||query.tagIds.split(',').some(id=>!validId(id)))
  ||query.page!==undefined&&(!/^[1-9]\d*$/.test(query.page)||!Number.isSafeInteger(Number(query.page)))
  ||query.pageSize!==undefined&&!['20','50','100'].includes(query.pageSize);
 if(invalid){task.abort();optionsTask.abort();items.value=[];selection.value=[];total.value=0;task.error.value='筛选地址含有非法参数，请清除筛选后重试';return;}
 const previousCategory=filters.value.categoryId;
 filters.value={q:typeof query.q==='string'?query.q:'',categoryId:validId(query.categoryId)?query.categoryId:null,brandId:validId(query.brandId)?query.brandId:null,state:['normal','archived'].includes(query.state)?query.state:'',filter1:typeof query.filter1==='string'?query.filter1:'',filter2:typeof query.filter2==='string'?query.filter2:'',filter3:typeof query.filter3==='string'?query.filter3:'',tagIds:typeof query.tagIds==='string'?query.tagIds.split(',').filter(validId):[]};
 page.value=queryPage(query.page);pageSize.value=[20,50,100].includes(Number(query.pageSize))?Number(query.pageSize):20;
 if(previousCategory!==filters.value.categoryId){root.value=null;child.value=null;optionsTask.abort();}
 if(filters.value.categoryId&&!root.value){const selected=filters.value.categoryId;optionsTask.run(async signal=>{const cat=await findDictionary('categories',selected,undefined,{},signal);return{cat,parent:cat.parentId?await findDictionary('categories',cat.parentId,undefined,{parentId:'null'},signal):cat};},({cat,parent})=>{if(filters.value.categoryId===selected){root.value=parent;child.value=cat.parentId?cat:null;}});}
 load();
},{immediate:true});
</script>
<template><AdminLayout><div class="page-title"><div><span class="eyebrow">材料运营</span><h1>材料管理</h1><p class="page-subtitle">管理真实材料、图片与视频，维护公开状态和展示顺序。</p></div></div>
<el-form class="filter-bar" @submit.prevent="search" label-position="top">
 <el-form-item label="关键词"><el-input v-model="filters.q" placeholder="材料名称或描述，最多100字符" clearable/></el-form-item>
 <el-form-item label="一级分类"><DictionarySelect kind="categories" :model-value="root?.id||null" :historical="root?[root]:[]" :filters="categoryFilters" allow-disabled label="一级分类筛选" @select="row=>categoryChange(row)"/></el-form-item>
 <el-form-item v-if="root" label="二级分类"><DictionarySelect kind="categories" :model-value="child?.id||null" :historical="child?[child]:[]" :filters="childFilters" allow-disabled label="二级分类筛选" @select="row=>categoryChange(row,true)"/></el-form-item>
 <el-form-item label="品牌"><DictionarySelect kind="brands" v-model="filters.brandId" :filters="{}" allow-disabled label="品牌筛选"/></el-form-item>
 <el-form-item label="普通标签"><DictionarySelect kind="tags" v-model="filters.tagIds" :filters="{kind:'label',enabled:true}" multiple label="标签筛选"/></el-form-item>
 <el-form-item label="状态"><el-select v-model="filters.state" aria-label="材料状态筛选" placeholder="正常及归档"><el-option label="正常及归档" value=""/><el-option label="正常" value="normal"/><el-option label="已归档" value="archived"/></el-select></el-form-item>
 <el-form-item v-if="attributeCategory?.filter1Label" :label="attributeCategory.filter1Label"><MaterialOptionSelect v-if="attributeCategory?.filter1Controlled" v-model="filters.filter1" :category-id="attributeCategory.id" slot="filter1" :label="attributeCategory.filter1Label"/><el-input v-else v-model="filters.filter1" placeholder="行业属性精确筛选"/></el-form-item>
 <el-form-item v-if="attributeCategory?.filter2Label" :label="attributeCategory.filter2Label"><MaterialOptionSelect v-if="attributeCategory?.filter2Controlled" v-model="filters.filter2" :category-id="attributeCategory.id" slot="filter2" :label="attributeCategory.filter2Label"/><el-input v-else v-model="filters.filter2" placeholder="行业属性精确筛选"/></el-form-item>
 <el-form-item v-if="attributeCategory?.filter3Label" :label="attributeCategory.filter3Label"><MaterialOptionSelect v-if="attributeCategory?.filter3Controlled" v-model="filters.filter3" :category-id="attributeCategory.id" slot="filter3" :label="attributeCategory.filter3Label"/><el-input v-else v-model="filters.filter3" placeholder="行业属性精确筛选"/></el-form-item>
 <div class="filter-actions"><el-button type="primary" native-type="submit" :loading="task.loading.value">查询材料</el-button><el-button @click="clear">清除筛选</el-button><el-button :loading="task.loading.value" @click="load">重新加载</el-button></div>
</el-form><p class="muted small">一级分类包含直属二级。行业属性仅在明确选择二级分类后开放，避免不同槽位含义混用。刷新保留已提交的筛选参数。</p>
<el-alert v-if="notice" :title="notice" type="success" :closable="false"/><el-alert v-if="task.error.value||actionError" :title="actionError||task.error.value" type="error" :closable="false"/><p v-if="actionRequestId||task.requestId.value" class="trace">请求编号：{{actionRequestId||task.requestId.value}}</p>
<p v-if="optionsTask.error.value" class="field-error">{{optionsTask.error.value}}；当前分类筛选ID仍为{{filters.categoryId}}，未静默忽略条件。</p><p v-if="uncertain" class="field-error">写入结果未确认，请先点击“重新加载”检查实际状态，再决定下一步。</p>
<div class="list-actions"><div class="list-selection"><template v-if="managing"><el-checkbox :model-value="allSelected" :indeterminate="selection.length>0&&!allSelected" :disabled="busy||!items.length" aria-label="本页全选" @change="selectAll">本页全选</el-checkbox><span>本页已选{{selection.length}}项（最多100）</span><el-button :disabled="busy||uncertain||!eligible('archive').length" @click="batch('archive')">批量归档</el-button><el-button :disabled="busy||uncertain||!eligible('restore').length" @click="batch('restore')">批量恢复</el-button></template></div><div class="list-view-actions"><ManualOrder v-if="managing" kind="materials" :selected="selection.map(row=>row.id)" :disabled="busy" @changed="load"/><ExcelImport type="materials" :disabled="busy" @imported="load"/><el-button type="primary" :disabled="busy" @click="router.push({name:'material-new'})">新增材料</el-button></div></div><p v-if="selection.length" class="selection-note">选择仅限本页，翻页、筛选或重新加载后清空；仅处理适用于本次状态操作的记录。</p>
<el-card v-if="batchResult" class="batch-result"><h2>批量处理结果</h2><p>总项数：{{batchResult.summary.total}}；成功：{{batchResult.summary.succeeded}}；失败：{{batchResult.summary.failed}}</p><ul v-if="batchResult.summary.failed"><li v-for="result in batchResult.items.filter(item=>!item.success)" :key="result.id">材料{{result.id}}：{{result.error.code}} — {{result.error.message}}</li></ul><p v-else>本批全部成功。</p></el-card>
<div class="table-wrap" :aria-busy="task.loading.value"><p v-if="task.loading.value" role="status">正在加载材料…</p><el-table ref="table" :data="items" row-key="id" @selection-change="rows=>selection=rows" :empty-text="task.error.value?'读取失败，请重新加载':'暂无符合条件的材料'">
 <el-table-column v-if="managing" type="selection" width="48"/>
 <el-table-column label="封面" width="76"><template #default="{row}"><img loading="lazy" decoding="async" v-if="materialImage(row.cover,row.id)&&!failedImages[row.id]" class="table-cover" :src="materialImage(row.cover,row.id)" alt="材料封面" @error="failedImages[row.id]=true"/><span v-else class="muted small">无封面</span></template></el-table-column>
 <el-table-column label="材料名称" min-width="200"><template #default="{row}"><strong>{{row.title}}</strong><p class="muted small">ID {{row.id}} · 版本 {{row.version}}</p></template></el-table-column><el-table-column label="分类" min-width="120"><template #default="{row}">{{row.category?.name||'—'}}</template></el-table-column><el-table-column label="筛选属性" min-width="220"><template #default="{row}">{{[row.filter1Value,row.filter2Value,row.filter3Value].filter(Boolean).join(' / ')||'—'}}</template></el-table-column><el-table-column label="品牌" min-width="100"><template #default="{row}">{{row.brand?.name||'—'}}</template></el-table-column><el-table-column label="状态" width="90"><template #default="{row}"><span class="status-pill" :class="row.state">{{stateNames[row.state]}}</span></template></el-table-column><el-table-column label="更新时间 · 北京" min-width="170"><template #default="{row}">{{beijingTime(row.updatedAt)}}</template></el-table-column>
 <el-table-column label="操作" min-width="290"><template #default="{row}"><div class="row-actions"><el-button size="small" @click="open(row,true)">查看</el-button><el-button size="small" @click="open(row)">编辑</el-button><template v-if="managing"><el-button size="small" :disabled="busy||uncertain" @click="stateAction(row,row.state==='normal'?'archive':'restore')">{{row.state==='normal'?'归档':'恢复'}}</el-button><el-button size="small" type="danger" plain :disabled="busy||uncertain" @click="stateAction(row,'delete')">删除</el-button></template></div></template></el-table-column>
</el-table></div><ListPagination v-model:page="page" v-model:page-size="pageSize" :total="total" :disabled="busy||task.loading.value" @change="pagination"/>
</AdminLayout></template>
