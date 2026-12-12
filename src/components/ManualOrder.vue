<script setup>
// “移到最前”：把外部列表已选中的记录整体移到展示最前。
// 排序值由服务端自动重排维护；不再展示排序号，也不提供拖拽/手动输入。
import {ref} from 'vue';
import {request} from '../api/request.js';
import {identityRevision,session} from '../state/session.js';
const props=defineProps({kind:{type:String,required:true},scope:{type:Object,default:()=>({})},selected:{type:Array,default:()=>[]},disabled:Boolean}),emit=defineEmits(['changed']);
const busy=ref(false),error=ref(''),notice=ref('');
const path=()=>'/admin/order/'+props.kind;
const canOrder=()=>['admin','super_admin'].includes(session.user?.role);
async function moveToFront(){
 if(busy.value||props.disabled)return;
 error.value='';notice.value='';
 if(!canOrder()){error.value='仅管理员或超级管理员可调整排序';return;}
 const ids=props.selected.map(String);
 if(!ids.length){error.value='请先勾选要移到最前的记录';return;}
 if(ids.length>100){error.value='每次最多选择100项';return;}
 const rev=identityRevision();busy.value=true;
 try{
  const first=await request(path(),{query:{...props.scope,page:1,pageSize:100}});
  if(rev!==identityRevision())return;
  const r=await request(path()+'/front',{method:'PUT',query:{...props.scope,page:1,pageSize:100},data:{ids},ifMatch:first.etag});
  if(rev!==identityRevision())return;
  const skipped=Number(r.data.skipped)||0,skipHint=skipped>0?`（已跳过${skipped}项不参与排序：已删除等非展示记录）`:'';
  if(r.data.changed>0){notice.value='已将选中项移到最前'+skipHint;emit('changed');}
  else notice.value='所选可排序记录已在最前，无需调整'+skipHint;
 }catch(e){if(rev===identityRevision())error.value=e.message;}
 finally{if(rev===identityRevision())busy.value=false;}
}
</script>
<template><div class="move-front"><el-button :disabled="disabled||busy||!selected.length||!canOrder()" :loading="busy" @click="moveToFront">移到最前</el-button><span v-if="!canOrder()" class="muted small">仅管理员/超管可调整排序</span><span v-else-if="selected.length" class="muted small">已选{{selected.length}}项</span><p v-if="error" class="field-error">{{error}}</p><p v-else-if="notice" class="muted small">{{notice}}</p></div></template>
<style scoped>.move-front{display:inline-flex;align-items:center;gap:10px;flex-wrap:wrap}.field-error{color:#c4181f;font-size:12px;margin:0}</style>
