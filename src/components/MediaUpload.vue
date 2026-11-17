<script setup>
import {computed,ref,onBeforeUnmount} from 'vue';
import {uploadMedia} from '../api/media.js';
import {checkFile} from '../utils/media-values.js';
import {identityRevision} from '../state/session.js';
import FileSelect from './FileSelect.vue';
const props=defineProps({disabled:Boolean,imageOnly:Boolean});const emit=defineEmits(['uploaded','busy']);
const rows=ref([]),input=ref(),dragging=ref(false),message=ref('');let sequence=0,disposed=false;
const active=computed(()=>rows.value.filter(r=>r.status==='uploading').length),busy=computed(()=>rows.value.some(r=>['queued','uploading'].includes(r.status)));
function add(files){if(props.disabled||disposed)return;message.value='';for(const file of Array.from(files||[])){if(rows.value.length>=100){message.value='单批最多100个文件，请先清理已完成项目';break;}try{checkFile(file);if(props.imageOnly&&file.name.toLowerCase().endsWith('.mp4'))throw Error('此处仅允许图片');rows.value.push({id:++sequence,file,name:file.name,status:'queued',progress:0,error:'',controller:null});}catch(e){message.value=file.name+'：'+e.message;}}emit('busy',busy.value);pump();}
function choose(e){add(e.target.files);}
function drop(e){dragging.value=false;add(e.dataTransfer.files);}
function pump(){if(disposed)return;while(active.value<2){const row=rows.value.find(r=>r.status==='queued');if(!row)break;run(row);}emit('busy',busy.value);}
async function run(row){row.status='uploading';row.controller=new AbortController();const revision=identityRevision();try{const r=await uploadMedia(row.file,row.controller.signal,p=>{row.progress=p;});if(disposed||revision!==identityRevision())return;row.status='done';row.progress=100;emit('uploaded',r.data);}catch(e){if(!disposed){row.status='failed';row.error=e.message+(['TIMEOUT','CANCELLED','NETWORK_ERROR'].includes(e.code)?'；结果未确认，请先检查媒体库，再决定是否重试':'');}}finally{row.controller=null;if(!disposed)pump();}}
function retry(row){if(props.disabled||row.status!=='failed')return;row.error='';row.progress=0;row.status='queued';pump();}
function clearDone(){rows.value=rows.value.filter(r=>r.status!=='done');}
onBeforeUnmount(()=>{disposed=true;for(const r of rows.value)r.controller?.abort();emit('busy',false);});
</script>
<template><section class="media-upload">
<div class="upload-dropzone" :class="{'is-dragging':dragging}" @dragenter.prevent="dragging=true" @dragover.prevent @dragleave.prevent="dragging=false" @drop.prevent.stop="drop">
 <strong>拖入图片或视频，或批量选择文件</strong><FileSelect multiple :accept="imageOnly?'.jpg,.jpeg,.png,.webp':'.jpg,.jpeg,.png,.webp,.mp4'" :label="imageOnly?'选择图片':'选择图片或视频'" :disabled="disabled" @change="choose"/>
 <p class="muted small">图片≤15MB，MP4≤200MB；同时上传最多2个文件。上传完成后点击页面保存，才会建立内容关联。</p>
</div>
<p v-if="message" class="field-error" role="alert">{{message}}</p>
<ul class="upload-queue"><li v-for="row in rows" :key="row.id"><span>{{row.name}}</span><el-progress v-if="row.status==='uploading'" :percentage="row.progress" :stroke-width="5"/><span role="status">{{({queued:'等待上传',uploading:row.progress===100?'服务端校验中':'上传中',done:'上传成功',failed:'上传失败'})[row.status]}}</span><p v-if="row.error" class="field-error">{{row.error}}</p><el-button v-if="row.status==='failed'" size="small" :disabled="disabled" @click="retry(row)">重试此文件</el-button></li></ul>
<el-button v-if="rows.some(r=>r.status==='done')" size="small" @click="clearDone">清理已完成列表</el-button>
</section></template>
<style scoped>.upload-dropzone{border:1px dashed #b9afa7;border-radius:10px;padding:18px;background:#faf8f5;display:grid;gap:12px}.upload-dropzone.is-dragging{border-color:#c4181f;background:#fff0f0}.upload-queue{padding:0;list-style:none;max-height:320px;overflow:auto}.upload-queue li{padding:10px 0;border-bottom:1px solid #eee;overflow-wrap:anywhere}.upload-queue .el-progress{max-width:360px}</style>
