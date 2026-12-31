<script setup>
import {computed,ref,watch} from 'vue';
import {listDictionary} from '../api/dictionaries.js';
import {usePageRequest} from '../utils/page-request.js';
const props=defineProps({kind:{type:String,required:true},modelValue:{default:null},filters:{type:Object,default:()=>({enabled:true})},historical:{type:Array,default:()=>[]},exclude:{type:Array,default:()=>[]},multiple:Boolean,disabled:Boolean,allowDisabled:Boolean,allowCreate:Boolean,newNames:{type:Array,default:()=>[]},label:{type:String,default:'字典选择'},emptyText:{type:String,default:'暂无可选内容'},emptyRoute:String,emptyActionLabel:{type:String,default:'前往管理'}});
const emit=defineEmits(['update:modelValue','select','selection','update:newNames']);
const query=ref(''),page=ref(0),rows=ref([]),selectedRows=ref([]),total=ref(0),opened=ref(false),initialized=ref(false),selectionError=ref(''),task=usePageRequest();
const composing=ref(false);
const creating=computed(()=>props.allowCreate&&props.kind==='tags'&&['label','scene','style','area'].includes(props.filters.kind)&&props.multiple);
const token=name=>'draft:'+name;
const selectedIds=computed(()=>props.multiple?[...(props.modelValue||[]),...(creating.value?props.newNames.map(token):[])]:[props.modelValue]);
const options=computed(()=>{const map=new Map([...props.historical,...selectedRows.value.filter(r=>!r.draft),...rows.value,...(creating.value?props.newNames.map(name=>({id:token(name),name,enabled:true,draft:true})):[])].map(r=>[r.id,r]));return [...map.values()].filter(r=>!props.exclude.includes(r.id));});
const hasMore=computed(()=>initialized.value&&rows.value.length<total.value);let lastAppend=false,selectionSignature='';
watch(()=>[props.modelValue,options.value],()=>{const chosen=options.value.filter(row=>selectedIds.value.includes(row.id)),signature=JSON.stringify(chosen);if(signature!==selectionSignature){selectionSignature=signature;selectedRows.value=chosen;emit('selection',chosen);}},{deep:true,immediate:true});
function load(append=false){
 if(append&&(task.loading.value||!hasMore.value))return;
 lastAppend=append;const next=append?page.value+1:1;
 if(!append){task.abort();rows.value=[];total.value=0;page.value=0;initialized.value=false;}
 return task.run(signal=>listDictionary(props.kind,{...props.filters,page:next,pageSize:20,...(query.value?{q:query.value}:{})},signal),res=>{
  if(!Array.isArray(res.data.items)||!Number.isSafeInteger(res.data.total))throw new Error('字典响应不完整，请重试');
  if(append&&!res.data.items.length&&rows.value.length<res.data.total)throw new Error('候选集合已变化，请重新打开或检索');
  rows.value=[...new Map([...(append?rows.value:[]),...res.data.items].map(row=>[row.id,row])).values()];total.value=res.data.total;page.value=next;initialized.value=true;
 });
}
function visible(value){opened.value=value;if(value&&!initialized.value&&!task.loading.value)load();}
function search(value){const next=value.trim();if(next===query.value&&(initialized.value||task.loading.value))return;query.value=next;load();}
function more(direction){if(direction==='bottom'&&!task.error.value)load(true);}
function change(value){const chosen=props.multiple?value:value||null;const ids=props.multiple?chosen:[chosen];if(ids.some(id=>id!==null&&!options.value.some(row=>row.id===id))){selectionError.value='请选择列表中的真实候选，不能直接提交检索文字';return;}selectionError.value='';selectedRows.value=options.value.filter(row=>ids.includes(row.id));if(creating.value){emit('update:newNames',props.newNames.filter(n=>ids.includes(token(n))));emit('update:modelValue',ids.filter(id=>!id.startsWith('draft:')));}else emit('update:modelValue',chosen);if(!props.multiple)emit('select',options.value.find(row=>row.id===chosen)||null);}
function enter(event){
 if(event.key!=='Enter'||!creating.value)return;
 // 包裹层在真正的DOM捕获阶段截获Enter，避免el-select先切换高亮选项。
 if(event.isComposing||event.keyCode===229||composing.value){event.stopPropagation();return;}
 event.preventDefault();event.stopPropagation();event.stopImmediatePropagation();if(props.disabled||event.repeat)return;
 const name=String(event.target?.value??query.value).trim();if(!name)return;
 if([...name].length>80||/[\u0000-\u001f]/.test(name)){selectionError.value='标签名称须为1～80字符';return;}
 const existing=options.value.find(r=>!r.draft&&r.name===name);
 if(selectedIds.value.length>=100&&!props.newNames.includes(name)&&!selectedIds.value.includes(existing?.id)){selectionError.value='标签合计最多100项';return;}
 if(existing){if(existing.enabled===false){selectionError.value='同名标签已停用';return;}emit('update:modelValue',[...new Set([...(props.modelValue||[]),existing.id])]);}
 else if(!props.newNames.includes(name))emit('update:newNames',[...props.newNames,name]);
 selectionError.value='';query.value='';
 // 使用输入事件同步组件的检索文字，不访问Element Plus私有状态。
 if(event.target instanceof HTMLInputElement){event.target.value='';event.target.dispatchEvent(new Event('input',{bubbles:true}));}
}
watch(()=>JSON.stringify([props.kind,props.filters]),()=>{task.abort();query.value='';page.value=0;rows.value=[];selectedRows.value=[];total.value=0;initialized.value=false;task.error.value='';if(opened.value)load();},{immediate:true});
</script>
<template><div class="dictionary-select" @keydown.capture="enter" @compositionstart.capture="composing=true" @compositionend.capture="composing=false">
 <el-select :model-value="multiple?selectedIds:modelValue" :multiple="multiple" :multiple-limit="100" :disabled="disabled" :loading="task.loading.value" filterable remote remote-show-suffix :default-first-option="!creating" :reserve-keyword="false" :debounce="200" :remote-method="search" clearable :aria-label="label" :placeholder="label+(creating?'（输入名称，回车添加）':'（点击选择或输入搜索）')" loading-text="正在读取候选…" no-data-text="暂无可选内容" no-match-text="没有匹配内容" @visible-change="visible" @end-reached="more" @change="change">
  <el-option v-for="row in options" :key="row.id" :label="row.name+(row.draft?'（待保存）':row.enabled===false?'（已停用）':'')" :value="row.id" :disabled="row.enabled===false&&!allowDisabled&&!historical.some(old=>old.id===row.id)"/>
  <template #empty><div class="dictionary-empty"><span v-if="task.loading.value">正在读取候选…</span><template v-else-if="task.error.value"><span role="alert">{{task.error.value}}</span><el-button size="small" @click.stop="load(lastAppend)">重试候选查询</el-button></template><template v-else><span>{{query?'没有匹配内容':emptyText}}</span><router-link v-if="!query&&emptyRoute" :to="{name:emptyRoute}">{{emptyActionLabel}}</router-link></template></div></template>
  <template #footer><div class="dictionary-footer"><span v-if="task.error.value&&options.length" role="alert">{{task.error.value}} <el-button size="small" @click.stop="load(lastAppend)">重试候选查询</el-button></span><template v-else-if="!task.error.value"><span>{{task.loading.value?'正在读取…':initialized?'已载入'+rows.length+' / '+total+'项':'点击浏览，输入可搜索'}}</span><el-button v-if="hasMore" size="small" :loading="task.loading.value" @click.stop="load(true)">加载更多候选</el-button></template></div></template>
 </el-select>
 <p v-if="selectionError" class="field-error" role="alert">{{selectionError}}</p>
</div></template>
