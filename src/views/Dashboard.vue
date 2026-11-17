<script setup>
import {session,roleNames} from '../state/session.js';
import AdminLayout from '../layouts/AdminLayout.vue';
</script>
<template><AdminLayout><p class="eyebrow">安全会话 · 开发测试环境</p><h1>欢迎回到美美佳</h1><p class="muted">账号：{{session.user?.loginName}}　角色：{{roleNames[session.user?.role]}}</p><el-card><h2>后台基础工程已就绪</h2><p>当前登录状态已由服务端确认。刷新页面将重新校验会话。</p><p>版本 0.1.0 · 本轮开放登录、本人改密和退出。业务菜单将在后续任务逐项开放。</p></el-card><el-alert title="当前没有统计接口，不展示模拟商品、客户或经营数据。" type="info" :closable="false"/></AdminLayout></template>
