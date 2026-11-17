<script setup>
import {computed,ref,watch} from 'vue';
import DictionarySelect from './DictionarySelect.vue';
import {listDictionary} from '../api/dictionaries.js';
import {usePageRequest} from '../utils/page-request.js';
const props=defineProps({categoryId:String,slot:{type:String,required:true},modelValue:{type:String,default:''},historicalValue:{type:String,default:''},disabled:Boolean,label:{type:String,default:'材质/类型'}});
const emit=defineEmits(['update:modelValue']);
const task=usePageRequest(),selected=ref(null),resolved=ref(false);
const history=computed(()=>selected.value?[selected.value]:[]);
const legacy=computed(()=>resolved.value&&props.modelValue&&!selected.value);
function resolve(){
 task.abort();selected.value=null;resolved.value=false;
 if(!props.categoryId||!props.modelValue){resolved.value=true;return;}
 task.run(signal=>listDictionary('material-options',{categoryId:props.categoryId,slot:props.slot,name:props.modelValue,pageSize:1},signal),res=>{selected.value=res.data.items.find(o=>o.name===props.modelValue)||null;resolved.value=true;});
}
watch(()=>[props.categoryId,props.slot,props.modelValue],resolve,{immediate:true});
function choose(row){if(row?.enabled===false&&row.name!==props.historicalValue)return;emit('update:modelValue',row?.name||'');}
</script>
<template><div class="material-option-field">
<DictionarySelect :key="categoryId+slot" kind="material-options" :model-value="selected?.id||null" :historical="history" :filters="{categoryId,slot,enabled:true}" :disabled="disabled||task.loading.value||!!task.error.value" :label="label" empty-text="暂无启用候选，请到材料分类管理维护" @select="choose"/>
<p v-if="task.error.value" class="field-error" role="alert">{{task.error.value}} <button type="button" @click="resolve">重试原值查询</button></p>
<p v-if="legacy" class="muted small">历史值：{{modelValue}}。保持不变可继续保存；选择启用候选后替换。<button v-if="!disabled" type="button" @click="emit('update:modelValue','')">清空历史值</button></p>
<p v-if="selected?.enabled===false" class="muted small">当前候选已停用，仅保留原有引用。</p>
</div></template>
