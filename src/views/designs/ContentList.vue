<script setup>
import ManualOrder from '../../components/ManualOrder.vue';
import {computed,ref,watch,nextTick} from 'vue';
import {useRoute,useRouter,onBeforeRouteLeave} from 'vue-router';
import {ElMessageBox} from 'element-plus';
import AdminLayout from '../../layouts/AdminLayout.vue';
import ExcelImport from '../../components/ExcelImport.vue';
import {beijingTime} from '../../utils/display-time.js';
import DictionarySelect from '../../components/DictionarySelect.vue';
import ListPagination from '../../components/ListPagination.vue';
import MediaPreviewDialog from '../../components/MediaPreviewDialog.vue';
import {businessPreviewURL} from '../../utils/media-values.js';
import {displayDesignerName} from '../../utils/designer-name.js';
import {listDesigns,getDesign,designState,deleteDesign,batchDesignState,designType} from '../../api/designs.js';
import {designNames,contentEtag,designImage,planCustomerVisibility} from '../../utils/design-values.js';
import {validId,canManage,stateNames,tagKinds} from '../../utils/material-values.js';
import {session,identityRevision} from '../../state/session.js';
import {usePageRequest} from '../../utils/page-request.js';
const props=defineProps({embedded:{type:Boolean,default:false}});
const route=useRoute(),router=useRouter(),type=computed(()=>designType(route.meta.contentType)),name=computed(()=>designNames[type.value]),task=usePageRequest();
const items=ref([]),total=ref(0),page=ref(1),pageSize=ref(20),selection=ref([]),busy=ref(false),uncertain=ref(false),notice=ref(''),actionError=ref(''),actionId=ref(''),batchResult=ref(null);
const viewMode=ref('cards'),failedImages=ref({}),table=ref(null),previewCover=ref(null);
const editable=computed(()=>['super_admin','admin','employee'].includes(session.user?.role));
const designer=computed(()=>type.value==='plans'&&session.user?.role==='designer');
const canEdit=row=>row.state!=='deleted'&&(row.ownerAccountId==null||row.state==='normal')&&((editable.value&&!(type.value==='plans'&&row.ownerAccountId!=null&&session.user?.role==='employee'))||(designer.value&&row.ownerAccountId!=null&&row.ownerAccountId===session.user.id));
const canDelete=row=>row.state!=='deleted'&&(managing.value||(designer.value&&row.ownerAccountId!=null&&row.ownerAccountId===session.user.id));
const coverURL=row=>designer.value||row.state==='deleted'?(businessPreviewURL(row.cover)?businessPreviewURL(row.cover)+'?size=screen':''):designImage(row.cover,type.value,row.id);
const planVisibility=computed(()=>Object.fromEntries(items.value.map(row=>[row.id,planCustomerVisibility(row)])));
const designerName=row=>type.value==='plans'?displayDesignerName(row?.designerName):'';
const areaText=value=>{const s=String(value??'').trim();if(!s)return '—';return /(㎡|平方米|平米|m²|m2)/i.test(s)?s:s+'㎡';};
const allSelected=computed(()=>items.value.length>0&&selection.value.length===items.value.length);
const partialSelected=computed(()=>selection.value.length>0&&!allSelected.value);
const eligible=action=>selection.value.filter(row=>row.state===(action==='archive'?'normal':'archived'));
let syncingTable=false,selectionSync=0;
async function syncTable(){const seq=++selectionSync;syncingTable=true;await nextTick();await nextTick();if(seq!==selectionSync)return;if(table.value){table.value.clearSelection();for(const row of items.value)if(selection.value.some(x=>x.id===row.id))table.value.toggleRowSelection(row,true);}syncingTable=false;}
function setSelection(rows){const ids=new Set(rows.map(x=>x.id));selection.value=items.value.filter(row=>ids.has(row.id)).slice(0,100);syncTable();}
function selectCard(row,checked){setSelection(checked?[...selection.value,row]:selection.value.filter(x=>x.id!==row.id));}
function tableSelected(rows){if(!syncingTable)setSelection(rows);}
function selectAll(checked){setSelection(checked?items.value:[]);}
watch([viewMode,items],syncTable,{flush:'sync'});
const blank=()=>({q:'',sceneId:null,styleId:null,tagIds:[],state:''}),filters=ref(blank()),managing=computed(()=>canManage(session.user));
const current=(rev,kind)=>task.isCurrent(rev)&&type.value===kind;
onBeforeRouteLeave(()=>!busy.value);
const summary=(row,kind)=>row.tags.filter(tag=>tag.kind===kind).map(tag=>tag.name+(tag.enabled===false?'（已停用）':'')).join('、')||'—';
function params(){return{page:page.value,pageSize:pageSize.value,...Object.fromEntries(Object.entries(filters.value).filter(([,v])=>Array.isArray(v)?v.length:v!==null&&v!=='').map(([k,v])=>[k,Array.isArray(v)?v.join(','):v]))};}
function load(){
 items.value=[];selection.value=[];failedImages.value={};if([...filters.value.q].length>100){task.abort();task.error.value='关键词最多100字符';return;}
 const kind=type.value;task.run(signal=>listDesigns(kind,params(),signal),res=>{
  const last=Math.max(1,Math.ceil(res.data.total/pageSize.value));if(page.value>last){page.value=last;search(false);return;}
  items.value=res.data.items;total.value=res.data.total;if(uncertain.value){uncertain.value=false;actionError.value='';}
 });
}
function search(reset=true){if(reset)page.value=1;router.replace({name:type.value,query:Object.fromEntries(Object.entries(params()).map(([k,v])=>[k,String(v)]))}).then(failure=>{if(failure)load();}).catch(()=>{});}
function clear(){filters.value=blank();search();}
function open(row,view=false){
 if(!view&&canEdit(row)&&type.value==='plans'&&row.ownerAccountId!=null){router.push({name:'design-work-new',query:{planId:row.id,version:'"plans-'+row.id+'-v'+row.version+'"'}});return;}
 router.push({name:type.value+'-edit',params:{id:row.id},...(view||!canEdit(row)?{query:{view:'1'}}:{})});
}
const canPreviewCover=row=>type.value==='plans'&&Boolean(designImage(row.cover,type.value,row.id)&&businessPreviewURL(row.cover));
function openCover(row){
 if(canPreviewCover(row))previewCover.value=row.cover;
 else open(row,true);
}
watch(type,()=>{previewCover.value=null;});
async function change(row,action){
 if(busy.value||uncertain.value||(action==='delete'?!canDelete(row):!managing.value))return;busy.value=true;actionError.value='';actionId.value='';notice.value='';const rev=identityRevision(),kind=type.value;
 try{const fresh=await getDesign(kind,row.id);if(!current(rev,kind))return;
  if(fresh.data.version!==row.version)throw new Error('其他人已修改该内容，请先重新加载列表；未执行状态操作');
  contentEtag(kind,row.id,fresh.etag);
  await ElMessageBox.confirm(action==='delete'?`删除“${fresh.data.title}”？普通后台无法恢复；不删除共享媒体或历史关联。`:`确认${action==='archive'?'归档并停止公开展示':kind==='plans'?'恢复正常状态':'恢复公开展示'}“${fresh.data.title}”？`,'确认内容状态操作',{type:'warning',confirmButtonText:action==='delete'?'确认删除':action==='archive'?'确认归档':'确认恢复',cancelButtonText:'取消'});
  if(!current(rev,kind))return;
  if(action==='delete')await deleteDesign(kind,row.id,fresh.etag);else await designState(kind,row.id,action,fresh.etag);
  if(current(rev,kind)){notice.value='状态操作成功';load();}
 }catch(e){if(current(rev,kind)&&!['cancel','close'].includes(e)){actionError.value=e.message;actionId.value=e.requestId||'';uncertain.value=['TIMEOUT','NETWORK_ERROR'].includes(e.code);}}
 finally{if(current(rev,kind))busy.value=false;}
}
async function batch(action){
 if(busy.value||uncertain.value||!managing.value||!selection.value.length)return;
 if(selection.value.length>100){actionError.value='每批最多100项';return;}
 const kind=type.value,rev=identityRevision(),targets=eligible(action).map(row=>({id:row.id,version:row.version}));if(!targets.length)return;busy.value=true;actionError.value='';actionId.value='';notice.value='';batchResult.value=null;
 try{await ElMessageBox.confirm(`对选中的${targets.length}项执行批量${action==='archive'?'归档':'恢复'}？逐项处理，可能部分失败。`,'确认批量状态操作',{type:'warning',confirmButtonText:'确认执行',cancelButtonText:'取消'});
  if(!current(rev,kind))return;const result=await batchDesignState(kind,action,targets);if(current(rev,kind)){batchResult.value=result.data;load();}
 }catch(e){if(current(rev,kind)&&!['cancel','close'].includes(e)){actionError.value=e.message;actionId.value=e.requestId||'';uncertain.value=['TIMEOUT','NETWORK_ERROR'].includes(e.code);}}
 finally{if(current(rev,kind))busy.value=false;}
}
watch(()=>[type.value,route.query],([,q])=>{
 task.abort();actionError.value='';notice.value='';batchResult.value=null;uncertain.value=false;
 const allowed=['q','sceneId','styleId','tagIds','state','page','pageSize'];
 const bad=Object.entries(q).some(([k,v])=>!allowed.includes(k)||typeof v!=='string')||['sceneId','styleId'].some(k=>q[k]!==undefined&&!validId(q[k]))||q.state!==undefined&&!['normal','archived',...(managing.value&&type.value==='plans'?['deleted']:[])].includes(q.state)||q.tagIds!==undefined&&(q.tagIds.split(',').length>100||q.tagIds.split(',').some(id=>!validId(id)))||q.page!==undefined&&(!/^[1-9]\d*$/.test(q.page)||Number(q.page)>1000000)||q.pageSize!==undefined&&!['20','50','100'].includes(q.pageSize);
 if(bad){items.value=[];selection.value=[];total.value=0;task.error.value='筛选地址含非法参数，请清除筛选后重试';return;}
 filters.value={q:q.q||'',sceneId:q.sceneId||null,styleId:q.styleId||null,tagIds:q.tagIds?.split(',')||[],state:q.state||''};page.value=Number(q.page||1);pageSize.value=Number(q.pageSize||20);load();
},{immediate:true});
</script>
<template><component :is="props.embedded?'div':AdminLayout">
<div v-if="!props.embedded" class="page-title"><div><span class="eyebrow">空间内容</span><h1>{{name}}管理</h1><p class="page-subtitle">维护真实内容与媒体，点击编辑进入独立工作台。</p></div></div>
<el-form class="filter-bar list-filters" label-position="top" @submit.prevent="search"><el-form-item label="关键词"><el-input v-model="filters.q" aria-label="内容关键词" placeholder="标题或描述，最多100字符" clearable :disabled="busy"/></el-form-item>
<el-form-item label="电竞场景"><DictionarySelect kind="tags" v-model="filters.sceneId" :filters="{kind:'scene',enabled:true}" :disabled="busy" label="场景筛选"/></el-form-item><el-form-item label="装修风格"><DictionarySelect kind="tags" v-model="filters.styleId" :filters="{kind:'style',enabled:true}" :disabled="busy" label="风格筛选"/></el-form-item><el-form-item label="普通标签"><DictionarySelect kind="tags" v-model="filters.tagIds" :filters="{kind:'label',enabled:true}" :disabled="busy" multiple label="普通标签筛选"/></el-form-item>
<el-form-item label="状态"><el-select v-model="filters.state" :disabled="busy" aria-label="内容状态筛选" placeholder="正常及归档"><el-option label="正常及归档" value=""/><el-option label="正常" value="normal"/><el-option label="已归档" value="archived"/><el-option v-if="managing&&type==='plans'" label="已删除留档" value="deleted"/></el-select></el-form-item><div class="filter-actions"><el-button type="primary" native-type="submit" :loading="task.loading.value" :disabled="busy">查询内容</el-button><el-button :disabled="busy" @click="clear">清除筛选</el-button><el-button :disabled="busy" @click="load">重新加载</el-button></div></el-form>
<el-alert v-if="notice" :title="notice" type="success" :closable="false"/><el-alert v-if="actionError||task.error.value" :title="actionError||task.error.value" type="error" :closable="false"/><p v-if="actionId||task.requestId.value" class="trace">请求编号：{{actionId||task.requestId.value}}</p><p v-if="uncertain" class="field-error">写入结果尚未确认，请重新加载核对实际状态，再决定下一步。</p>
<div class="list-actions"><div class="list-selection"><template v-if="managing"><el-checkbox :model-value="allSelected" :indeterminate="partialSelected" :disabled="busy||!items.length" aria-label="本页全选" @change="selectAll">本页全选</el-checkbox><span>本页已选{{selection.length}}项（最多100）</span><el-button :disabled="busy||uncertain||!eligible('archive').length" @click="batch('archive')">批量归档</el-button><el-button :disabled="busy||uncertain||!eligible('restore').length" @click="batch('restore')">批量恢复</el-button></template></div>
<div class="list-view-actions"><ManualOrder v-if="managing" :kind="type" :selected="selection.map(row=>row.id)" :disabled="busy" @changed="load"/><ExcelImport v-if="type==='plans'&&editable" type="plans" :disabled="busy" @imported="load"/><el-radio-group v-model="viewMode" aria-label="内容呈现方式"><el-radio-button value="cards">卡片视图</el-radio-button><el-radio-button value="table">表格视图</el-radio-button></el-radio-group><el-button v-if="editable||designer" type="primary" :disabled="busy" @click="router.push({name:designer?'design-work-new':type+'-new'})">新增{{name}}</el-button></div></div>
<p v-if="selection.length" class="selection-note">选择仅限本页；翻页、筛选或重新加载后清空。批量归档仅处理正常项，恢复仅处理归档项。</p>
<el-card v-if="batchResult" class="batch-result"><h2>批量处理结果</h2><p>总项数：{{batchResult.summary.total}}；成功：{{batchResult.summary.succeeded}}；失败：{{batchResult.summary.failed}}</p><ul v-if="batchResult.summary.failed"><li v-for="row in batchResult.items.filter(item=>!item.success)" :key="row.id">内容{{row.id}}：HTTP {{row.status}} · {{row.error.code}} — {{row.error.message}}</li></ul><p v-else>本批全部成功。</p></el-card>
<p v-if="task.loading.value" role="status">正在加载{{name}}…</p>
<div v-if="viewMode==='table'" class="table-wrap"><el-table ref="table" :data="items" row-key="id" @selection-change="tableSelected" :empty-text="task.error.value?'读取失败，请重试':'暂无符合条件的内容'">
<el-table-column v-if="managing" type="selection" width="48"/><el-table-column label="封面" width="76"><template #default="{row}"><button v-if="canPreviewCover(row)" type="button" class="plan-cover-trigger" :aria-label="'打开封面大图：'+row.title" @click="openCover(row)"><img loading="lazy" decoding="async" v-if="!failedImages[row.id]" class="table-cover" :src="coverURL(row)" alt="" @error="failedImages[row.id]=true"/><span v-else title="缩略图未加载，可打开大图后重试">打开大图</span></button><template v-else><img loading="lazy" decoding="async" v-if="designImage(row.cover,type,row.id)&&!failedImages[row.id]" class="table-cover" :src="coverURL(row)" alt="内容封面" @error="failedImages[row.id]=true"/><span v-else class="muted small">无封面</span></template></template></el-table-column><el-table-column prop="title" label="标题" min-width="200"><template #default="{row}"><span>{{row.title}}</span><small v-if="designerName(row)" class="designer-credit">设计师 · {{designerName(row)}}</small></template></el-table-column><el-table-column v-for="(text,kind) in tagKinds" :key="kind" :label="text" min-width="120"><template #default="{row}">{{summary(row,kind)}}</template></el-table-column><el-table-column label="状态" width="90"><template #default="{row}"><span class="status-pill" :class="row.state">{{stateNames[row.state]}}</span></template></el-table-column><el-table-column v-if="type==='plans'" label="客户可见性" min-width="200"><template #default="{row}"><strong>{{planVisibility[row.id].label}}</strong><br/><span class="muted">{{planVisibility[row.id].reason}}</span></template></el-table-column><el-table-column label="更新时间 · 北京" min-width="170"><template #default="{row}">{{beijingTime(row.updatedAt)}}</template></el-table-column><el-table-column label="操作" min-width="250"><template #default="{row}"><div class="row-actions"><el-button size="small" :disabled="busy" @click="open(row,true)">查看</el-button><el-button v-if="canEdit(row)" size="small" :disabled="busy" @click="open(row)">编辑</el-button><template v-if="managing&&row.state!=='deleted'"><el-button size="small" :disabled="busy||uncertain" @click="change(row,row.state==='normal'?'archive':'restore')">{{row.state==='normal'?'归档':'恢复'}}</el-button><el-button type="danger" plain size="small" :disabled="busy||uncertain" @click="change(row,'delete')">删除</el-button></template><el-button v-if="designer&&canDelete(row)" type="danger" plain size="small" :disabled="busy||uncertain" @click="change(row,'delete')">删除</el-button></div></template></el-table-column></el-table></div>
<div v-if="viewMode==='cards'" class="content-card-grid" :aria-busy="task.loading.value">
<article v-for="row in items" :key="row.id" class="content-card" :data-content-id="row.id"><div class="content-card-cover"><button class="content-card-art" :aria-label="canPreviewCover(row)?'打开封面大图：'+row.title:'查看'+row.title" @click="openCover(row)"><img loading="lazy" decoding="async" v-if="designImage(row.cover,type,row.id)&&!failedImages[row.id]" :src="coverURL(row)" alt="内容封面" @error="failedImages[row.id]=true"/><span v-else class="preview-empty">{{canPreviewCover(row)?'缩略图未加载，点击打开大图':'暂无封面'}}</span></button><div v-if="managing" class="card-select" @click.stop><el-checkbox :model-value="selection.some(x=>x.id===row.id)" :disabled="busy" :aria-label="'选择内容'+row.id" @change="checked=>selectCard(row,checked)"/></div><span class="status-pill card-status" :class="row.state">{{stateNames[row.state]}}</span></div>
<div class="content-card-body"><h2 :title="row.title">{{row.title}}</h2><p v-if="designerName(row)" class="designer-credit">设计师 · {{designerName(row)}}</p><p class="card-tag-summary">风格：{{summary(row,'style')}}<br/>面积：{{areaText(row.area)}}<br/>地址：{{row.address||'—'}}</p><p v-if="type==='plans'" class="card-visibility"><strong>客户{{planVisibility[row.id].label}}</strong> · {{planVisibility[row.id].reason}}</p><p class="card-updated">更新 {{beijingTime(row.updatedAt)}}</p><div class="card-actions"><el-button size="small" :disabled="busy" @click="open(row,true)">查看</el-button><el-button v-if="canEdit(row)" type="primary" size="small" :disabled="busy" @click="open(row)">编辑</el-button><el-button v-if="managing&&row.state!=='deleted'" size="small" :disabled="busy||uncertain" @click="change(row,row.state==='normal'?'archive':'restore')">{{row.state==='normal'?'归档':'恢复'}}</el-button><el-button v-if="canDelete(row)" type="danger" plain size="small" :disabled="busy||uncertain" @click="change(row,'delete')">删除</el-button></div></div>
</article><div v-if="!items.length&&!task.loading.value" class="editor-empty-media">{{task.error.value?'读取失败，请重新加载':'暂无符合条件的内容'}}</div></div>
<ListPagination v-model:page="page" v-model:page-size="pageSize" :total="total" :disabled="busy||task.loading.value" @change="search(false)"/>
<MediaPreviewDialog :media="previewCover" rotate-images @close="previewCover=null"/>
</component></template>

<style scoped>.card-visibility{font-size:12px;color:var(--sub);line-height:1.6}.card-visibility strong{color:var(--ink)}.designer-credit{display:block;margin:4px 0 8px;font-size:11px;font-weight:400;line-height:1.6;color:var(--sub);max-width:100%;overflow-wrap:anywhere}</style>
