<script setup>
defineProps({title:String,subtitle:String,dirty:Boolean,busy:Boolean,readOnly:Boolean,conflicted:Boolean});
</script>
<template>
<section class="content-workbench">
 <div class="editor-toolbar">
  <div class="editor-heading"><span class="eyebrow">内容编辑工作台</span><h1>{{title}}</h1><p>{{subtitle}}</p></div>
  <div class="editor-top-actions"><span class="save-indicator" :class="{dirty,conflicted}" role="status">{{busy?'正在处理，请稍候':conflicted?'需核对服务器版本':readOnly?'只读查看':dirty?'有未保存修改':'当前无未保存修改'}}</span><slot name="actions"/></div>
 </div>
 <slot name="feedback"/>
 <div class="editor-grid"><div class="editor-column editor-main"><slot/><slot name="media"/><slot name="related"/></div><div class="editor-column editor-side"><slot name="preview"/></div></div>
</section>
</template>
