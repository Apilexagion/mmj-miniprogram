<script setup>
import {computed,nextTick} from 'vue';
const props=defineProps({page:{type:Number,required:true},pageSize:{type:Number,required:true},total:{type:Number,required:true},disabled:Boolean});
const emit=defineEmits(['update:page','update:pageSize','change']);
const pages=computed(()=>Math.max(1,Math.ceil(props.total/props.pageSize)));let resizing=false;
function pageChanged(value){if(resizing||value===props.page)return;emit('update:page',value);emit('change');}
function sizeChanged(value){if(value===props.pageSize)return;resizing=true;emit('update:pageSize',value);emit('update:page',1);emit('change');nextTick(()=>{resizing=false;});}
</script>
<template><footer class="list-pagination" aria-label="列表分页">
 <span class="pagination-summary">共{{total}}条　每页{{pageSize}}条　第{{page}}/{{pages}}页</span>
 <el-select :model-value="pageSize" :disabled="disabled" aria-label="每页记录数" @change="sizeChanged"><el-option v-for="size in [20,50,100]" :key="size" :label="'每页'+size+'条'" :value="size"/></el-select>
 <el-pagination :current-page="page" :page-size="pageSize" :total="total" :disabled="disabled||total===0" layout="prev, pager, next" prev-text="上一页" next-text="下一页" @current-change="pageChanged"/>
</footer></template>
