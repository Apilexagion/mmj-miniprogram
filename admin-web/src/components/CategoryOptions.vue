<script setup>
import {useDialogGuard} from '../utils/dialog-guard.js';
import ManualOrder from './ManualOrder.vue';
import {ref,reactive,watch,computed} from 'vue';
import {listDictionary,createDictionary,updateMaterialOption} from '../api/dictionaries.js';
import {usePageRequest} from '../utils/page-request.js';
import {session,identityRevision} from '../state/session.js';
import {canManage} from '../utils/material-values.js';
const props=defineProps({category:{type:Object,required:true}}),emit=defineEmits(['changed','close']);
const task=usePageRequest(),rows=ref([]),selection=ref([]),total=ref(0),page=ref(1),pageSize=ref(20),q=ref(''),enabled=ref(''),slot=ref('filter2'),dialog=ref(false),original=ref(null),busy=ref(false),error=ref(''),notice=ref('');
const form=reactive({name:'',enabled:true,sortOrder:0}),managing=computed(()=>canManage(session.user));
const initialForm=ref(''),guard=useDialogGuard({open:dialog,busy,form,initial:initialForm});defineExpose({allowClose:guard.allow});
function load(){rows.value=[];selection.value=[];task.run(signal=>listDictionary('material-options',{categoryId:props.category.id,slot:slot.value,page:page.value,pageSize:pageSize.value,...(q.value.trim()?{q:q.value.trim()}:{}),...(enabled.value!==''?{enabled:enabled.value}:{})},signal),r=>{rows.value=r.data.items;total.value=r.data.total;});}
async function closePanel(){if(await guard.allow())emit('close');}
function search(){page.value=1;load();}
async function open(row=null){if(!await guard.allow())return;original.value=row;Object.assign(form,{name:row?.name||'',enabled:row?.enabled??true,sortOrder:row?.sortOrder??0});error.value='';initialForm.value=JSON.stringify(form);dialog.value=true;}
async function save(){if(busy.value||!managing.value)return;const name=form.name.trim();if(!name||[...name].length>100){error.value='候选名称必填且最多100字符';return;}const rev=identityRevision();busy.value=true;error.value='';
 try{const body={name,enabled:form.enabled,sortOrder:form.sortOrder};if(original.value)await updateMaterialOption(original.value,body);else await createDictionary('material-options',{...body,categoryId:props.category.id,slot:slot.value});if(task.isCurrent(rev)){dialog.value=false;notice.value='候选已保存；材料历史值不会被批量覆盖';load();emit('changed');}}
 catch(e){if(task.isCurrent(rev))error.value=e.status===412?'候选已被其他人修改，请关闭并重新读取。':e.message;}
 finally{if(task.isCurrent(rev))busy.value=false;}
}
watch(()=>props.category.id,()=>{slot.value=props.category.filter2Label?'filter2':props.category.filter3Label?'filter3':'filter1';q.value='';enabled.value='';search();},{immediate:true});
</script>
<template><section class="editor-panel category-options">
<ManualOrder v-if="managing" kind="options" :scope="{categoryId:category.id,slot}" :selected="selection.map(row=>row.id)" :disabled="busy||dialog" @changed="load();emit('changed')"/><div class="section-heading"><div><h2>{{category.name}} · 属性候选</h2><p class="muted small">候选属于规格、材质或系列筛选槽位，不是新的分类层级或商品。支持停用保留历史，不提供物理删除。</p></div><el-button @click="closePanel">关闭候选维护</el-button></div>
<el-form class="filter-bar" label-position="top" @submit.prevent="search"><el-form-item label="属性槽位"><el-select v-model="slot" :disabled="dialog||busy" aria-label="候选属性槽位" @change="search"><el-option v-if="category.filter1Label" :label="category.filter1Label" value="filter1"/><el-option v-if="category.filter2Label" :label="category.filter2Label" value="filter2"/><el-option v-if="category.filter3Label" :label="category.filter3Label" value="filter3"/></el-select></el-form-item><el-form-item label="候选名称"><el-input v-model="q" aria-label="候选名称搜索" maxlength="100" clearable/></el-form-item><el-form-item label="状态"><el-select v-model="enabled"><el-option label="全部" value=""/><el-option label="启用" value="true"/><el-option label="停用" value="false"/></el-select></el-form-item><div class="filter-actions"><el-button native-type="submit" :loading="task.loading.value">查询候选</el-button><el-button v-if="managing" type="primary" :disabled="!category.enabled||busy||!category.filter1Label&&!category.filter2Label&&!category.filter3Label" @click="open()">新增属性候选</el-button></div></el-form>
<el-alert v-if="task.error.value||error&&!dialog" :title="task.error.value||error" type="error" :closable="false"/><el-alert v-if="notice" :title="notice" type="success" :closable="false"/>
<el-table :data="rows" row-key="id" @selection-change="rows=>selection=rows" empty-text="暂无候选，可由管理员维护"><el-table-column v-if="managing" type="selection" width="48"/><el-table-column prop="name" :label="((slot==='filter1'?category.filter1Label:slot==='filter2'?category.filter2Label:category.filter3Label)||'属性')+'候选'" min-width="200"/><el-table-column label="状态" width="90"><template #default="{row}">{{row.enabled?'启用':'停用'}}</template></el-table-column><el-table-column prop="references" label="材料历史引用" width="130"/><el-table-column label="操作" min-width="180"><template #default="{row}"><el-button v-if="managing" :disabled="busy" @click="open(row)">编辑与启停</el-button><span v-else>只读</span></template></el-table-column></el-table>
<el-pagination v-model:current-page="page" v-model:page-size="pageSize" :total="total" :page-sizes="[20,50,100]" layout="total, sizes, prev, pager, next" @current-change="load" @size-change="search"/>
<el-dialog v-model="dialog" :title="original?'编辑属性候选':'新增属性候选'" width="min(600px,94vw)" :close-on-click-modal="false" :close-on-press-escape="!busy" :show-close="!busy" :before-close="guard.close"><el-alert v-if="error" :title="error" type="error" :closable="false"/><el-form label-position="top" :disabled="busy" @submit.prevent="save"><el-form-item label="候选名称"><el-input v-model="form.name" aria-label="属性候选名称" maxlength="100"/></el-form-item><p v-if="original?.references" class="muted small">已有材料引用：不能改名；可停用，顺序由系统维护。</p><el-form-item label="是否启用"><el-switch v-model="form.enabled" active-text="启用" inactive-text="停用"/></el-form-item><el-button type="primary" native-type="submit" :loading="busy">保存属性候选</el-button><el-button :disabled="busy" @click="guard.close()">取消</el-button></el-form></el-dialog>
</section></template>
