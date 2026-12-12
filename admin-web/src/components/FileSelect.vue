<script setup>
import {ref} from 'vue';
defineProps({accept:String,multiple:Boolean,disabled:Boolean,label:{type:String,default:'选择文件'}});
const emit=defineEmits(['change']);const input=ref(),selection=ref('');
function choose(event){const files=Array.from(event.target.files||[]);selection.value=files.length>1?'已选择'+files.length+'个文件':files[0]?.name||'';emit('change',{target:{files}});event.target.value='';}
</script>
<template><span class="brand-file-select"><input ref="input" class="native-file-input" type="file" :accept="accept" :multiple="multiple" :disabled="disabled" tabindex="-1" aria-hidden="true" @change="choose"/><el-button type="primary" plain :disabled="disabled" @click="input.click()">{{label}}</el-button><span class="selection" role="status">{{selection}}</span></span></template>
<style scoped>.brand-file-select{display:inline-flex;align-items:center;gap:12px;max-width:100%;flex-wrap:wrap}.native-file-input{display:none}.selection{font-size:13px;color:#625a55;overflow-wrap:anywhere}.brand-file-select :deep(.el-button:focus-visible){outline:2px solid #C4181F;outline-offset:3px}</style>
