<script setup>
import MediaPreview from './MediaPreview.vue';
import {businessPreviewURL} from '../utils/media-values.js';

const props=defineProps({media:Object,url:String,rotateImages:Boolean});
const emit=defineEmits(['close']);
</script>

<template>
 <el-dialog :model-value="!!media" :title="media?.kind==='image'?'图片预览':'媒体预览'"
  width="min(1000px,94vw)" destroy-on-close append-to-body @update:model-value="value=>{if(!value)emit('close')}">
  <MediaPreview v-if="media" :key="media.id" expanded :rotatable="rotateImages"
   :media="media" :url="url||businessPreviewURL(props.media)"/>
 </el-dialog>
</template>
