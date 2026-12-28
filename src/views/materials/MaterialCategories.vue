<script setup>
import {computed,onMounted,reactive,ref,watch} from 'vue';
import {ElMessageBox} from 'element-plus';
import AdminLayout from '../../layouts/AdminLayout.vue';
import ManualOrder from '../../components/ManualOrder.vue';
import CategoryOptions from '../../components/CategoryOptions.vue';
import {useDialogGuard} from '../../utils/dialog-guard.js';
import {usePageRequest} from '../../utils/page-request.js';
import {canManage,dictionaryChanges} from '../../utils/material-values.js';
import {session,identityRevision} from '../../state/session.js';
import {listDictionary,createDictionary,updateDictionary,deleteDictionary} from '../../api/dictionaries.js';

const tab=ref('primary'),selectedPrimary=ref(null),primaryOptions=ref([]);
const items=ref([]),selection=ref([]),total=ref(0),page=ref(1),pageSize=ref(20),q=ref(''),enabled=ref('');
const dialog=ref(false),original=ref(null),busy=ref(false),error=ref(''),requestId=ref(''),notice=ref('');
const form=reactive({name:'',enabled:true,sortOrder:0,parentId:null,filter1Label:'',filter2Label:'',filter3Label:'',kind:'label'});
const initialForm=ref(''),guard=useDialogGuard({open:dialog,busy,form,initial:initialForm});
const candidateCategory=ref(null),candidateEditor=ref();
const task=usePageRequest(),managing=computed(()=>canManage(session.user));
const kind=computed(()=>tab.value==='brands'?'brands':'categories');
const title=computed(()=>({primary:'一级分类',secondary:'二级分类',brands:'品牌'})[tab.value]);

async function loadPrimary(){
 try{const res=await listDictionary('categories',{parentId:'null',enabled:'true',pageSize:100});primaryOptions.value=res.data.items;if(!selectedPrimary.value&&primaryOptions.value.length)selectedPrimary.value=primaryOptions.value[0];}
 catch(e){error.value=e.message;}
}
function load(){
 items.value=[];selection.value=[];notice.value='';
 if(tab.value==='secondary'&&!selectedPrimary.value){total.value=0;return;}
 const query={page:page.value,pageSize:pageSize.value,...(q.value.trim()?{q:q.value.trim()}:{}),...(enabled.value!==''?{enabled:enabled.value}:{}),...(kind.value==='categories'?{parentId:tab.value==='secondary'?selectedPrimary.value.id:'null'}:{})};
 if([...q.value].length>100){task.error.value='搜索关键词最多100字符';return;}
 task.run(signal=>listDictionary(kind.value,query,signal),res=>{const last=Math.max(1,Math.ceil(res.data.total/pageSize.value));if(page.value>last){page.value=last;load();return;}items.value=res.data.items;total.value=res.data.total;});
}
function search(){page.value=1;load();}
async function changeTab(name){
 if(!await guard.allow())return false;
 if(candidateEditor.value&&!await candidateEditor.value.allowClose())return false;
 dialog.value=false;candidateCategory.value=null;q.value='';enabled.value='';page.value=1;error.value='';notice.value='';
 if(name==='secondary'&&!selectedPrimary.value)await loadPrimary();
 load();return true;
}
function maintainSecondary(row){selectedPrimary.value=row;tab.value='secondary';page.value=1;load();}
async function open(row=null){
 if(!managing.value||!await guard.allow())return;
 original.value=row;error.value='';requestId.value='';
 Object.assign(form,{name:row?.name||'',enabled:row?.enabled??true,sortOrder:row?.sortOrder??0,parentId:row?row.parentId??null:tab.value==='secondary'?selectedPrimary.value?.id||null:null,filter1Label:row?.filter1Label||'',filter2Label:row?.filter2Label||'',filter3Label:row?.filter3Label||'',kind:'label'});
 initialForm.value=JSON.stringify(form);dialog.value=true;
}
async function save(){
 if(busy.value||!managing.value)return;
 let data;
 try{
  data=dictionaryChanges(form,kind.value,original.value);
  if(kind.value==='categories'&&original.value&&form.parentId===original.value.id)throw new Error('分类不能以自己作为上级');
  if(kind.value==='categories'&&!form.parentId&&tab.value==='secondary')throw new Error('二级分类必须选择一级分类');
  if(!Object.keys(data).length){notice.value='没有实际修改，未发送写请求';dialog.value=false;return;}
 }catch(e){error.value=e.message;return;}
 const rev=identityRevision();busy.value=true;error.value='';
 try{
  if(original.value)await updateDictionary(kind.value,original.value.id,data,original.value.etag);
  else await createDictionary(kind.value,data);
  if(task.isCurrent(rev)){notice.value='材料分类已保存';dialog.value=false;load();if(kind.value==='categories')loadPrimary();}
 }catch(e){if(task.isCurrent(rev)){error.value=e.message;requestId.value=e.requestId||'';}}
 finally{if(task.isCurrent(rev))busy.value=false;}
}
async function remove(row){
 if(busy.value||!managing.value)return;
 try{await ElMessageBox.confirm(`删除未引用的${title.value}“${row.name}”？存在材料引用或子分类时服务端会拒绝，可改为停用。`,'确认删除',{confirmButtonText:'确认删除未引用项',cancelButtonText:'取消',type:'warning'});}catch{return;}
 const rev=identityRevision();busy.value=true;error.value='';
 try{await deleteDictionary(kind.value,row.id,row.etag);if(task.isCurrent(rev)){notice.value='未引用项已删除';load();if(kind.value==='categories')loadPrimary();}}
 catch(e){if(task.isCurrent(rev)){error.value=e.message;requestId.value=e.requestId||'';}}
 finally{if(task.isCurrent(rev))busy.value=false;}
}
async function openCandidates(row){if(candidateEditor.value&&!await candidateEditor.value.allowClose())return;candidateCategory.value=row;}
watch(selectedPrimary,()=>{if(tab.value==='secondary'){page.value=1;load();}});
onMounted(async()=>{await loadPrimary();load();});
</script>

