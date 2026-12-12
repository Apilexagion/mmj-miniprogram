<script setup>
import {computed,ref,watch} from 'vue';
import MediaPreview from './MediaPreview.vue';
import MediaPreviewDialog from './MediaPreviewDialog.vue';
import {displayDesignerName} from '../utils/designer-name.js';
const props=defineProps({payload:{type:Object,default:()=>({})},mediaAssets:{type:Array,default:()=>[]},tags:{type:Array,default:()=>[]},materials:{type:Array,default:()=>[]}});
const name=computed(()=>displayDesignerName(props.payload.designerName));
const previewMedia=ref(null);
watch(()=>props.mediaAssets,()=>{previewMedia.value=null;});
</script>
<template><section class="editor-panel work-snapshot"><h2>{{payload.title||'未命名方案'}}</h2><p v-if="name" class="muted small">设计师 · {{name}}</p><h3>公开简介</h3><p class="text">{{payload.publicDescription||'未填写'}}</p><h3>完整介绍</h3><p class="text">{{payload.description||'未填写'}}</p><div class="readonly-images"><figure v-for="media in mediaAssets" :key="media.id"><MediaPreview :media="media" :url="media.url" :openable="media.kind==='image'" @open-image="previewMedia=media"/><figcaption>媒体 #{{media.id}}{{payload.coverMediaId===media.id?' · 封面':''}}</figcaption></figure></div><p v-if="!mediaAssets.length" class="muted">没有媒体</p><h3>标签 {{payload.tagIds?.length||0}} 项</h3><p class="muted small">{{payload.tagIds?.map(id=>tags.find(item=>item.id===id)?.name||'标签 #'+id).join('、')||'未选择标签'}}</p><h3>关联材料 {{payload.materials?.length||0}} 项</h3><ol><li v-for="item in payload.materials" :key="item.materialId">{{materials.find(material=>material.id===item.materialId)?.title||'材料 #'+item.materialId}} <span class="muted small">· 排序 {{item.sortOrder}}</span></li></ol><p class="muted small">候选名称仅用于核对；发布时服务端重新验证真实资源。历史快照保留，不需要审核。</p><MediaPreviewDialog :media="previewMedia" :url="previewMedia?.url" rotate-images @close="previewMedia=null"/></section></template>
<style scoped>.work-snapshot h2{overflow-wrap:anywhere}.text{white-space:pre-wrap}.readonly-images{gap:12px;max-height:440px;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable}.readonly-images figure{max-width:220px}</style>
