<script setup>
import {computed,ref,onMounted,onBeforeUnmount,watch} from 'vue';
import {codecHint} from '../utils/media-values.js';
import {probeMediaPreview} from '../api/media.js';
import {acquirePreview} from '../utils/preview-queue.js';
const props=defineProps({media:Object,url:String,expanded:Boolean,compact:Boolean,openable:Boolean,rotatable:Boolean});
const emit=defineEmits(['open-image']);
const error=ref(''),loading=ref(false),mediaLoading=ref(false),ready=ref(false),video=ref();
const root=ref(),visible=ref(false),slow=ref(false);
let controller,revision=0,observer;
const angle=ref(0);
const image=computed(()=>props.media?.kind==='image');
const deferred=computed(()=>image.value&&!props.expanded&&!visible.value);
const sideways=computed(()=>angle.value%180!==0);
const label=computed(()=>props.media?.originalName||'方案图片');
function rotate(step){angle.value=(angle.value+step+360)%360;}
let release,loadTimer,slowTimer;
function loaded(){clearTimeout(loadTimer);clearTimeout(slowTimer);release?.();release=null;mediaLoading.value=false;slow.value=false;}
function stop(){loaded();if(video.value){video.value.pause();video.value.removeAttribute('src');video.value.load();}}
function readError(error){return navigator.onLine===false?'网络已断开，恢复连接后请重试':error.message||'媒体读取失败，请检查网络';}
async function prepare(){
 const current=++revision;
 controller?.abort();stop();ready.value=false;error.value='';
 loading.value=Boolean(props.url&&!deferred.value);
 if(!loading.value)return;
 const own=new AbortController();
 controller=own;
 let probeTimer;
 try{
  const free=await acquirePreview(own.signal,props.expanded);
  if(current!==revision){free();return;}
  release=free;
  slowTimer=setTimeout(()=>{if(current===revision)slow.value=true;},5000);
  probeTimer=setTimeout(()=>own.abort(),15000);
  await probeMediaPreview(props.media,props.url,own.signal);
  if(current!==revision)return;
  ready.value=true;mediaLoading.value=true;
  loadTimer=setTimeout(()=>{
   if(current!==revision)return;
   error.value='文件加载超时，请检查网络后重试';
   ready.value=false;stop();
  },30000);
 }catch(e){
  if(current===revision){
   error.value=own.signal.aborted?'媒体读取超时，请检查网络后重试':readError(e);
   loaded();
  }
 }finally{clearTimeout(probeTimer);if(current===revision)loading.value=false;}
}
async function failed(event){
 const current=revision,code=event?.target?.error?.code;
 loaded();
 error.value=code===4?'浏览器无法解码此文件，请检查视频编码':'文件响应成功但浏览器未能显示，请重试';
 const own=controller;
 const timeout=setTimeout(()=>own.abort(),10000);
 try{await probeMediaPreview(props.media,props.url,own.signal);}
 catch(e){if(current===revision)error.value=own.signal.aborted?'媒体读取超时，请检查网络后重试':readError(e);}
 finally{clearTimeout(timeout);}
 if(current===revision){ready.value=false;stop();}
}
watch([()=>props.url,()=>props.media?.id,deferred],([url,id],[previousUrl,previousId])=>{
 if(url!==previousUrl||id!==previousId)angle.value=0;
 prepare();
},{immediate:true});
onMounted(()=>{
 if(typeof IntersectionObserver==='undefined'){visible.value=true;return;}
 observer=new IntersectionObserver(entries=>{
  if(!entries.some(entry=>entry.isIntersecting&&entry.intersectionRatio>0))return;
  visible.value=true;observer?.disconnect();
 },{threshold:[0,0.01]});
 observer.observe(root.value);
});
function play(){for(const el of document.querySelectorAll('video'))if(el!==video.value)el.pause();}
onBeforeUnmount(()=>{observer?.disconnect();revision++;controller?.abort();stop();});
</script>
<template>
 <div ref="root" class="media-preview" :class="{expanded,deferred:deferred&&url}">
  <p v-if="(loading||mediaLoading)&&(!compact||slow)" class="muted small" role="status">{{slow?'媒体加载较慢，请稍候':loading?'正在读取媒体…':'正在加载媒体…'}}</p>
  <span v-if="deferred&&url&&!openable" class="muted small">滚动到此处加载</span>
  <template v-if="ready&&!error">
   <template v-if="image">
    <button v-if="openable" type="button" class="image-trigger" :aria-label="'打开大图：'+label" @click.stop="emit('open-image')">
     <img :src="url" alt="" draggable="false" @load="loaded" @error="failed"/>
    </button>
    <template v-else-if="rotatable">
     <div class="rotation-stage">
      <img :src="url" :alt="label" :class="{sideways}" :style="{transform:'rotate('+angle+'deg)'}" @load="loaded" @error="failed"/>
     </div>
     <div class="rotation-actions" v-if="!mediaLoading">
      <el-button @click="rotate(-90)">向左旋转</el-button>
      <el-button @click="rotate(90)">向右旋转</el-button>
      <el-button :disabled="angle===0" @click="angle=0">恢复方向</el-button>
     </div>
    </template>
    <img v-else :src="url" alt="业务媒体预览" @load="loaded" @error="failed"/>
   </template>
   <video v-else ref="video" :src="url" controls preload="metadata" @loadedmetadata="loaded" @play="play" @error="failed"/>
  </template>
  <span v-if="compact&&error" :title="error">预览失败</span>
  <p v-if="!compact&&error" class="field-error" role="alert">{{error}}</p>
  <p v-else-if="!compact&&!url" class="muted small">当前文件不可预览，不会修改记录或业务引用</p>
  <el-button v-if="!compact&&error&&url" size="small" @click="prepare">重试预览</el-button>
  <el-button v-if="openable&&image&&url&&(!ready||error)" size="small" :aria-label="error?undefined:'打开大图：'+label" @click="emit('open-image')">打开大图</el-button>
  <p v-if="!compact&&codecHint(media)" class="field-error">{{codecHint(media)}}</p>
 </div>
</template>
<style scoped>
.media-preview.expanded img,.media-preview.expanded video{display:block;width:100%;max-height:72vh;object-fit:contain}
.media-preview.deferred{min-height:40px}
.media-preview.expanded img{height:auto}
.media-preview.expanded video{background:#242220}
.image-trigger{display:block;max-width:100%;padding:0;border:0;background:none;cursor:zoom-in;text-align:inherit}
.image-trigger img{display:block}
.image-trigger:focus-visible{outline:2px solid var(--brand);outline-offset:-2px}
.editor-preview-cover .image-trigger{width:100%;height:100%;min-height:0}
.rotation-stage{position:relative;height:min(64vh,720px);container-type:size;overflow:hidden;background:var(--soft);border-radius:8px}
.media-preview.expanded .rotation-stage img{position:absolute;inset:50% auto auto 50%;translate:-50% -50%;width:100cqw;height:100cqh;max-width:none;max-height:none}
.media-preview.expanded .rotation-stage img.sideways{width:100cqh;height:100cqw}
.rotation-actions{display:flex;justify-content:center;gap:8px;flex-wrap:wrap;margin-top:12px}
.rotation-actions .el-button{margin:0}
</style>

