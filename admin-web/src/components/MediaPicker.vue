<script setup>
import {ref} from 'vue';
import {listMedia} from '../api/media.js';
import {usePageRequest} from '../utils/page-request.js';
import MediaUpload from './MediaUpload.vue';
const props=defineProps({imageOnly:Boolean,disabled:Boolean,browseOnly:Boolean});const emit=defineEmits(['select','busy']);const task=usePageRequest();
const q=ref(''),kind=ref(props.imageOnly?'image':''),page=ref(1),items=ref([]),total=ref(0),uploading=ref(false);
function load(){items.value=[];task.run(signal=>listMedia({q:q.value.trim()||undefined,kind:kind.value||undefined,page:page.value,pageSize:20},signal),r=>{items.value=r.data.items;total.value=r.data.total;});}
function search(){page.value=1;load();}
function uploaded(row){search();if(!props.imageOnly||row.kind==='image')emit('select',row);}
load();
</script>
<template><MediaUpload v-if="!browseOnly" :image-only="imageOnly" :disabled="disabled" @uploaded="uploaded" @busy="v=>{uploading=v;emit('busy',v)}"/><el-form class="filter-bar" @submit.prevent="search"><el-input v-model="q" placeholder="媒体文件名" aria-label="选择媒体关键词"/><el-select v-if="!imageOnly" v-model="kind" aria-label="选择媒体类型"><el-option label="全部类型" value=""/><el-option label="图片" value="image"/><el-option label="视频" value="video"/></el-select><el-button native-type="submit" :disabled="uploading" :loading="task.loading.value">查询媒体</el-button></el-form><el-alert v-if="task.error.value" :title="task.error.value" type="error" :closable="false"/><div class="table-wrap"><el-table :data="items" row-key="id" empty-text="暂无可用媒体"><el-table-column prop="id" label="ID" width="100"/><el-table-column prop="originalName" label="文件名" min-width="160"/><el-table-column prop="kind" label="类型" width="90"/><el-table-column prop="state" label="状态" width="90"/><el-table-column label="操作" width="110"><template #default="{row}"><el-button :disabled="disabled||uploading||row.state!=='ready'||(imageOnly&&row.kind!=='image')" @click="emit('select',row)">选择媒体</el-button></template></el-table-column></el-table></div><el-pagination v-model:current-page="page" :total="total" :page-size="20" layout="total, prev, pager, next" @current-change="load"/></template>

