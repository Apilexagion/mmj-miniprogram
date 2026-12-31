<script setup>
import {useDialogGuard} from '../../utils/dialog-guard.js';
import ManualOrder from '../../components/ManualOrder.vue';
import {computed,reactive,ref,watch} from 'vue';
import {useRoute} from 'vue-router';
import {ElMessageBox} from 'element-plus';
import AdminLayout from '../../layouts/AdminLayout.vue';
import DictionarySelect from '../../components/DictionarySelect.vue';
import CategoryOptions from '../../components/CategoryOptions.vue';
const candidateCategory=ref(null),candidateEditor=ref();
import {listDictionary,createDictionary,updateDictionary,deleteDictionary} from '../../api/dictionaries.js';
import {session,identityRevision} from '../../state/session.js';
import {canManage,dictionaryChanges,tagKinds} from '../../utils/material-values.js';
import {request} from '../../api/request.js';
import {usePageRequest} from '../../utils/page-request.js';
const route=useRoute(),kind=computed(()=>route.meta.dictionary),names={categories:'材料分类',brands:'品牌',tags:'标签'},tagTabs=Object.entries(tagKinds).map(([value,label])=>({value,label})),task=usePageRequest(),items=ref([]),selection=ref([]),total=ref(0),page=ref(1),pageSize=ref(20),selectedParent=ref(null),q=ref(''),enabled=ref(''),tagKind=ref(route.meta.dictionary==='tags'?'label':''),dialog=ref(false),original=ref(null),busy=ref(false),error=ref(''),requestId=ref(''),notice=ref(''),orderBusy=ref(''),form=reactive({name:'',enabled:true,sortOrder:0,parentId:null,filter1Label:'',filter2Label:'',filter3Label:'',kind:'label'});
const managing=computed(()=>canManage(session.user)),title=computed(()=>names[kind.value]||'字典');
// 排序范围：分类按父级；标签按当前分类 Tab 独立排序；品牌为全局。
const orderScope=computed(()=>kind.value==='categories'?{parentId:selectedParent.value?.id||'null'}:kind.value==='tags'?{kind:tagKind.value}:{});
const historicalParent=computed(()=>original.value?.parentId?[{id:original.value.parentId,name:selectedParent.value?.name||'原一级分类 '+original.value.parentId,enabled:true}]:[]);
const initialForm=ref(''),guard=useDialogGuard({open:dialog,busy,form,initial:initialForm});
function onTagTab(value){if(value===tagKind.value)return;tagKind.value=value;selection.value=[];page.value=1;error.value='';notice.value='';load();}
async function fetchTagOrder(){
 let pageNo=1,etag='',total=0,list=[];
 for(;;){
  const res=await request('/admin/order/tags',{query:{...orderScope.value,page:pageNo,pageSize:100}});
  etag=res.etag||etag;
  const data=res.data||{},chunk=data.items||[];
  total=Number(data.total)||0;
  for(const item of chunk)list.push({id:String(item.id),position:Number(item.position)});
  if(!chunk.length||pageNo*100>=total)break;
  pageNo+=1;
 }
 return {list,total,etag};
}
async function moveTagTo(sourceId,targetId,before){
 if(busy.value||orderBusy.value||!managing.value)return;
 const rev=identityRevision();orderBusy.value=String(sourceId);error.value='';notice.value='';
 try{
  if(kind.value!=='tags'||!tagKind.value){error.value='请先选择标签分类';return;}
  // 读取当前分类完整排序，按目标标签的前/后位置换算成服务端 position（支持搜索/状态筛选后隐藏中间项的情况）。
  const order=await fetchTagOrder();
  if(rev!==identityRevision())return;
  const ids=order.list.map(item=>item.id),from=ids.indexOf(String(sourceId)),to=ids.indexOf(String(targetId));
  if(from<0||to<0){error.value='未找到该标签的排序位置，请重新加载';return;}
  const position=before?(from<to?to:to+1):(from<to?to+1:to+2);
  if(position<1||position>order.total||position===from+1){return;}
  await request('/admin/order/tags',{method:'PUT',query:{...orderScope.value,page:1,pageSize:100},data:{id:String(sourceId),position},ifMatch:order.etag});
  if(rev!==identityRevision())return;
  notice.value='排序已更新';load();
 }catch(e){if(rev===identityRevision())error.value=e.message;}
 finally{if(rev===identityRevision())orderBusy.value='';}
}
// 拖动排序：仅“⋮⋮ 拖动”手柄可发起，拖到目标行上半区插入其前、下半区插入其后。
let draggingId='',dragWrapper=null,dragOverIndex=-1,dragBefore=true;
function clearDragMarks(){
 if(dragWrapper)dragWrapper.querySelectorAll('.is-dragging,.drag-over-before,.drag-over-after').forEach(el=>el.classList.remove('is-dragging','drag-over-before','drag-over-after'));
 draggingId='';dragWrapper=null;dragOverIndex=-1;dragBefore=true;
}
function onDragStart(event,row){
 if(busy.value||orderBusy.value||!managing.value||kind.value!=='tags'||!tagKind.value){event.preventDefault();return;}
 const rowEl=event.currentTarget?.closest?.('tr');
 if(!rowEl||!event.dataTransfer){event.preventDefault();return;}
 draggingId=String(row.id);dragOverIndex=-1;dragBefore=true;
 dragWrapper=rowEl.closest('.table-wrap');
 event.dataTransfer.effectAllowed='move';
 event.dataTransfer.setData('text/plain',draggingId);
 try{event.dataTransfer.setDragImage(rowEl,24,24);}catch{}
 rowEl.classList.add('is-dragging');
}
function onDragOver(event){
 if(!draggingId||!dragWrapper)return;
 const target=event.target;
 const rowEl=target&&typeof target.closest==='function'?target.closest('tr'):null;
 const tbody=dragWrapper.querySelector('.el-table__body tbody');
 if(!rowEl||!tbody||!tbody.contains(rowEl))return;
 event.preventDefault();
 if(event.dataTransfer)event.dataTransfer.dropEffect='move';
 const rows=Array.from(tbody.querySelectorAll('tr')),index=rows.indexOf(rowEl);
 if(index<0)return;
 const rect=rowEl.getBoundingClientRect(),before=event.clientY<rect.top+rect.height/2;
 if(index===dragOverIndex&&before===dragBefore)return;
 dragOverIndex=index;dragBefore=before;
 rows.forEach(item=>item.classList.remove('drag-over-before','drag-over-after'));
 if(rows[index]!==dragWrapper.querySelector('tr.is-dragging'))rowEl.classList.add(before?'drag-over-before':'drag-over-after');
}
function onDrop(event){
 if(!draggingId)return;
 event.preventDefault();
 const sourceId=draggingId,wrapper=dragWrapper;
 let overIndex=dragOverIndex,before=dragBefore;
 const target=event.target,rowEl=target&&typeof target.closest==='function'?target.closest('tr'):null;
 const tbody=wrapper?wrapper.querySelector('.el-table__body tbody'):null;
 if(rowEl&&tbody&&tbody.contains(rowEl)){
  const rows=Array.from(tbody.querySelectorAll('tr')),index=rows.indexOf(rowEl);
  if(index>=0){overIndex=index;const rect=rowEl.getBoundingClientRect();before=event.clientY<rect.top+rect.height/2;}
 }else if(overIndex<0){clearDragMarks();return;}
 clearDragMarks();
 const sourceRow=items.value.find(row=>String(row.id)===sourceId),targetRow=items.value[overIndex];
 if(!sourceRow||!targetRow||String(targetRow.id)===sourceId)return;
 const sourceIndex=items.value.findIndex(row=>String(row.id)===sourceId);
 let insertIndex=before?overIndex:overIndex+1;
 if(sourceIndex<insertIndex)insertIndex-=1;
 if(insertIndex===sourceIndex)return;
 moveTagTo(sourceId,String(targetRow.id),before);
}
function onDragEnd(){clearDragMarks();}
function load(){items.value=[];selection.value=[];const query={page:page.value,pageSize:pageSize.value,...(q.value.trim()?{q:q.value.trim()}:{}),...(enabled.value!==''?{enabled:enabled.value}:{}),...(kind.value==='categories'?{parentId:selectedParent.value?.id||'null'}:{}),...(kind.value==='tags'&&tagKind.value?{kind:tagKind.value}:{})};
 if([...q.value].length>100){task.error.value='搜索关键词最多100字符';return;}
 task.run(signal=>listDictionary(kind.value,query,signal),res=>{const last=Math.max(1,Math.ceil(res.data.total/pageSize.value));if(page.value>last){page.value=last;load();return;}items.value=res.data.items;total.value=res.data.total;});
}
function search(){page.value=1;load();}
async function children(row){if(!await guard.allow()||candidateEditor.value&&!await candidateEditor.value.allowClose())return;dialog.value=false;candidateCategory.value=null;selectedParent.value=row;page.value=1;load();}
async function openCandidates(row){if(candidateEditor.value&&!await candidateEditor.value.allowClose())return;candidateCategory.value=row;}
async function roots(){if(!await guard.allow()||candidateEditor.value&&!await candidateEditor.value.allowClose())return;dialog.value=false;candidateCategory.value=null;selectedParent.value=null;page.value=1;load();}
async function open(row=null){if(!managing.value||!await guard.allow())return;original.value=row;error.value='';requestId.value='';Object.assign(form,{name:row?.name||'',enabled:row?.enabled??true,sortOrder:row?.sortOrder??0,parentId:row?row.parentId??null:selectedParent.value?.id||null,filter1Label:row?.filter1Label||'',filter2Label:row?.filter2Label||'',filter3Label:row?.filter3Label||'',kind:row?.kind||tagKind.value||'label'});initialForm.value=JSON.stringify(form);dialog.value=true;}
async function save(){
 if(busy.value||!managing.value)return;let data;
 try{data=dictionaryChanges(form,kind.value,original.value);if(original.value&&form.parentId===original.value.id)throw new Error('分类不能以自己作为上级');if(!Object.keys(data).length){notice.value='没有实际修改，未发送写请求';dialog.value=false;return;}}
 catch(e){error.value=e.message;return;}
 const rev=identityRevision();busy.value=true;error.value='';
 try{if(original.value)await updateDictionary(kind.value,original.value.id,data,original.value.etag);else await createDictionary(kind.value,data);if(task.isCurrent(rev)){notice.value='字典已保存';dialog.value=false;if(kind.value==='tags'&&form.kind&&form.kind!==tagKind.value){tagKind.value=form.kind;selection.value=[];page.value=1;}load();}}
 catch(e){if(task.isCurrent(rev)){error.value=e.message;requestId.value=e.requestId||'';}}
 finally{if(task.isCurrent(rev))busy.value=false;}
}
async function remove(row){if(busy.value||!managing.value)return;try{await ElMessageBox.confirm(`删除未引用的${title.value}“${row.name}”？存在历史内容或子分类引用时，服务端会拒绝；可选择改为停用。`,'确认删除字典',{confirmButtonText:'确认删除未引用字典',cancelButtonText:'取消',type:'warning'});}catch{return;}
 const rev=identityRevision();busy.value=true;error.value='';try{await deleteDictionary(kind.value,row.id,row.etag);if(task.isCurrent(rev)){notice.value='未引用字典已删除';load();}}catch(e){if(task.isCurrent(rev)){error.value=e.message;requestId.value=e.requestId||'';}}finally{if(task.isCurrent(rev))busy.value=false;}}