<template><AdminLayout>
 <div class="page-title"><h1>材料分类管理</h1><ManualOrder v-if="managing" :kind="kind" :scope="kind==='categories'?{parentId:tab==='secondary'?selectedPrimary?.id:'null'}:{}" :selected="selection.map(row=>row.id)" :disabled="busy" @changed="load"/><el-button v-if="managing" type="primary" :disabled="busy||tab==='secondary'&&!selectedPrimary" @click="open()">新增{{title}}</el-button></div>
 <el-alert v-if="!managing" title="员工仅可查询材料分类，新增、修改、启停和删除由管理员执行。" type="info" :closable="false"/>
 <el-tabs v-model="tab" @tab-change="changeTab">
  <el-tab-pane label="一级分类" name="primary"/>
  <el-tab-pane label="二级分类" name="secondary"/>
  <el-tab-pane label="品牌" name="brands"/>
 </el-tabs>
 <div class="category-heading"><strong>{{title}}列表</strong><span v-if="tab==='secondary'&&selectedPrimary" class="muted">当前一级分类：{{selectedPrimary.name}}</span><p class="muted small">一级分类定义材料大类；二级分类定义大类下的品类和工艺；规格与品牌作为筛选分面同步给小程序。</p></div>
 <el-form class="filter-bar" label-position="top" @submit.prevent="search">
  <el-form-item v-if="tab==='secondary'" label="一级分类"><el-select v-model="selectedPrimary" value-key="id" label="选择一级分类"><el-option v-for="row in primaryOptions" :key="row.id" :label="row.name" :value="row"/></el-select></el-form-item>
  <el-form-item label="名称搜索"><el-input v-model="q" aria-label="名称搜索" clearable/></el-form-item>
  <el-form-item label="启用状态"><el-select v-model="enabled" aria-label="启用状态"><el-option label="全部" value=""/><el-option label="启用" value="true"/><el-option label="停用" value="false"/></el-select></el-form-item>
  <div class="filter-actions"><el-button type="primary" native-type="submit" :loading="task.loading.value">查询</el-button><el-button @click="load">重新加载</el-button></div>
 </el-form>
 <el-alert v-if="notice" :title="notice" type="success" :closable="false"/><el-alert v-if="error&&!dialog||task.error.value" :title="error||task.error.value" type="error" :closable="false"/><p v-if="requestId&&!dialog||task.requestId.value" class="trace">请求编号：{{requestId||task.requestId.value}}</p>
 <p v-if="task.loading.value" role="status">正在加载材料分类…</p>
 <div class="table-wrap"><el-table :data="items" row-key="id" @selection-change="rows=>selection=rows" :empty-text="task.error.value?'读取失败，请重新加载':tab==='secondary'&&!selectedPrimary?'请先选择一级分类':'暂无符合条件的分类'">
  <el-table-column v-if="managing" type="selection" width="48"/>
  <el-table-column prop="name" label="名称" min-width="180"/>
  <el-table-column label="状态" width="90"><template #default="{row}">{{row.enabled?'启用':'停用'}}</template></el-table-column>
  <el-table-column prop="sortOrder" label="排序" width="90"/>
  <el-table-column v-if="kind==='categories'&&tab==='secondary'" label="筛选维度" min-width="240"><template #default="{row}">{{row.filter1Label||'—'}} / {{row.filter2Label||'—'}} / {{row.filter3Label||'—'}}</template></el-table-column>
  <el-table-column label="操作" min-width="260"><template #default="{row}"><div class="row-actions">
   <el-button v-if="tab==='primary'" size="small" @click="maintainSecondary(row)">维护二级分类</el-button>
   <el-button v-if="tab==='secondary'" size="small" @click="openCandidates(row)">属性候选</el-button>
   <template v-if="managing"><el-button size="small" @click="open(row)">编辑与启停</el-button><el-button size="small" type="danger" plain @click="remove(row)">删除未引用项</el-button></template>
   <span v-else class="muted">只读</span>
  </div></template></el-table-column>
 </el-table></div>
 <el-pagination v-model:current-page="page" v-model:page-size="pageSize" :page-sizes="[20,50,100]" :total="total" layout="total, sizes, prev, pager, next" @current-change="load" @size-change="page=1;load()"/>
 <CategoryOptions v-if="tab==='secondary'&&candidateCategory" :category="candidateCategory" ref="candidateEditor" @close="candidateCategory=null" @changed="load"/>
 <el-dialog v-model="dialog" :title="(original?'编辑':'新增')+title" width="min(680px,94vw)" :close-on-click-modal="false" :close-on-press-escape="!busy" :show-close="!busy" :before-close="guard.close">
  <el-alert v-if="error" :title="error" type="error" :closable="false"/><p v-if="requestId" class="trace">请求编号：{{requestId}}</p>
  <el-form label-position="top" @submit.prevent="save" :disabled="busy">
   <el-form-item label="名称（必填，最多80字符）"><el-input v-model="form.name" aria-label="名称"/></el-form-item>
   <el-form-item v-if="kind==='categories'" label="上级分类（不选为一级）"><el-select v-model="form.parentId" clearable :disabled="tab==='primary'"><el-option label="无（一级分类）" :value="null"/><el-option v-for="row in primaryOptions" :key="row.id" :label="row.name" :value="row.id"/></el-select></el-form-item>
   <template v-if="kind==='categories'"><el-form-item label="筛选维度1（如规格/尺寸）"><el-input v-model="form.filter1Label" aria-label="筛选维度1"/></el-form-item><el-form-item label="筛选维度2（如材质/类型）"><el-input v-model="form.filter2Label" aria-label="筛选维度2"/></el-form-item><el-form-item label="筛选维度3（如系列）"><el-input v-model="form.filter3Label" aria-label="筛选维度3"/></el-form-item></template>
   <el-form-item label="是否启用"><el-switch v-model="form.enabled" active-text="启用" inactive-text="停用" aria-label="是否启用"/></el-form-item>
   <div class="form-actions"><el-button type="primary" native-type="submit" :loading="busy">保存</el-button><el-button :disabled="busy" @click="guard.close()">取消</el-button></div>
  </el-form>
 </el-dialog>
</AdminLayout></template>

<style scoped>
.page-title{display:flex;align-items:center;gap:12px}
.category-heading{margin:8px 0 12px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.category-heading p{width:100%;margin:0}
.filter-bar{display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap}
.filter-actions{display:flex;gap:8px}
.row-actions{display:flex;gap:6px;flex-wrap:wrap}
.form-actions{display:flex;gap:8px;justify-content:flex-end}
.muted{color:var(--el-text-color-secondary)}
.small{font-size:12px}
.trace{font-size:12px;color:var(--el-text-color-secondary)}
</style>
