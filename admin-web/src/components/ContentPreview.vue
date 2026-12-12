<script setup>
import {computed,ref} from 'vue';
import MediaPreview from './MediaPreview.vue';
import MediaPreviewDialog from './MediaPreviewDialog.vue';
import {businessPreviewURL} from '../utils/media-values.js';
import {stateNames} from '../utils/material-values.js';
import {planCustomerVisibility} from '../utils/design-values.js';
import {displayDesignerName} from '../utils/designer-name.js';
const props=defineProps({title:String,description:String,type:String,content:Object,items:{type:Array,default:()=>[]},coverId:{type:String,default:null},tags:{type:Array,default:()=>[]},parameters:{type:Array,default:()=>[]},category:String,brand:String,dirty:Boolean,relationCount:{type:Number,default:null}});
const expanded=ref(false),previewImage=ref(null);
const label=computed(()=>({materials:'材料',plans:'设计方案',cases:'装修案例'})[props.type]||'内容');
const cover=computed(()=>props.items.find(x=>x.id===props.coverId&&x.kind==='image'));
const visibility=computed(()=>props.type==='plans'?planCustomerVisibility(props.content):null);
const designerName=computed(()=>props.type==='plans'?displayDesignerName(props.content?.designerName):'');
const url=item=>businessPreviewURL(item);
</script>
<template>
<section class="editor-panel editor-preview-sticky">
 <div class="section-heading"><h2>小程序内容预览</h2><el-tag size="small" type="info">{{dirty?'含未保存输入':'已读取内容'}}</el-tag></div>
 <div class="editor-preview-cover"><MediaPreview v-if="cover" :media="cover" :url="url(cover)" :openable="type==='plans'" @open-image="previewImage=cover"/><div v-else class="preview-empty"><span aria-hidden="true">▧</span><p>尚未设置封面</p></div></div>
 <h3 class="editor-preview-title">{{title?.trim()||'请填写内容名称'}}</h3><p v-if="designerName" class="designer-credit">设计师 · {{designerName}}</p><p class="preview-description">{{description||'尚未填写内容说明'}}</p>
 <div class="preview-tags"><span v-for="tag in tags" :key="tag.id" class="content-chip">{{tag.name}}</span><span v-if="!tags.length" class="muted small">未选择标签</span></div>
 <dl v-if="type==='materials'&&parameters.length" class="parameter-preview"><div v-for="field in parameters" :key="field.key"><dt>{{field.label}}</dt><dd>{{field.value}}<template v-if="field.unit"> {{field.unit}}</template></dd></div></dl>
 <dl class="editor-summary"><div><dt>内容类型</dt><dd>{{label}}</dd></div><div><dt>{{visibility?'当前客户可见性':'可见状态'}}</dt><dd>{{visibility?.label||(content?stateNames[content.state]:'尚未创建')}}</dd></div><div v-if="category"><dt>分类</dt><dd>{{category}}</dd></div><div v-if="brand"><dt>品牌</dt><dd>{{brand}}</dd></div><div><dt>图片 / 视频</dt><dd>{{items.filter(x=>x.kind==='image').length}} / {{items.filter(x=>x.kind==='video').length}}</dd></div><div v-if="relationCount!==null"><dt>关联材料</dt><dd>{{relationCount}}项（服务器已确认）</dd></div></dl>
 <p class="editor-slim-note">预览使用当前表单。{{visibility?.reason||(content?'仅正常状态内容可公开读取。':'文字、媒体与封面将在页面保存时一并提交。')}}</p>
 <el-button class="wide" @click="expanded=true">预览详情</el-button>
 <el-dialog v-model="expanded" title="内容详情预览" width="760px" destroy-on-close append-to-body>
  <h2>{{title?.trim()||'未填写标题'}}</h2><p v-if="designerName" class="designer-credit">设计师 · {{designerName}}</p><div class="preview-tags"><span v-for="tag in tags" :key="tag.id" class="content-chip">{{tag.name}}</span></div><p class="preview-full-description">{{description||'暂无内容说明'}}</p>
  <dl v-if="type==='materials'&&parameters.length" class="parameter-preview"><div v-for="field in parameters" :key="field.key"><dt>{{field.label}}</dt><dd>{{field.value}}<template v-if="field.unit"> {{field.unit}}</template></dd></div></dl>
  <div v-for="item in items" :key="item.id" class="detail-media-preview"><MediaPreview :media="item" :url="url(item)" :openable="type==='plans'" @open-image="previewImage=item"/></div><p v-if="!items.length" class="editor-empty-media">暂无图片或视频</p>
  <template #footer><el-button @click="expanded=false">关闭预览</el-button></template>
 </el-dialog>
 <MediaPreviewDialog :media="previewImage" rotate-images @close="previewImage=null"/>
</section>
</template>
<style scoped>.designer-credit{margin:4px 0 8px;font-size:11px;font-weight:400;line-height:1.6;color:var(--sub);max-width:100%;overflow-wrap:anywhere}.parameter-preview>div{display:grid;grid-template-columns:minmax(70px,1fr) minmax(0,2fr);gap:12px;padding:8px 0;border-bottom:1px solid var(--line);font-size:12px}.parameter-preview dt{color:var(--sub);overflow-wrap:anywhere}.parameter-preview dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}</style>
