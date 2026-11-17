<script setup>
import {ref,onBeforeUnmount,watch} from 'vue';
import {codecHint} from '../utils/media-values.js';
import {probeMediaPreview} from '../api/media.js';
import {acquirePreview} from '../utils/preview-queue.js';
const props=defineProps({media:Object,url:String,expanded:Boolean,compact:Boolean});const error=ref(''),loading=ref(false),mediaLoading=ref(false),ready=ref(false),video=ref();let controller,revision=0;
let release,loadTimer;
function loaded(){clearTimeout(loadTimer);release?.();release=null;mediaLoading.value=false;}
function stop(){loaded();if(video.value){video.value.pause();video.value.removeAttribute('src');video.value.load();}}
async function prepare(){const current=++revision;controller?.abort();stop();ready.value=false;mediaLoading.value=false;error.value='';loading.value=!!props.url;if(!props.url)return;const own=new AbortController();controller=own;let timer;try{const free=await acquirePreview(own.signal);if(current!==revision){free();return;}release=free;timer=setTimeout(()=>own.abort(),15000);await probeMediaPreview(props.media,props.url,own.signal);if(current===revision){ready.value=true;mediaLoading.value=true;loadTimer=setTimeout(()=>{if(current===revision){error.value='文件加载超时，请重试';ready.value=false;stop();}},30000);}}catch(e){if(current===revision){error.value=own.signal.aborted?'媒体读取超时，请重试':e.message||'媒体读取失败，请检查网络';loaded();}}finally{clearTimeout(timer);if(current===revision)loading.value=false;}}
async function failed(event){const current=revision,code=event?.target?.error?.code;loaded();error.value=code===4?'浏览器无法解码此文件，请检查视频编码':'文件响应成功但浏览器未能显示，请重试';try{await probeMediaPreview(props.media,props.url,controller.signal);}catch(e){if(current===revision)error.value=e.message;}if(current===revision){ready.value=false;stop();}}
watch(()=>[props.url,props.media?.id],prepare,{immediate:true});
function play(){for(const el of document.querySelectorAll('video'))if(el!==video.value)el.pause();}
onBeforeUnmount(()=>{revision++;controller?.abort();stop();});
</script>
<template><div class="media-preview" :class="{expanded}"><p v-if="!compact&&(loading||mediaLoading)" class="muted small" role="status">{{loading?'正在读取媒体…':'正在加载媒体…'}}</p><template v-if="ready&&!error"><img v-if="media.kind==='image'" :src="url" alt="业务媒体预览" @load="loaded" @error="failed"/><video v-else ref="video" :src="url" controls preload="metadata" @loadedmetadata="loaded" @play="play" @error="failed"/></template><span v-if="compact&&error" :title="error">预览失败</span><p v-if="!compact&&error" class="field-error" role="alert">{{error}}</p><p v-else-if="!compact&&!url" class="muted small">当前文件不可预览，不会修改记录或业务引用</p><el-button v-if="!compact&&error&&url" size="small" @click="prepare">重试预览</el-button><p v-if="!compact&&codecHint(media)" class="field-error">{{codecHint(media)}}</p></div></template>
<style scoped>.media-preview.expanded img,.media-preview.expanded video{display:block;width:100%;max-height:72vh;object-fit:contain}.media-preview.expanded img{height:auto}.media-preview.expanded video{background:#242220}</style>

