import {createRouter,createWebHistory} from 'vue-router';
import {session,restore} from '../state/session.js';
const Login=()=>import('../views/Login.vue');
const ChangePassword=()=>import('../views/ChangePassword.vue');
const Dashboard=()=>import('../views/Dashboard.vue');
const MaterialList=()=>import('../views/materials/MaterialList.vue');
const MaterialForm=()=>import('../views/materials/MaterialForm.vue');
const MaterialParameterSettings=()=>import('../views/materials/MaterialParameterSettings.vue');
const MaterialCategories=()=>import('../views/materials/MaterialCategories.vue');
const DictionaryList=()=>import('../views/dictionaries/DictionaryList.vue');
const ContentList=()=>import('../views/designs/ContentList.vue');
const DesignPlans=()=>import('../views/designs/DesignPlans.vue');
const ContentForm=()=>import('../views/designs/ContentForm.vue');
const MediaList=()=>import('../views/media/MediaList.vue');
const HomeManagement=()=>import('../views/home/HomeManagement.vue');
const AccountList=()=>import('../views/accounts/AccountList.vue');
const AuditLogList=()=>import('../views/audit/AuditLogList.vue');
const DesignWorkList=()=>import('../views/design-work/DesignWorkList.vue');
const DesignWorkForm=()=>import('../views/design-work/DesignWorkForm.vue');
const DesignReview=()=>import('../views/design-work/DesignReview.vue');
const WatermarkSettings=()=>import('../views/watermark/WatermarkSettings.vue');
const EsaCache=()=>import('../views/esa/EsaCache.vue');
export const router=createRouter({history:createWebHistory('/admin/'),routes:[{path:'/login',name:'login',component:Login},{path:'/change-password',name:'password',component:ChangePassword},{path:'/',name:'dashboard',component:Dashboard},
 {path:'/materials',name:'materials',component:MaterialList},{path:'/materials/new',name:'material-new',component:MaterialForm},{path:'/materials/:id/edit',name:'material-edit',component:MaterialForm},
 {path:'/material-parameter-settings',name:'material-parameter-settings',component:MaterialParameterSettings,meta:{adminOnly:true}},
 {path:'/material-categories',name:'material-categories',component:MaterialCategories},
 ...['plans','cases'].flatMap(contentType=>[{path:'/'+contentType,name:contentType,component:contentType==='plans'?DesignPlans:ContentList,meta:{contentType,...(contentType==='plans'?{work:true}:{})}},{path:'/'+contentType+'/new',name:contentType+'-new',component:ContentForm,meta:{contentType}},{path:'/'+contentType+'/:id/edit',name:contentType+'-edit',component:ContentForm,meta:{contentType}}]),
 ...['categories','brands','tags'].map(dictionary=>({path:'/dictionaries/'+dictionary,name:'dictionary-'+dictionary,component:DictionaryList,meta:{dictionary}})),
 {path:'/media',name:'media',component:MediaList},{path:'/home-management',name:'home-management',component:HomeManagement,meta:{adminOnly:true}},
 {path:'/accounts',name:'accounts',component:AccountList,meta:{adminOnly:true}},{path:'/audit-logs',name:'audit-logs',component:AuditLogList,meta:{adminOnly:true}},
 {path:'/watermark-settings',name:'watermark-settings',component:WatermarkSettings,meta:{superAdminOnly:true}},
 {path:'/esa-cache',name:'esa-cache',component:EsaCache,meta:{superAdminOnly:true}},
 {path:'/design-work',name:'design-work',redirect:{name:'plans',query:{section:'works'}}},
 {path:'/plans/works/new',alias:'/design-work/new',name:'design-work-new',component:DesignWorkForm,meta:{work:true}},
 {path:'/plans/works/drafts/:id',alias:'/design-work/drafts/:id',name:'design-work-edit',component:DesignWorkForm,meta:{work:true}},
 {path:'/plans/works/records/:id',alias:'/design-work/submissions/:id',name:'design-review',component:DesignReview,meta:{work:true}},
 {path:'/:pathMatch(.*)*',redirect:'/'}]});
router.beforeEach(async(to,from)=>{
 // 已确认的强制改密跳转不再发起恢复请求，避免与App中的改密监听相互取消、循环跳转。
 // 刷新仍从unknown状态读取服务端会话；改密及退出本身继续由服务端验证Cookie和CSRF。
 // 同页面筛选/分页只改变query，不卸载正在工作的列表。业务GET仍由服务端逐次鉴权。
 const confirmed=session.status==='authenticated';
 if(!(confirmed&&((to.name==='password'&&session.user.mustChangePassword)||(to.path===from.path&&!session.user.mustChangePassword))))await restore();
 if(session.status!=='authenticated')return to.name==='login'?true:{name:'login'};
 if(session.user.mustChangePassword)return to.name==='password'?true:{name:'password'};
 if(to.name==='login')return{name:'dashboard'};
 if(session.user.role==='designer'){
  if(to.name==='plans-new')return{name:'design-work-new'};
  if(to.name==='plans-edit'&&to.query.view!=='1')return{name:'plans-edit',params:to.params,query:{view:'1'}};
  if(!['dashboard','password','plans-edit'].includes(to.name)&&!to.meta.work)return{name:'plans'};
 }
 if(to.meta.work&&to.name!=='plans'&&!['designer','admin','super_admin'].includes(session.user.role))return{name:'dashboard'};
 if(to.meta.adminOnly&&!['admin','super_admin'].includes(session.user.role))return{name:'dashboard'};
 if(to.meta.superAdminOnly&&session.user.role!=='super_admin')return{name:'dashboard'};
 return true;
});
