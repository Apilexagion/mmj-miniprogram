<script setup>
import {computed,ref,onBeforeUnmount} from 'vue';
import {uploadMedia} from '../api/media.js';
import {checkFile} from '../utils/media-values.js';
import {identityRevision} from '../state/session.js';
import FileSelect from './FileSelect.vue';
const props=defineProps({disabled:Boolean,imageOnly:Boolean,upload:{type:Function,default:uploadMedia}});const emit=defineEmits(['uploaded','busy']);
const rows=ref([]),input=ref(),dragging=ref(false),message=ref(''),watermarkEnabled=ref(true);let sequence=0,disposed=false;
const revision=identityRevision(),orderGroup={};
const current=()=>!disposed&&revision===identityRevision();
const active=computed(()=>rows.value.filter(r=>r.status==='uploading').length),busy=computed(()=>rows.value.some(r=>['queued','uploading'].includes(r.status)));
function add(files){if(props.disabled||!current())return;message.value='';for(const file of Array.from(files||[])){if(rows.value.length>=100){message.value='单批最多100个文件，请先清理已完成项目';break;}try{checkFile(file);const image=!file.name.toLowerCase().endsWith('.mp4');if(props.imageOnly&&!image)throw Error('此处仅允许图片');rows.value.push({id:++sequence,file,name:file.name,watermarkEnabled:image?watermarkEnabled.value:null,status:'queued',phase:'digest',digestProgress:0,progress:0,error:'',controller:null,result:null,emitted:false});}catch(e){message.value=file.name+'：'+e.message;}}emit('busy',busy.value);pump();}
function choose(e){add(e.target.files);}
function drop(e){dragging.value=false;add(e.dataTransfer.files);}
// 等待仍在上传的先序项；失败项不阻塞后续成功，重试沿用原序号。
function flush(){if(!current())return;for(const row of rows.value){if(['queued','uploading'].includes(row.status))break;if(row.status==='done'&&!row.emitted){row.emitted=true;emit('uploaded',row.result,{group:orderGroup,index:row.id});}}}
function pump(){if(!current())return;while(active.value<2){const row=rows.value.find(r=>r.status==='queued');if(!row)break;run(row);}emit('busy',busy.value);}
async function run(row){row.status='uploading';row.controller=new AbortController();try{const r=await props.upload(row.file,row.controller.signal,p=>{if(current()){row.phase='upload';row.progress=p;}},p=>{if(current()){row.phase='digest';row.digestProgress=p;}},row.watermarkEnabled===null?{}:{watermarkEnabled:row.watermarkEnabled});if(!current())return;row.status='done';row.progress=100;row.result=r.data;}catch(e){if(current()){row.status='failed';row.error=e.message+(['TIMEOUT','CANCELLED','NETWORK_ERROR'].includes(e.code)?'；结果未确认，请先检查媒体库，再决定是否重试':'');}}finally{row.controller=null;if(current()){flush();pump();}}}
function retry(row){if(props.disabled||!current()||row.status!=='failed'||!rows.value.includes(row))return;row.error='';row.progress=0;row.status='queued';pump();}
function removeFailed(row){
 if(row.status!=='failed')return;
 rows.value=rows.value.filter(item=>item.id!==row.id);
 message.value='';
}
function clearDone(){rows.value=rows.value.filter(r=>r.status!=='done'||!r.emitted);}
onBeforeUnmount(()=>{disposed=true;for(const r of rows.value)r.controller?.abort();emit('busy',false);});
</script>
<template><section class="media-upload">
<div class="upload-dropzone" :class="{'is-dragging':dragging}" @dragenter.prevent="dragging=true" @dragover.prevent @dragleave.prevent="dragging=false" @drop.prevent.stop="drop">
 <div class="upload-watermark"><el-checkbox v-model="watermarkEnabled" :disabled="disabled" aria-label="上传图片带水印">带水印</el-checkbox><p class="muted small">默认添加系统水印；图片已自带水印时可取消，直接使用原图。仅对接下来选择的图片生效。</p></div>
 <strong>拖入图片或视频，或批量选择文件</strong><FileSelect multiple :accept="imageOnly?'.jpg,.jpeg,.png,.webp':'.jpg,.jpeg,.png,.webp,.mp4'" :label="imageOnly?'选择图片':'选择图片或视频'" :disabled="disabled" @change="choose"/>
 <p class="muted small">图片≤15MB，MP4≤200MB；同时上传最多2个文件。上传完成后点击页面保存，才会建立内容关联。</p>
</div>
<p v-if="message" class="field-error" role="alert">{{message}}</p>
<ul class="upload-queue"><li v-for="row in rows" :key="row.id">
 <span>{{row.name}}</span><span v-if="row.watermarkEnabled!==null" class="muted small"> · {{row.watermarkEnabled?'带水印':'使用原图'}}</span>
 <el-progress v-if="row.status==='uploading'" :percentage="row.phase==='digest'?row.digestProgress:row.progress" :stroke-width="5"/>
 <span role="status">{{row.status==='done'&&!row.emitted?'上传成功，等待按选择顺序加入':({queued:'等待上传',uploading:row.phase==='digest'?'正在计算文件摘要':row.progress===100?'服务端校验中':'上传中',done:'上传成功，待页面保存',failed:'上传失败'})[row.status]}}</span>
 <el-button v-if="row.status==='uploading'" size="small" @click="row.controller?.abort()">取消上传</el-button><p v-if="row.error" class="field-error">{{row.error}}</p><div v-if="row.status==='failed'" class="row-actions"><el-button size="small" :disabled="disabled" @click="retry(row)">重试此文件</el-button><el-button size="small" :aria-label="'移除失败文件：'+row.name" @click="removeFailed(row)">移除失败项</el-button></div>
</li></ul>
<el-button v-if="rows.some(r=>r.status==='done')" size="small" @click="clearDone">清理已完成列表</el-button>
</section></template>
<style scoped>.upload-dropzone{border:1px dashed #b9afa7;border-radius:10px;padding:18px;background:#faf8f5;display:grid;gap:12px}.upload-dropzone.is-dragging{border-color:#c4181f;background:#fff0f0}.upload-queue{padding:0;list-style:none;max-height:320px;overflow:auto}.upload-queue li{padding:10px 0;border-bottom:1px solid #eee;overflow-wrap:anywhere}.upload-queue .el-progress{max-width:360px}</style>
