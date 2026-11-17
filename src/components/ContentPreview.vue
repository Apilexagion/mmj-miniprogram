<script setup>
import {computed,ref} from 'vue';
import MediaPreview from './MediaPreview.vue';
import {mediaURL,businessPreviewURL} from '../utils/media-values.js';
import {stateNames} from '../utils/material-values.js';
const props=defineProps({title:String,description:String,type:String,content:Object,items:{type:Array,default:()=>[]},coverId:{type:String,default:null},tags:{type:Array,default:()=>[]},category:String,brand:String,dirty:Boolean,relationCount:{type:Number,default:null}});
const expanded=ref(false);
const label=computed(()=>({materials:'材料',plans:'设计方案',cases:'装修案例'})[props.type]||'内容');
const cover=computed(()=>props.items.find(x=>x.id===props.coverId&&x.kind==='image'));
const url=item=>businessPreviewURL(item);
</script>
<template>
<section class="editor-panel editor-preview-sticky">
 <div class="section-heading"><h2>小程序内容预览</h2><el-tag size="small" type="info">{{dirty?'含未保存输入':'已读取内容'}}</el-tag></div>
 <div class="editor-preview-cover"><MediaPreview v-if="cover" :media="cover" :url="url(cover)"/><div v-else class="preview-empty"><span aria-hidden="true">▧</span><p>尚未设置封面</p></div></div>
 <h3 class="editor-preview-title">{{title?.trim()||'请填写内容名称'}}</h3><p class="preview-description">{{description||'尚未填写内容说明'}}</p>
 <div class="preview-tags"><span v-for="tag in tags" :key="tag.id" class="content-chip">{{tag.name}}</span><span v-if="!tags.length" class="muted small">未选择标签</span></div>
 <dl class="editor-summary"><div><dt>内容类型</dt><dd>{{label}}</dd></div><div><dt>可见状态</dt><dd>{{content?stateNames[content.state]:'尚未创建'}}</dd></div><div v-if="category"><dt>分类</dt><dd>{{category}}</dd></div><div v-if="brand"><dt>品牌</dt><dd>{{brand}}</dd></div><div><dt>图片 / 视频</dt><dd>{{items.filter(x=>x.kind==='image').length}} / {{items.filter(x=>x.kind==='video').length}}</dd></div><div v-if="relationCount!==null"><dt>关联材料</dt><dd>{{relationCount}}项（服务器已确认）</dd></div></dl>
 <p class="editor-slim-note">按当前表单和媒体集合展示，预览不会提交保存。{{content?'仅正常状态内容可公开读取。':'先保存基本信息取得真实ID，再维护媒体。'}}</p>
 <el-button class="wide" @click="expanded=true">预览详情</el-button>
 <el-dialog v-model="expanded" title="内容详情预览" width="760px" destroy-on-close append-to-body>
  <h2>{{title?.trim()||'未填写标题'}}</h2><div class="preview-tags"><span v-for="tag in tags" :key="tag.id" class="content-chip">{{tag.name}}</span></div><p class="preview-full-description">{{description||'暂无内容说明'}}</p>
  <div v-for="item in items" :key="item.id" class="detail-media-preview"><MediaPreview :media="item" :url="url(item)"/></div><p v-if="!items.length" class="editor-empty-media">暂无图片或视频</p>
  <template #footer><el-button @click="expanded=false">关闭预览</el-button></template>
 </el-dialog>
</section>
</template>
