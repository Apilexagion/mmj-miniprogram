<script setup>
import {computed} from 'vue';
import {session,roleNames} from '../state/session.js';
import AdminLayout from '../layouts/AdminLayout.vue';
const contentLinks=[
 {name:'设计方案',to:{name:'plans'},description:'维护方案介绍、封面、图片和关联材料。'},
 {name:'装修案例',to:{name:'cases'},description:'整理装修案例及其展示媒体。'},
 {name:'材料管理',to:{name:'materials'},description:'查找和维护装修材料。'},
];
const operationLinks=[
 {name:'客户管理',to:{name:'accounts'},description:'查看客户及账号状态，维护方案查看权限。'},
 {name:'首页轮播与推荐',to:{name:'home-management'},description:'维护小程序首页显示的内容。'},
 {name:'操作日志',to:{name:'audit-logs'},description:'核对后台操作记录。'},
];
const quickLinks=computed(()=>{
 const role=session.user?.role;
 if(role==='designer')return [{name:'设计方案',to:{name:'plans'},description:'上传效果图和视频，直接发布自己的作品。'}];
 if(role==='employee')return contentLinks;
 if(role==='super_admin')return [...contentLinks,...operationLinks];
 return role==='admin'?[...contentLinks,...operationLinks]:[];
});
</script>
<template>
 <AdminLayout>
  <div class="page-title">
   <div><h1>美美佳工作台</h1><p class="page-subtitle">{{session.user?.displayName||session.user?.loginName}} · {{roleNames[session.user?.role]}}</p></div>
  </div>
  <section aria-labelledby="quick-links-heading">
   <h2 id="quick-links-heading">常用入口</h2>
   <div class="quick-links">
    <RouterLink v-for="link in quickLinks" :key="link.name" :to="link.to" class="quick-link">
     <strong>{{link.name}}</strong><span>{{link.description}}</span>
    </RouterLink>
   </div>
  </section>
 </AdminLayout>
</template>
<style scoped>
.quick-links{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:16px}
.quick-link{display:grid;gap:8px;padding:18px;background:white;border:1px solid var(--line);border-radius:12px;color:inherit;text-decoration:none}
.quick-link:is(:hover,:focus-visible){border-color:var(--brand);outline-color:var(--brand)}
.quick-link strong{color:var(--brand)}
.quick-link span{font-size:13px;color:var(--sub)}
</style>