watch(kind,next=>{candidateCategory.value=null;selectedParent.value=null;q.value='';enabled.value='';tagKind.value=next==='tags'?'label':'';page.value=1;dialog.value=false;error.value='';notice.value='';load();});load();
</script>
<template><AdminLayout><div class="page-title"><h1>{{title}}管理</h1><ManualOrder v-if="managing" :key="kind+':'+tagKind" :kind="kind" :scope="orderScope" :selected="selection.map(row=>row.id)" :disabled="busy" @changed="load"/><el-button v-if="managing" type="primary" :disabled="busy||kind==='categories'&&selectedParent?.enabled===false" @click="open()">新增{{kind==='categories'?(selectedParent?'二级分类':'一级分类'):title}}</el-button></div>
<div v-if="kind==='tags'" class="tag-tabs"><el-radio-group :model-value="tagKind" aria-label="标签分类" @change="onTagTab"><el-radio-button v-for="tab in tagTabs" :key="tab.value" :value="tab.value">{{tab.label}}</el-radio-button></el-radio-group><p class="muted small">切换到分类后可分别排序：按住每行“⋮⋮ 拖动”手柄上下拖动即可调整顺序，或勾选多条后“移到最前”；顺序同步到灵感页筛选与后台展示。</p></div>
<el-alert v-if="!managing" title="员工仅可查询字典，新增、修改、启停和删除由管理员执行。" type="info" :closable="false"/>
<div v-if="kind==='categories'" class="category-heading"><strong>{{selectedParent?'二级分类 · '+selectedParent.name:'一级分类'}}</strong><el-button v-if="selectedParent" @click="roots">返回一级分类</el-button><p class="muted small">这是分页维护列表；一级分类可选择“查看二级分类”，二级规格可维护自己的属性候选。不会把第一页当作完整分类树。</p></div>
<el-form class="filter-bar" label-position="top" @submit.prevent="search"><el-form-item label="名称搜索"><el-input v-model="q" aria-label="字典名称搜索" clearable/></el-form-item><el-form-item label="启用状态"><el-select v-model="enabled" aria-label="字典启用状态"><el-option label="全部" value=""/><el-option label="启用" value="true"/><el-option label="停用" value="false"/></el-select></el-form-item><div class="filter-actions"><el-button type="primary" native-type="submit" :loading="task.loading.value">查询字典</el-button><el-button @click="load">重新加载</el-button></div></el-form>
<el-alert v-if="notice" :title="notice" type="success" :closable="false"/><el-alert v-if="error&&!dialog||task.error.value" :title="error||task.error.value" type="error" :closable="false"/><p v-if="requestId&&!dialog||task.requestId.value" class="trace">请求编号：{{requestId||task.requestId.value}}</p>
<p v-if="task.loading.value" role="status">正在加载字典…</p><div class="table-wrap" @dragover="onDragOver" @drop="onDrop"><el-table :data="items" row-key="id" @selection-change="rows=>selection=rows" :empty-text="task.error.value?'读取失败，请重新加载':'暂无符合条件的字典项'"><el-table-column v-if="managing" type="selection" width="48"/><el-table-column prop="name" label="名称" min-width="180"/><el-table-column label="状态" width="90"><template #default="{row}">{{row.enabled?'启用':'停用'}}</template></el-table-column><el-table-column v-if="kind==='tags'" label="类型" width="130"><template #default="{row}">{{tagKinds[row.kind]}}</template></el-table-column><el-table-column v-if="kind==='categories'" label="行业标签" min-width="240"><template #default="{row}">{{row.filter1Label||'—'}} / {{row.filter2Label||'—'}} / {{row.filter3Label||'—'}}</template></el-table-column><el-table-column v-if="kind==='tags'&&managing" label="排序" width="110"><template #default="{row}"><span class="drag-handle" draggable="true" role="button" tabindex="0" title="按住拖动调整顺序" aria-label="按住拖动调整顺序" @dragstart="onDragStart($event,row)" @dragend="onDragEnd">⋮⋮ 拖动</span></template></el-table-column><el-table-column label="操作" min-width="260"><template #default="{row}"><div class="row-actions"><el-button v-if="kind==='categories'&&!selectedParent" size="small" @click="children(row)">查看二级分类</el-button><el-button v-if="kind==='categories'&&selectedParent" size="small" @click="openCandidates(row)">维护属性候选</el-button><template v-if="managing"><el-button size="small" :disabled="busy" @click="open(row)">编辑与启停</el-button><el-button size="small" type="danger" plain :disabled="busy" @click="remove(row)">删除未引用项</el-button></template><span v-if="!managing&&!(kind==='categories'&&!selectedParent)" class="muted">只读</span></div></template></el-table-column></el-table></div>
<el-pagination v-model:current-page="page" v-model:page-size="pageSize" :page-sizes="[20,50,100]" :total="total" layout="total, sizes, prev, pager, next" @current-change="load" @size-change="page=1;load()"/>
<CategoryOptions v-if="kind==='categories'&&candidateCategory" :category="candidateCategory" ref="candidateEditor" @close="candidateCategory=null" @changed="load"/>
<el-dialog v-model="dialog" :title="(original?'编辑':'新增')+title" width="min(680px,94vw)" :close-on-click-modal="false" :close-on-press-escape="!busy" :show-close="!busy" :before-close="guard.close">
 <el-alert v-if="error" :title="error" type="error" :closable="false"/><p v-if="requestId" class="trace">请求编号：{{requestId}}</p><el-form label-position="top" @submit.prevent="save" :disabled="busy">
 <el-form-item label="名称（必填，最多80字符）"><el-input v-model="form.name" aria-label="字典名称"/></el-form-item>
 <el-form-item v-if="kind==='tags'" label="标签类型"><el-select v-model="form.kind" aria-label="标签类型"><el-option v-for="(name,key) in tagKinds" :key="key" :label="name" :value="key"/></el-select><p class="muted small">受引用的标签不能直接改型。材料仅使用普通label标签。</p></el-form-item>
 <template v-if="kind==='categories'"><el-form-item label="上级分类（不选为一级，仅可选一级分类）"><DictionarySelect kind="categories" v-model="form.parentId" :filters="{parentId:'null',enabled:true}" :historical="historicalParent" :exclude="original?[original.id]:[]" :disabled="busy" label="分类上级"/></el-form-item><el-form-item label="行业属性标签1（最多40字符）"><el-input v-model="form.filter1Label" aria-label="分类行业标签1"/></el-form-item><el-form-item label="行业属性标签2（最多40字符）"><el-input v-model="form.filter2Label" aria-label="分类行业标签2"/></el-form-item><el-form-item label="行业属性标签3（最多40字符）"><el-input v-model="form.filter3Label" aria-label="分类行业标签3"/></el-form-item><p class="muted small">服务端保护两级层级及历史引用；被材料引用的分类不能重解释父级或行业标签。</p></template>
 <el-form-item label="是否启用"><el-switch v-model="form.enabled" active-text="启用" inactive-text="停用" aria-label="字典是否启用"/></el-form-item>
 <div class="form-actions"><el-button type="primary" native-type="submit" :loading="busy">保存字典</el-button><el-button :disabled="busy" @click="guard.close()">取消</el-button></div></el-form>
</el-dialog></AdminLayout></template>

<style scoped>
.tag-tabs{margin:0 0 14px;padding:14px 16px 12px;border:1px solid #eceae6;border-radius:12px;background:#fff}
.tag-tabs .muted{margin:10px 0 0;line-height:1.6}
.drag-handle{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid #e5ded6;border-radius:8px;background:#fbf9f6;color:#6b625a;font-size:12px;line-height:1.4;cursor:grab;user-select:none;white-space:nowrap}
.drag-handle:active{cursor:grabbing}
.table-wrap :deep(.el-table__body tbody tr.is-dragging){opacity:.45;background:#fff8f6}
.table-wrap :deep(.el-table__body tbody tr.drag-over-before td){box-shadow:inset 0 3px 0 #c4181f}
.table-wrap :deep(.el-table__body tbody tr.drag-over-after td){box-shadow:inset 0 -3px 0 #c4181f}
</style>
