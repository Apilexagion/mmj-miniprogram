<script setup>
import {ref,computed} from 'vue';
import {useRouter,useRoute} from 'vue-router';
import {session,signOut,menus,roleNames} from '../state/session.js';
const router=useRouter(),route=useRoute(),error=ref('');
const activeMenus=computed(()=>session.user?.role==='designer'?[{name:'设计方案',path:'/plans',group:'内容运营'}]:[{name:'材料管理',path:'/materials',group:'内容运营'},{name:'设计方案',path:'/plans',group:'内容运营'},{name:'装修案例',path:'/cases',group:'内容运营'},{name:'材料分类',path:'/material-categories',group:'资源与字典'},{name:'标签',path:'/dictionaries/tags',group:'资源与字典'},{name:'媒体管理',path:'/media',group:'资源与字典'},...(['admin','super_admin'].includes(session.user?.role)?[{name:'小程序展示字段',path:'/material-parameter-settings',group:'运营管理'},{name:'首页轮播与推荐',path:'/home-management',group:'运营管理'},{name:'客户管理',path:'/accounts',group:'运营管理'},{name:'操作日志',path:'/audit-logs',group:'运营管理'}]:[]),...(session.user?.role==='super_admin'?[{name:'水印设置',path:'/watermark-settings',group:'运营管理'},{name:'ESA缓存管理',path:'/esa-cache',group:'运营管理'}]:[])]);
const selected=computed(()=>route.meta?.work?'/plans':activeMenus.value.find(x=>route.path===x.path||route.path.startsWith(x.path+'/'))?.path||'/');
const pageName=computed(()=>activeMenus.value.find(x=>x.path===selected.value)?.name||'工作台');
const future=computed(()=>menus(session.user?.role).filter(x=>!['我的作品','材料','设计方案','装修案例','分类、品牌和标签','归档恢复','媒体管理','首页轮播与推荐','客户与员工','管理员账号与角色','操作日志','水印设置','ESA缓存管理'].includes(x)));
async function logout(){try{await signOut();await router.replace('/login');}catch(e){error.value=e.message;await router.replace({name:'login',query:{notice:'logout-unconfirmed'}});}}
</script>
<template>
<div class="admin-layout">
 <aside class="admin-sidebar">
  <div class="brand"><span class="brand-symbol" aria-hidden="true">美</span><div><strong>美美佳</strong><small>内容管理工作台</small></div></div>
  <el-menu :default-active="selected" class="primary-menu"><el-menu-item index="/" @click="router.push('/')"><span class="nav-symbol">⌂</span>工作台</el-menu-item>
   <template v-for="group in ['内容运营','资源与字典','运营管理']" :key="group"><div v-if="activeMenus.some(x=>x.group===group)" class="nav-group-label">{{group}}</div><el-menu-item v-for="(item,index) in activeMenus.filter(x=>x.group===group)" :key="item.path" :index="item.path" @click="router.push(item.path)"><span class="nav-symbol" aria-hidden="true">{{String(index+1).padStart(2,'0')}}</span>{{item.name}}</el-menu-item></template>
   <el-menu-item v-for="(name,index) in future" :key="name" :index="'future-'+index" disabled>{{name}} · 后续实现</el-menu-item>
  </el-menu>
  <div class="sidebar-footer"><div class="sidebar-profile"><span class="profile-initial" aria-hidden="true">{{(session.user?.displayName||'美').slice(0,1)}}</span><div><strong>{{session.user?.displayName||session.user?.loginName}}</strong><small>{{roleNames[session.user?.role]}}</small></div></div><p class="aside-note">权限由服务端逐项校验</p></div>
 </aside>
 <div class="workspace"><header class="workspace-topbar"><div class="breadcrumb">内容管理 <span>/</span> <strong>{{pageName}}</strong></div><div class="header-actions"><span class="timezone-note">北京时间 · Asia/Shanghai</span><el-tag size="small">{{roleNames[session.user?.role]}}</el-tag><el-button @click="router.push('/change-password')">修改本人密码</el-button><el-button :loading="session.busy" @click="logout">退出登录</el-button></div></header><main><el-alert v-if="error" :title="error" type="error" :closable="false"/><slot/></main></div>
</div>
</template>
