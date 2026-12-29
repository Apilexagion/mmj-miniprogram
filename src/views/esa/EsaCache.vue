<script setup>
import {computed,reactive,ref,watch,onMounted,onBeforeUnmount} from 'vue';
import {onBeforeRouteLeave} from 'vue-router';
import {ElMessageBox} from 'element-plus';
import AdminLayout from '../../layouts/AdminLayout.vue';
import ListPagination from '../../components/ListPagination.vue';
import {session,identityRevision} from '../../state/session.js';
import {usePageRequest} from '../../utils/page-request.js';
import {beijingTime} from '../../utils/display-time.js';
import {listDesigns} from '../../api/designs.js';
import {getEsaSettings,saveEsaSettings,testEsaConnection,cancelEsaPublicMutation,listEsaResources,exportEsaResources,createEsaJob,listEsaJobs,getEsaJob,retryEsaJob,pauseEsaJob,resumeEsaJob} from '../../api/esa.js';
import {defaultEsaForm,esaSettingsDTO,esaSettingsBody,esaCapabilities,esaPageDTO,esaResourceDTO,esaJobDTO,esaJobBody,esaOperationId,esaStateNames,esaScopeNames,esaVariantNames,esaLibraryOwnerNames} from '../../utils/esa-values.js';
import {useFlash} from '../../utils/use-flash.js';

const settingsRequest=usePageRequest(),resourceRequest=usePageRequest(),jobsRequest=usePageRequest(),detailRequest=usePageRequest(),planRequest=usePageRequest();
const tab=ref('resources'),snapshot=ref(null),form=reactive(defaultEsaForm()),ready=ref(false),settingsBlocked=ref(false),busy=ref(''),error=ref(''),notice=ref(''),trace=ref('');
const capabilities=ref(null),resources=ref([]),resourceTotal=ref(0),resourceSummary=ref(null),resourceWarnings=ref([]),resourcePage=ref(1),resourcePageSize=ref(20),resourceFilters=reactive({planId:'',q:''}),selectedResources=ref([]);
const plans=ref([]),planPage=ref(1),planTotal=ref(0),planSearch=ref('');
const jobs=ref([]),jobsTotal=ref(0),jobsPage=ref(1),jobsPageSize=ref(20),lastJobsRead=ref(null);
const detailOpen=ref(false),detail=ref(null),detailId=ref(''),detailPage=ref(1),detailPageSize=ref(20),lastDetailRead=ref(null);
const exportOpen=ref(false),exportValue=ref(null),pendingOperation=ref(null),pendingChecked=ref(false),pollError=ref('');
let alive=true,pollTimer,exportUrl;
const authorized=computed(()=>session.status==='authenticated'&&session.user?.role==='super_admin');
const configKeys=['siteId','domain','autoPreload','workerEnabled','publicMutationGuardEnabled','preloadPaused','preloadConcurrency','preloadIntervalSeconds','publicCacheEnabled','publicCacheMediaIds','edgeCacheTtlSeconds','dailyPreloadLimit','dailyPurgeLimit','batchSize','requestsPerMinute','maxAttempts'];
const comparable=value=>Array.isArray(value)?JSON.stringify(value):value||null;
const dirty=computed(()=>{if(!snapshot.value)return false;return Boolean(form.accessKeyId||form.accessKeySecret||configKeys.some(key=>comparable(form[key])!==comparable(snapshot.value[key])));});
const publicCacheMediaIdsText=computed({get:()=>form.publicCacheMediaIds.join(', '),set:value=>{form.publicCacheMediaIds=value.trim()?value.trim().split(/[,，\s]+/).filter(Boolean):[];}});
const edgeCacheTtlDays=computed(()=>Number.isSafeInteger(form.edgeCacheTtlSeconds)?Number((form.edgeCacheTtlSeconds/86400).toFixed(4)).toString():'未填写');
const unavailable=computed(()=>!authorized.value||Boolean(busy.value));
const settingsUnavailable=computed(()=>unavailable.value||!ready.value||settingsBlocked.value);
const currentSite=computed(()=>capabilities.value?.sites.find(site=>site.id===snapshot.value?.siteId));
const siteOptions=computed(()=>{
 const values=[...(capabilities.value?.sites||[])];
 if(form.siteId&&!values.some(site=>site.id===form.siteId))values.unshift({id:form.siteId,name:'当前站点 '+form.siteId});return values;
});
const domainOptions=computed(()=>[...new Set([...(capabilities.value?.domains||[]),...(snapshot.value?.domain?[snapshot.value.domain]:[])])]);
const eligibleResources=computed(()=>resources.value.filter(row=>row.eligible));
const allSelected=computed(()=>eligibleResources.value.length>0&&selectedResources.value.length===eligibleResources.value.length);
const someSelected=computed(()=>selectedResources.value.length>0&&!allSelected.value);
const cacheConfigured=computed(()=>ready.value&&!settingsBlocked.value&&snapshot.value?.configured&&snapshot.value.siteId&&snapshot.value.domain);
const canPreload=computed(()=>cacheConfigured.value&&capabilities.value?.preloadAvailable===true);
const canPurge=computed(()=>cacheConfigured.value&&capabilities.value?.purgeAvailable===true);
const operationsDisabled=computed(()=>unavailable.value||Boolean(pendingOperation.value)||dirty.value);
const exportText=computed(()=>exportValue.value?JSON.stringify(exportValue.value,null,2):'');
const requestError=computed(()=>error.value||settingsRequest.error.value||resourceRequest.error.value||jobsRequest.error.value||planRequest.error.value);
useFlash(requestError,notice);
const requestTrace=computed(()=>trace.value||settingsRequest.requestId.value||resourceRequest.requestId.value||jobsRequest.requestId.value||planRequest.requestId.value);
const stateName=state=>esaStateNames[state]||state||'未确认';
const actionName=action=>action==='purge'?'刷新':'添加缓存（预热）';
const resourceReason=reason=>({PUBLIC_CACHE_DISABLED:'公开共享缓存尚未开启',PUBLIC_CACHE_OUTSIDE_SCOPE:'尚未纳入已启用的公开缓存范围',MEDIA_WATERMARK_DISABLED:'媒体未启用公开水印，不进入公开缓存',MEDIA_FILE_UNAVAILABLE:'源文件不可用或超过公开缓存大小上限',WATERMARK_UNAVAILABLE:'水印快照尚未就绪'}[reason]||reason);
const tagType=state=>state==='succeeded'||state==='completed'?'success':state==='failed'?'danger':['unknown','partial','partial_failed','blocked'].includes(state)?'warning':'info';
const uncertainWrite=error=>['TIMEOUT','NETWORK_ERROR','INVALID_RESPONSE','INVALID_ESA','ESA_WRITE_UNKNOWN'].includes(error.code);
const quota=value=>value===null||value===undefined?'未确认':Number.isSafeInteger(value)?String(value):'未确认';
const monthlyQuota=(value,limit)=>limit===0?'无限制':quota(value);
const current=revision=>alive&&authorized.value&&settingsRequest.isCurrent(revision);
function clearSecrets(){form.accessKeyId='';form.accessKeySecret='';}
function clearFeedback(){error.value='';notice.value='';trace.value='';}
function acceptSettings(result){
 const value=esaSettingsDTO(result);snapshot.value=value;capabilities.value=value.capabilities;
 for(const key of configKeys)form[key]=Array.isArray(value[key])?[...value[key]]:value[key]??'';clearSecrets();ready.value=true;settingsBlocked.value=false;
}
async function loadSettings(){
 if(unavailable.value)return;settingsBlocked.value=true;
 await settingsRequest.run(getEsaSettings,acceptSettings);
}
async function reloadSettings(){
 if(unavailable.value)return;
 if(dirty.value)try{await ElMessageBox.confirm('放弃尚未保存的ESA设置并重新读取？','重新读取设置',{confirmButtonText:'放弃并读取',cancelButtonText:'继续编辑',type:'warning'});}catch{return;}
 clearFeedback();clearSecrets();await loadSettings();
}
async function saveSettings(){
 if(settingsUnavailable.value||!dirty.value)return;let body;
 try{body=esaSettingsBody(form);}catch(e){error.value=e.message;return;}
 const revision=identityRevision();busy.value='save';settingsBlocked.value=true;clearFeedback();stopPolling();
 try{
  const saving=saveEsaSettings(body,snapshot.value.etag);clearSecrets();await saving;
  if(!current(revision))return;const latest=await getEsaSettings();if(!current(revision))return;acceptSettings(latest);
  notice.value='ESA设置已保存。新增或更换站点后，请测试连接并选择该站点的加速域名。';loadResources();
 }catch(e){if(current(revision)){error.value=e.message+'；请重新读取设置核对保存结果，未自动重试。';trace.value=e.requestId||'';}}
 finally{body=null;if(current(revision)){clearSecrets();busy.value='';startPolling();}}
}
async function setPreloadPaused(paused){
 if(settingsUnavailable.value||operationsDisabled.value||!snapshot.value||snapshot.value.preloadPaused===paused)return;
 form.preloadPaused=paused;await saveSettings();
 if(!settingsBlocked.value&&snapshot.value?.preloadPaused===paused)notice.value=paused?'已暂停新预热提交；在途任务继续查询和验收，缓存刷新继续处理。':'已恢复预热队列；将按保存的并发和间隔继续处理，已成功的有效版本自动跳过。';
}
async function testConnection(){
 if(settingsUnavailable.value||dirty.value||!snapshot.value?.configured)return;
 const revision=identityRevision();busy.value='test';clearFeedback();stopPolling();
 try{
  const result=await testEsaConnection();if(!current(revision))return;
  // 测试只使用已保存的服务端密钥；重读配置以取得测试后真实的能力和版本。
  const tested=esaCapabilities(result.data),latest=await getEsaSettings();if(!current(revision))return;
  acceptSettings(latest);if(!capabilities.value)capabilities.value=tested;
  notice.value=snapshot.value.siteId?'连接测试已完成；可用域名、套餐和配额均以服务端实际返回为准。':'连接测试已完成。请选择发现的站点并保存，再次测试以获取该站点的域名与套餐能力。';
 }catch(e){if(current(revision)){error.value=e.message;trace.value=e.requestId||'';}}
 finally{if(current(revision)){busy.value='';startPolling();}}
}
async function cancelPublicMutation(){
 const jobId=snapshot.value?.publicMutation?.jobId;if(unavailable.value||!jobId)return;const revision=identityRevision();
 try{await ElMessageBox.confirm('取消待办仅恢复原业务的公开回源，不提交原修改，也不撤销已排队的缓存刷新。确认取消这次失效准备？','取消公开缓存失效准备',{confirmButtonText:'确认取消失效准备',cancelButtonText:'继续等待',type:'warning'});}catch{return;}
 if(!current(revision)||unavailable.value||snapshot.value?.publicMutation?.jobId!==jobId)return;
 const draft=dirty.value?Object.fromEntries(configKeys.map(key=>[key,Array.isArray(form[key])?[...form[key]]:form[key]])):null;
 busy.value='cancel-mutation';clearFeedback();stopPolling();
 try{
  const result=await cancelEsaPublicMutation(jobId);if(!current(revision))return;
  if(result.data?.cancelled!==true||result.data.jobId!==jobId)throw new Error('失效准备取消结果未确认，请重新读取核对');
  const latest=await getEsaSettings();if(!current(revision))return;acceptSettings(latest);if(draft)for(const key of configKeys)form[key]=draft[key];
  notice.value='已取消失效准备，原业务公开回源已恢复；未提交原修改，已排队刷新仍会继续。';
 }catch(e){if(current(revision)){error.value=e.message+'；未自动重试，请重新读取设置及任务核对。';trace.value=e.requestId||'';}}
 finally{if(current(revision)){busy.value='';startPolling();}}
}
function siteChanged(){form.domain='';form.autoPreload=true;form.publicCacheEnabled=true;}
watch(()=>[form.accessKeyId,form.accessKeySecret],([id,secret])=>{if(id||secret){form.domain='';form.autoPreload=true;form.publicCacheEnabled=true;}},{flush:'sync'});
async function loadResources(){
 if(!authorized.value)return;selectedResources.value=[];resources.value=[];resourceTotal.value=0;resourceSummary.value=null;
 await resourceRequest.run(signal=>listEsaResources({page:resourcePage.value,pageSize:resourcePageSize.value,...resourceFilters},signal),result=>{
  const value=esaPageDTO(result.data,esaResourceDTO),last=Math.max(1,Math.ceil(value.total/resourcePageSize.value));
  if(resourcePage.value>last){resourcePage.value=last;loadResources();return;}resources.value=value.items;resourceTotal.value=value.total;resourceSummary.value=value.summary||null;resourceWarnings.value=value.warnings;
 });
}
function searchResources(){resourcePage.value=1;loadResources();}
function resetResources(){resourceFilters.planId='';resourceFilters.q='';searchResources();}
function selectResource(row,checked){if(!row.eligible||unavailable.value)return;selectedResources.value=checked?[...new Set([...selectedResources.value,row.id])]:selectedResources.value.filter(id=>id!==row.id);}
function selectAllResources(checked){selectedResources.value=checked?eligibleResources.value.map(row=>row.id):[];}
async function loadPlans(reset=false){
 if(!authorized.value)return;if(reset)planPage.value=1;
 if([...planSearch.value].length>100){planRequest.error.value='方案关键词最多100字符';return;}
 await planRequest.run(signal=>listDesigns('plans',{page:planPage.value,pageSize:20,state:'normal',...(planSearch.value.trim()?{q:planSearch.value.trim()}:{})},signal),result=>{
  const value=esaPageDTO(result.data);plans.value=value.items;planTotal.value=value.total;
 });
}
async function loadJobs({poll=false}={}){
 if(!authorized.value||busy.value)return;
 await jobsRequest.run(signal=>listEsaJobs({page:jobsPage.value,pageSize:jobsPageSize.value},signal),result=>{
  const value=esaPageDTO(result.data,esaJobDTO),last=Math.max(1,Math.ceil(value.total/jobsPageSize.value));
  if(jobsPage.value>last){jobsPage.value=last;loadJobs();return;}jobs.value=value.items;jobsTotal.value=value.total;lastJobsRead.value=new Date().toISOString();
  if(pendingOperation.value&&!poll)pendingChecked.value=true;
 });
}
function jobDetailDTO(value){
 const job=esaJobDTO(value);if(!Array.isArray(value.items)||!Array.isArray(value.logs)||!Number.isSafeInteger(value.total)||value.total<0)throw new Error('任务详情响应不完整，请重新读取');
 return {...job,items:value.items,logs:value.logs};
}
async function loadDetail(){
 if(!authorized.value||!detailOpen.value||!detailId.value||busy.value)return;const id=detailId.value;
 await detailRequest.run(signal=>getEsaJob(id,{page:detailPage.value,pageSize:detailPageSize.value},signal),result=>{
  if(detailId.value!==id)return;const value=jobDetailDTO(result.data),last=Math.max(1,Math.ceil(value.total/detailPageSize.value));
  if(detailPage.value>last){detailPage.value=last;loadDetail();return;}detail.value=value;lastDetailRead.value=new Date().toISOString();
 });
}
function openDetail(row){detailRequest.abort();detail.value=null;detailId.value=row.id;detailPage.value=1;detailOpen.value=true;loadDetail();startPolling();}
function closeDetail(){detailRequest.abort();detail.value=null;detailId.value='';}
async function submitJob(action,scope){
 if(operationsDisabled.value||!(action==='preload'?canPreload.value:canPurge.value))return;
 let body;try{body=esaJobBody({action,scope,planId:resourceFilters.planId,resourceIds:selectedResources.value,operationId:esaOperationId()});}catch(e){error.value=e.message;return;}
 const target=scope==='all'?'全部已发布方案的合格公开资源':scope==='incremental'?'服务端判定的新增或变更合格资源':scope==='plan'?'当前指定方案的合格公开资源':`本页勾选的${body.resourceIds.length}个合格资源`;
 const revision=identityRevision();
 try{await ElMessageBox.confirm(`对${target}提交${actionName(action)}任务？URL资格、去重、批次及套餐配额由服务端再次核验。${action==='purge'?'刷新后首次访问可能重新回源。':''}`,'确认'+(action==='purge'?'缓存刷新':actionName(action)),{confirmButtonText:'提交'+actionName(action)+'任务',cancelButtonText:'取消',type:'warning'});}catch{return;}
 if(!current(revision)||operationsDisabled.value)return;
 busy.value='submit';clearFeedback();stopPolling();pendingChecked.value=false;
 pendingOperation.value={kind:'create',operationId:body.operationId,action,scope,createdAt:new Date().toISOString()};
 try{
  const result=await createEsaJob(body);if(!current(revision))return;
  const job=esaJobDTO(result.data);pendingOperation.value=null;notice.value=`任务${job.id}已持久化创建；已提交到云端的资源仍须等待官方结果确认。`;tab.value='jobs';jobsPage.value=1;detailId.value=job.id;detail.value=null;detailPage.value=1;detailOpen.value=true;
 }catch(e){if(current(revision)){
  error.value=e.message;trace.value=e.requestId||'';
  if(uncertainWrite(e)){error.value+='；任务写入结果待核对，已暂停新提交。';}else pendingOperation.value=null;
 }}finally{if(current(revision)){busy.value='';await loadJobs();if(detailOpen.value)await loadDetail();startPolling();}}
}
async function retryJob(row){
 if(operationsDisabled.value||!row.counts.failed)return;const revision=identityRevision();
 try{await ElMessageBox.confirm(`仅重试任务${row.id}中已确认失败且当前仍合格的资源？成功、云端处理中及提交结果未知的资源不会重复提交。`,'重试失败资源',{confirmButtonText:'重试失败资源',cancelButtonText:'取消',type:'warning'});}catch{return;}
 if(!current(revision)||operationsDisabled.value)return;
 const operationId=esaOperationId();busy.value='retry';clearFeedback();stopPolling();pendingChecked.value=false;
 pendingOperation.value={kind:'retry',operationId,jobId:row.id,action:row.action,scope:row.scope,createdAt:new Date().toISOString()};
 try{const result=await retryEsaJob(row.id,operationId);if(!current(revision))return;const job=esaJobDTO(result.data);pendingOperation.value=null;notice.value=`失败重试任务${job.id}已创建，请查看实际处理结果。`;detailId.value=job.id;detailPage.value=1;detailOpen.value=true;detail.value=null;}
 catch(e){if(current(revision)){error.value=e.message;trace.value=e.requestId||'';if(!uncertainWrite(e))pendingOperation.value=null;else error.value+='；重试任务写入结果待核对，已暂停新提交。';}}
 finally{if(current(revision)){busy.value='';await loadJobs();if(detailOpen.value)await loadDetail();startPolling();}}
}
async function setJobPaused(row){
 if(operationsDisabled.value||row.action!=='preload'||row.terminal)return;
 const revision=identityRevision(),paused=!row.paused;busy.value=paused?'pause-job':'resume-job';clearFeedback();stopPolling();
 try{
  const result=await (paused?pauseEsaJob:resumeEsaJob)(row.id);if(!current(revision))return;
  const job=esaJobDTO(result.data);if(job.id!==row.id||job.paused!==paused)throw new Error('任务暂停状态未确认，请重新读取任务详情');
  const latest=await getEsaSettings();if(!current(revision))return;acceptSettings(latest);
  notice.value=paused?'该任务已暂停新预热提交；在途任务继续查询和验收，缓存刷新继续处理。':'该任务已恢复排队；实际提交仍受全局暂停、并发、间隔与配额限制。';
 }catch(e){if(current(revision)){error.value=e.message+'；未自动重试，请刷新任务记录核对状态。';trace.value=e.requestId||'';}}
 finally{if(current(revision)){busy.value='';await loadJobs();if(detailOpen.value)await loadDetail();startPolling();}}
}
async function acknowledgePending(){
 if(!pendingOperation.value||!pendingChecked.value||unavailable.value)return;
 try{await ElMessageBox.confirm('请先按发起时间、操作类型和任务详情核对是否已创建任务。解除保护不会重发原请求；后续按钮将创建新的操作，可能与已存在的任务重复。确认已核对？','确认未知操作结果',{confirmButtonText:'已核对，允许新的操作',cancelButtonText:'继续核对',type:'warning'});}catch{return;}
 pendingOperation.value=null;pendingChecked.value=false;notice.value='已解除本页面的新提交保护。请按任务实际结果决定后续操作。';
}
async function exportResources(){
 if(unavailable.value)return;const revision=identityRevision();busy.value='export';clearFeedback();stopPolling();
 try{
  const result=await exportEsaResources(resourceFilters.planId);if(!current(revision))return;
  if(!result.data||!Array.isArray(result.data.urls)||result.data.urls.some(url=>typeof url!=='string')||typeof result.data.generatedAt!=='string')throw new Error('导出清单响应不完整');
  exportValue.value=result.data;exportOpen.value=true;
 }catch(e){if(current(revision)){error.value=e.message;trace.value=e.requestId||'';}}
 finally{if(current(revision)){busy.value='';startPolling();}}
}
function downloadExport(){
 if(!exportValue.value||!authorized.value)return;revokeExport();
 exportUrl=URL.createObjectURL(new Blob([exportText.value],{type:'application/json;charset=utf-8'}));const anchor=document.createElement('a');anchor.href=exportUrl;anchor.download='ESA公开资源URL清单-'+new Date().toISOString().slice(0,10)+'.json';anchor.click();
}
function revokeExport(){if(exportUrl)URL.revokeObjectURL(exportUrl);exportUrl=null;}
function closeExport(){exportValue.value=null;revokeExport();}
function stopPolling(){clearTimeout(pollTimer);pollTimer=undefined;}
function startPolling(){
 stopPolling();if(!alive||!authorized.value||document.visibilityState==='hidden')return;
 pollTimer=setTimeout(async()=>{
  if(!alive||!authorized.value||document.visibilityState==='hidden')return;
  if(!busy.value){if(tab.value==='jobs')await loadJobs({poll:true});if(detailOpen.value)await loadDetail();pollError.value=jobsRequest.error.value||detailRequest.error.value||'';}
  startPolling();
 },5000);
}
function visibilityChanged(){if(document.visibilityState==='hidden'){stopPolling();jobsRequest.abort();detailRequest.abort();}else{if(!busy.value){if(tab.value==='jobs')loadJobs({poll:true});if(detailOpen.value)loadDetail();}startPolling();}}
watch(tab,value=>{if(value==='jobs')loadJobs();startPolling();});
watch(()=>[session.status,session.user?.id,session.user?.role],()=>{
 stopPolling();for(const task of [settingsRequest,resourceRequest,jobsRequest,detailRequest,planRequest])task.abort();
 clearSecrets();busy.value='';pendingOperation.value=null;pendingChecked.value=false;exportOpen.value=false;closeExport();detailOpen.value=false;closeDetail();
 if(!authorized.value){ready.value=false;snapshot.value=null;capabilities.value=null;resources.value=[];selectedResources.value=[];jobs.value=[];plans.value=[];resourceTotal.value=0;jobsTotal.value=0;return;}
 loadSettings();loadResources();loadPlans();loadJobs();startPolling();
});
async function canLeave(){
 if(busy.value)return false;
 if(dirty.value||pendingOperation.value)try{await ElMessageBox.confirm(pendingOperation.value?'存在提交结果尚未核对的操作。离开后本页保护标识会清除，请记住发起时间并在任务记录中核对。确认离开？':'放弃尚未保存的ESA设置？','离开ESA缓存管理',{confirmButtonText:'确认离开',cancelButtonText:'留在本页',type:'warning'});}catch{return false;}
 return true;
}
onBeforeRouteLeave(canLeave);
function beforeUnload(event){if(dirty.value||busy.value||pendingOperation.value){event.preventDefault();event.returnValue='';}}
onMounted(()=>{document.addEventListener('visibilitychange',visibilityChanged);window.addEventListener('beforeunload',beforeUnload);startPolling();});
onBeforeUnmount(()=>{alive=false;stopPolling();clearSecrets();closeExport();document.removeEventListener('visibilitychange',visibilityChanged);window.removeEventListener('beforeunload',beforeUnload);});
if(authorized.value){loadSettings();loadResources();loadPlans();loadJobs();}
</script>

<template><AdminLayout>
 <div class="page-title"><div><h1>ESA 缓存管理</h1><p class="page-subtitle">管理公开静态资源的添加缓存（预热）、刷新与实际任务进度。</p></div><el-tag type="info">仅超级管理员</el-tag></div>
 <el-alert title="默认自动缓存设计方案的匿名公开内容（原图、缩略图与封面，含已有及新增），边缘缓存一年；材料、案例、首页图片不缓存。带身份、后台预览、未启用公开水印或无资格的资源始终私有。任务提交成功不代表已缓存或提速。" type="info" :closable="false" show-icon/>
 <section v-if="snapshot?.publicMutation" class="esa-uncertain" role="alert"><h2>公开缓存失效准备尚未结束</h2><p>相关业务修改尚未保存，公开图片暂不重新回源填充。请查看刷新任务；全部成功后，回原编辑页面用保留的草稿重新保存，系统会再次校验业务版本及权限，不会自动提交修改。</p><p class="trace">失效任务：{{snapshot.publicMutation.jobId}} · 建立于{{beijingTime(snapshot.publicMutation.createdAt)}}</p><div class="row-actions"><el-button :disabled="unavailable" @click="openDetail({id:snapshot.publicMutation.jobId})">查看失效任务</el-button><el-button :disabled="unavailable" :loading="busy==='cancel-mutation'" @click="cancelPublicMutation">取消失效准备</el-button></div></section>
 <section v-if="pendingOperation" class="esa-uncertain" role="alert"><h2>操作结果待核对</h2><p>{{beijingTime(pendingOperation.createdAt)}} 发起的{{esaScopeNames[pendingOperation.scope]}}{{actionName(pendingOperation.action)}}请求尚未确认，已暂停本页新提交。</p><p class="trace">操作标识：{{pendingOperation.operationId}}</p><div class="row-actions"><el-button :disabled="unavailable" @click="tab='jobs';loadJobs()">核对任务列表</el-button><el-button :disabled="unavailable||!pendingChecked" @click="acknowledgePending">已核对，允许新的操作</el-button></div></section>
 <el-tabs v-model="tab" class="esa-tabs">
  <el-tab-pane label="资源与操作" name="resources">
   <section class="editor-panel esa-summary-panel"><div class="section-heading"><h2>自动提取的资源</h2><el-button :disabled="unavailable" :loading="resourceRequest.loading.value" @click="loadResources">重新提取清单</el-button></div>
    <p class="panel-description">仅根据公开设计方案的当前公开状态、媒体关系与站点域名生成方案公开内容URL；材料、案例、首页图片及视频不纳入。草稿、私有资源与鉴权接口不会作为合格资源提交。方案缩略图与封面URL不随内容版本变化，编辑方案内容不会令全部缩略图重新失效。</p>
    <div class="esa-stat-grid"><div><span>清单总数</span><strong>{{resourceSummary?.total??resourceTotal}}</strong></div><div><span>新增或变更</span><strong>{{resourceSummary?.changed??'未确认'}}</strong></div><div><span>本页合格资源</span><strong>{{eligibleResources.length}}</strong></div><div><span>本页已选</span><strong>{{selectedResources.length}}</strong></div></div>
    <p class="muted small">当前站点：{{snapshot?.siteId||'未选择'}} · 域名：{{snapshot?.domain||'未选择'}} · 队列工作器：{{snapshot?(snapshot.workerEnabled?'开启':'暂停'):'未读取'}} · 自动预热（新增及变化资源）：{{snapshot?(snapshot.autoPreload?'开启':'关闭'):'未读取'}}</p>
    <div v-if="snapshot" class="esa-queue-controls"><span>预热队列：{{snapshot.preloadPaused?'已暂停新提交':'运行'}} · 每批1个URL · 同站点最多{{snapshot.preloadConcurrency}}项在途 · 间隔{{snapshot.preloadIntervalSeconds}}秒</span><el-button :disabled="settingsUnavailable||operationsDisabled" :loading="busy==='save'" @click="setPreloadPaused(!snapshot.preloadPaused)">{{snapshot.preloadPaused?'继续全部预热':'暂停全部预热'}}</el-button></div>
    <el-alert v-if="snapshot?.preloadPaused" title="预热已暂停新提交，排队任务已保留；在途任务继续查询和完整缓存验收，缓存刷新及权限撤回失效任务继续处理。" type="info" :closable="false"/>
    <el-alert v-if="!cacheConfigured" title="请先在接入配置中保存密钥、选择站点与加速域名并完成连接测试。" type="info" :closable="false"/>
    <el-alert v-else-if="!canPreload" title="当前套餐、分层缓存模式或站点状态尚未确认支持添加缓存（预热），添加缓存按钮已停用。请检查连接测试结果。" type="warning" :closable="false"/>
    <el-alert v-if="snapshot&&!snapshot.workerEnabled" title="队列工作器已暂停：缓存刷新和预热均暂停执行。新建任务会持久化排队，恢复工作器后才会处理。" type="warning" :closable="false"/>
    <p v-if="dirty" class="field-error">接入配置有未保存修改，请先保存或重新读取，再提交缓存任务。</p>
    <div class="esa-action-block"><div><strong>全站任务</strong><span class="muted small">一键加入持久队列，逐个预热并验证；已成功且版本有效的资源自动跳过</span></div><div class="row-actions"><el-button type="primary" :disabled="operationsDisabled||!canPreload" :loading="busy==='submit'" @click="submitJob('preload','all')">全量添加缓存（预热）</el-button><el-button :disabled="operationsDisabled||!canPreload" @click="submitJob('preload','incremental')">增量添加缓存（预热）</el-button><el-button :disabled="operationsDisabled||!canPurge" @click="submitJob('purge','all')">全量刷新缓存</el-button></div></div>
   </section>
   <el-form class="filter-bar esa-resource-filters" label-position="top" @submit.prevent="searchResources">
    <el-form-item label="已发布方案"><el-select v-model="resourceFilters.planId" aria-label="筛选已发布方案" placeholder="全部已发布方案" filterable clearable :disabled="unavailable" @change="searchResources"><el-option v-if="resourceFilters.planId&&!plans.some(plan=>plan.id===resourceFilters.planId)" :key="resourceFilters.planId" :value="resourceFilters.planId" :label="'已选择方案 '+resourceFilters.planId"/><el-option v-for="plan in plans" :key="plan.id" :label="plan.title+'（'+plan.id+'）'" :value="plan.id"/></el-select></el-form-item>
    <el-form-item label="资源关键词"><el-input v-model="resourceFilters.q" aria-label="资源关键词" maxlength="100" placeholder="资源URL或方案标题" clearable :disabled="unavailable"/></el-form-item>
    <div class="filter-actions"><el-button native-type="submit" :disabled="unavailable" :loading="resourceRequest.loading.value">查询资源</el-button><el-button :disabled="unavailable" @click="resetResources">清除筛选</el-button><el-button :disabled="unavailable" :loading="busy==='export'" @click="exportResources">导出{{resourceFilters.planId?'该方案':'全量'}}URL清单</el-button></div>
   </el-form>
   <details class="esa-plan-discovery"><summary>查找其他已发布方案（已读取 {{plans.length}} / {{planTotal}} 条）</summary><div class="esa-plan-search"><el-input v-model="planSearch" aria-label="查找方案关键词" maxlength="100" placeholder="方案标题关键词" :disabled="unavailable" @keyup.enter="loadPlans(true)"/><el-button :disabled="unavailable" :loading="planRequest.loading.value" @click="loadPlans(true)">查找方案</el-button><el-button :disabled="unavailable||planPage<=1" @click="planPage--;loadPlans()">上一页</el-button><span class="muted small">第{{planPage}}页</span><el-button :disabled="unavailable||planPage*20>=planTotal" @click="planPage++;loadPlans()">下一页</el-button></div><p class="muted small">查找结果更新上方方案选择框；仅选择该框中的方案才改变资源筛选。</p></details>
   <div v-if="resourceFilters.planId" class="esa-plan-actions"><strong>当前方案 {{resourceFilters.planId}}</strong><el-button :disabled="operationsDisabled||!canPreload" @click="submitJob('preload','plan')">为该方案添加缓存（预热）</el-button><el-button :disabled="operationsDisabled||!canPurge" @click="submitJob('purge','plan')">刷新该方案缓存</el-button></div>
   <el-alert v-for="warning in resourceWarnings" :key="warning" :title="warning" type="warning" :closable="false"/>
   <div class="list-actions"><div class="list-selection"><el-checkbox :model-value="allSelected" :indeterminate="someSelected" :disabled="unavailable||!eligibleResources.length" @change="selectAllResources">本页合格资源全选</el-checkbox><span>已选{{selectedResources.length}}项</span></div><div class="row-actions"><el-button :disabled="operationsDisabled||!canPreload||!selectedResources.length" @click="submitJob('preload','resources')">为选定资源添加缓存（预热）</el-button><el-button :disabled="operationsDisabled||!canPurge||!selectedResources.length" @click="submitJob('purge','resources')">刷新选定资源</el-button></div></div>
   <p class="selection-note">选择仅限本页；翻页、筛选或重新提取会清空选择。导出包含当前方案或全站合格URL，不受关键词筛选及本页勾选限制。</p>
   <p v-if="resourceRequest.loading.value" role="status" class="muted small">正在从已发布方案提取并校验资源…</p>
   <div class="table-wrap"><el-table :data="resources" row-key="id" :empty-text="resourceRequest.error.value?'读取失败，请重新提取':'暂无匹配的公开资源'">
    <el-table-column label="选择" width="64"><template #default="{row}"><el-checkbox :model-value="selectedResources.includes(row.id)" :disabled="unavailable||!row.eligible" :aria-label="'选择资源 '+row.mediaId+' '+row.variant" @change="checked=>selectResource(row,checked)"/></template></el-table-column>
    <el-table-column label="归属内容" min-width="190"><template #default="{row}"><strong>{{row.planTitle||(esaLibraryOwnerNames[row.ownerType]+row.ownerId)}}</strong><br/><span class="muted">{{esaLibraryOwnerNames[row.ownerType]||row.ownerType}}{{row.ownerId}} · 媒体{{row.mediaId}}</span></template></el-table-column>
    <el-table-column label="资源" min-width="150"><template #default="{row}">{{esaVariantNames[row.variant]||row.variant}}<br/><span class="muted">{{row.kind==='video'?'视频':'图片'}} · {{row.bytes==null?'大小未确认':(row.bytes/1024/1024).toFixed(2)+' MiB'}}</span></template></el-table-column>
    <el-table-column label="实际URL" min-width="350"><template #default="{row}"><span class="esa-url">{{row.url}}</span></template></el-table-column>
    <el-table-column label="资格与增量" min-width="180"><template #default="{row}"><el-tag :type="row.eligible?'success':'info'" size="small">{{row.eligible?'可提交':'已排除'}}</el-tag><el-tag v-if="row.changed" type="warning" size="small">新增或变更</el-tag><p v-if="row.reason" class="muted small">{{resourceReason(row.reason)}}</p></template></el-table-column>
   </el-table></div>
   <ListPagination v-model:page="resourcePage" v-model:page-size="resourcePageSize" :total="resourceTotal" :disabled="unavailable||resourceRequest.loading.value" @change="loadResources"/>
  </el-tab-pane>

  <el-tab-pane label="任务记录" name="jobs">
   <div v-if="snapshot" class="esa-queue-controls"><span>预热队列{{snapshot.preloadPaused?'已暂停新提交':'运行'}} · 每批1个URL · 同站点最多{{snapshot.preloadConcurrency}}项在途 · 间隔{{snapshot.preloadIntervalSeconds}}秒</span><el-button :disabled="settingsUnavailable||operationsDisabled" :loading="busy==='save'" @click="setPreloadPaused(!snapshot.preloadPaused)">{{snapshot.preloadPaused?'继续全部预热':'暂停全部预热'}}</el-button></div>
   <section class="editor-panel"><div class="section-heading"><h2>持久化任务队列</h2><el-button :disabled="unavailable" :loading="jobsRequest.loading.value" @click="loadJobs()">刷新任务记录</el-button></div><p class="panel-description">可见页面每5秒读取服务端实际状态；页面隐藏、身份变化和正在写入时暂停。预热成功须同时通过官方完成确认、完整正文长度与SHA256校验、再次完整快速读取验证，单独HIT不算成功；完成率仅由成功、失败和跳过数量计算。</p><p class="muted small">最近读取：{{lastJobsRead?beijingTime(lastJobsRead):'尚未读取'}}<template v-if="pollError"> · 自动读取失败：{{pollError}}</template></p></section>
   <div class="table-wrap"><el-table :data="jobs" row-key="id" :empty-text="jobsRequest.error.value?'读取失败，请刷新':'暂无缓存任务'">
    <el-table-column label="任务" min-width="145"><template #default="{row}"><strong>#{{row.id}} · {{actionName(row.action)}}</strong><br/><span class="muted">{{esaScopeNames[row.scope]}} · {{row.source==='automatic'?'自动触发':'手动操作'}}</span></template></el-table-column>
    <el-table-column label="任务状态" min-width="150"><template #default="{row}"><el-tag :type="tagType(row.status)" size="small">{{stateName(row.status)}}</el-tag><p v-if="row.action==='preload'&&!row.terminal&&(row.paused||row.globalPaused)" class="muted small">{{row.paused?'本任务已暂停新提交':'全局已暂停新提交'}}</p></template></el-table-column>
    <el-table-column label="实际完成" min-width="190"><template #default="{row}"><el-progress :percentage="row.completedPercent" :status="row.counts.failed?'exception':row.terminal&&row.counts.total?'success':undefined"/><span class="muted small">已终结{{row.counts.succeeded+row.counts.failed+row.counts.skipped}} / 总数{{row.counts.total}}</span></template></el-table-column>
    <el-table-column label="处理计数" min-width="260"><template #default="{row}"><span class="esa-count-success">成功{{row.counts.succeeded}}</span> · 失败{{row.counts.failed}} · 跳过{{row.counts.skipped}}<br/><span class="muted">排队{{row.counts.queued}} · 在途{{row.inflight}}（提交{{row.counts.submitting}} / 处理或验收{{row.counts.submitted}}）<br/>提交结果待核查{{row.counts.unknown}}</span></template></el-table-column>
    <el-table-column label="创建时间 · 北京" min-width="175"><template #default="{row}">{{beijingTime(row.createdAt)}}</template></el-table-column>
    <el-table-column label="操作" min-width="260"><template #default="{row}"><div class="row-actions"><el-button :disabled="unavailable" @click="openDetail(row)">详情与日志</el-button><el-button v-if="row.action==='preload'&&!row.terminal" :disabled="operationsDisabled" @click="setJobPaused(row)">{{row.paused?'继续预热':'暂停预热'}}</el-button><el-button :disabled="operationsDisabled||!row.counts.failed" @click="retryJob(row)">重试失败</el-button></div></template></el-table-column>
   </el-table></div><ListPagination v-model:page="jobsPage" v-model:page-size="jobsPageSize" :total="jobsTotal" :disabled="unavailable||jobsRequest.loading.value" @change="loadJobs()"/>
  </el-tab-pane>

  <el-tab-pane label="接入配置" name="settings">
   <div class="esa-config-grid"><section class="editor-panel"><div class="section-heading"><h2>服务端接入配置</h2><el-button :disabled="unavailable" :loading="settingsRequest.loading.value" @click="reloadSettings">重新读取</el-button></div>
    <p class="panel-description">首次使用：保存密钥 → 测试连接发现站点 → 选择站点保存 → 再次测试获取域名 → 选择域名保存。</p>
    <p v-if="settingsRequest.loading.value" role="status">正在读取ESA设置…</p>
    <el-form v-if="snapshot" label-position="top" :disabled="settingsUnavailable" autocomplete="off" @submit.prevent="saveSettings">
     <div class="esa-credential-status"><strong>{{snapshot.configured?'已保存服务端密钥':'尚未配置密钥'}}</strong><span v-if="snapshot.accessKeyIdMasked" class="muted small">{{snapshot.accessKeyIdMasked}}</span></div>
     <el-form-item label="AccessKey ID（留空保持不变）"><el-input v-model="form.accessKeyId" type="password" autocomplete="new-password" aria-label="新的阿里云AccessKey ID" maxlength="128" placeholder="更新时与Secret一起填写"/></el-form-item>
     <el-form-item label="AccessKey Secret（留空保持不变）"><el-input v-model="form.accessKeySecret" type="password" autocomplete="new-password" aria-label="新的阿里云AccessKey Secret" maxlength="256" placeholder="仅发送至服务端，保存尝试后立即清空"/></el-form-item>
     <p class="muted small">页面不回显完整密钥，不写入浏览器持久化存储。连接测试使用已保存的密钥；更换时两项须同时填写。更换密钥或站点会清空所选域名并恢复默认开启自动预热与公开缓存，保存后须重新测试并确认。</p>
     <el-form-item label="ESA站点"><el-select v-model="form.siteId" aria-label="ESA站点" placeholder="先测试连接以发现站点" clearable @change="siteChanged"><el-option v-for="site in siteOptions" :key="site.id" :value="site.id" :label="site.name+'（'+site.id+'）'"/></el-select></el-form-item>
     <el-form-item label="已加速域名"><el-select v-model="form.domain" aria-label="ESA加速域名" placeholder="选择站点并保存后，再次测试连接" clearable :disabled="settingsUnavailable||form.siteId!==snapshot.siteId"><el-option v-for="domain in domainOptions" :key="domain" :value="domain" :label="domain"/></el-select></el-form-item>
     <el-divider/>
     <el-form-item label="公开方案共享缓存"><el-switch v-model="form.publicCacheEnabled" :disabled="settingsUnavailable||!canPurge||form.siteId!==snapshot.siteId||Boolean(form.accessKeyId||form.accessKeySecret)" active-text="开启" inactive-text="关闭"/><p class="muted small esa-full">默认开启：仅设计方案匿名公开图片、缩略图及视频统一共享缓存一年；方案公开原图沿用带水印与版本的公开地址。材料图片等其他资源保持私有、不共享缓存；Cookie、Authorization、Range及后台预览不共享缓存；启用须有已核验凭据、域名及刷新能力，最终由服务端校验。</p></el-form-item>
     <el-form-item label="公开缓存媒体范围（可选）"><el-input v-model="publicCacheMediaIdsText" aria-label="公开缓存媒体范围" maxlength="22000" placeholder="留空覆盖全部合格公开媒体；试点时填写媒体编号"/><p class="muted small esa-full">留空表示所有符合公开缓存条件的资源；限制范围时最多填写1000个媒体编号，用逗号或空格分隔。保存前须确认源站与ESA规则覆盖相同范围，私有及身份相关资源始终排除。</p></el-form-item>
     <el-form-item label="ESA边缘缓存有效期（秒）"><el-input-number v-model="form.edgeCacheTtlSeconds" aria-label="ESA边缘缓存有效期秒数" :min="60" :max="31536000" :precision="0"/><p class="muted small esa-full">默认31536000秒，即365天（一年）；当前折合{{edgeCacheTtlDays}}天。可设60至31536000秒，浏览器每次访问仍进行验证。</p></el-form-item>
     <el-form-item label="公开图片失效保护"><el-switch v-model="form.publicMutationGuardEnabled" active-text="开启" inactive-text="关闭"/><p class="muted small esa-full">开启时，图片更新、资源删除、公开资格撤回及水印变更须先确认旧缓存失效才保存，任一失效门未确认会阻止新保存。关闭时业务保存不再被失效门拦截，旧缓存失效须由本页手动刷新任务自行处理；请先确认能接受短暂旧图可见。</p></el-form-item>
     <el-alert :title="form.publicMutationGuardEnabled?'公开图片失效保护已开启：更新/删除/撤回须先确认旧缓存失效，未确认的失效门会阻止新保存。':'公开图片失效保护已关闭：业务保存不再被失效门拦截，旧缓存需在本页手动刷新失效，请留意短暂旧图可见。'" :type="form.publicMutationGuardEnabled?'warning':'info'" :closable="false"/>
     <el-form-item label="自动预热（方案新增与变化）"><el-switch v-model="form.autoPreload" active-text="开启" inactive-text="关闭"/><p class="muted small esa-full">默认开启：清单同步后自动为设计方案全部合格资源（原图、缩略图与封面，含已有与新增）建立预热任务，不依赖编辑动作；不缓存材料图片。独立异步提交，预热失败不会回滚或阻止设计方案正常发布。</p></el-form-item>
     <el-form-item label="暂停全部预热"><el-switch v-model="form.preloadPaused" active-text="已暂停" inactive-text="运行"/><p class="muted small esa-full">仅停止新预热提交；在途任务继续查询和完整缓存验收，缓存刷新及权限撤回失效任务继续处理。</p></el-form-item>
     <div class="form-grid"><el-form-item label="预热并发数（同一站点）"><el-input-number v-model="form.preloadConcurrency" aria-label="预热并发数" :min="1" :max="2" :precision="0"/></el-form-item><el-form-item label="预热任务间隔（秒）"><el-input-number v-model="form.preloadIntervalSeconds" aria-label="预热任务间隔秒数" :min="0" :max="3600" :precision="0"/></el-form-item><el-form-item label="最大尝试次数（含首次）"><el-input-number v-model="form.maxAttempts" aria-label="最大尝试次数含首次" :min="1" :max="10" :precision="0"/></el-form-item></div>
     <p class="muted small">3Mbps服务器建议并发1、间隔10秒、最多尝试3次。每批预热固定1个URL；上一项官方结束且完整缓存验收完成后才释放在途名额。临时失败按退避规则有限重试，提交结果未知的请求不会自动重发。</p>
     <el-form-item label="队列工作器（维护开关）"><el-switch v-model="form.workerEnabled" active-text="运行" inactive-text="暂停"/><p class="muted small esa-full">维护暂停会同时停止缓存刷新和预热，任务仍持久化保留。日常暂停预热请使用上方专用开关，以保留权限撤回失效任务的处理。</p></el-form-item>
     <div class="form-grid"><el-form-item label="每日本地预热上限（URL）"><el-input-number v-model="form.dailyPreloadLimit" :min="0" :max="1000000" :precision="0"/></el-form-item><el-form-item label="每日本地刷新上限（URL）"><el-input-number v-model="form.dailyPurgeLimit" :min="0" :max="1000000" :precision="0"/></el-form-item><el-form-item label="刷新每批URL数量"><el-input-number v-model="form.batchSize" :min="1" :max="100" :precision="0"/></el-form-item><el-form-item label="每分钟提交请求上限"><el-input-number v-model="form.requestsPerMinute" :min="1" :max="60" :precision="0"/></el-form-item></div>
     <p class="muted small">0表示本地当日上限为0；实际可用额度还受ESA套餐与云端配额约束。暂停、重启服务或关闭此页面均保留已排队任务；页面进度以服务端持久化状态为准。</p>
     <div class="row-actions"><el-button native-type="submit" type="primary" :disabled="settingsUnavailable||!dirty" :loading="busy==='save'">保存ESA设置</el-button><el-button :disabled="settingsUnavailable||dirty||!snapshot.configured" :loading="busy==='test'" @click="testConnection">测试连接与发现站点</el-button><span class="muted small">{{settingsBlocked?'请重新读取后核对':dirty?'有未保存修改':'已读取服务端版本'}} · v{{snapshot.version}}</span></div>
    </el-form>
   </section>
   <aside class="editor-panel esa-capabilities"><h2>站点能力与云端配额</h2><template v-if="capabilities"><dl class="editor-summary"><div><dt>测试时间</dt><dd>{{capabilities.checkedAt?beijingTime(capabilities.checkedAt):'未确认'}}</dd></div><div><dt>当前站点</dt><dd>{{capabilities.siteName||currentSite?.name||snapshot?.siteId||'尚未选择'}}</dd></div><div><dt>套餐</dt><dd>{{capabilities.plan||currentSite?.plan||'未确认'}}</dd></div><div><dt>预热能力</dt><dd>{{capabilities.preloadAvailable===true?'可用':capabilities.preloadAvailable===false?'不可用':'未确认'}}</dd></div><div><dt>刷新能力</dt><dd>{{capabilities.purgeAvailable===true?'可用':capabilities.purgeAvailable===false?'不可用':'未确认'}}</dd></div></dl>
     <section v-for="(label,kind) in {preload:'预热',purge:'刷新'}" :key="kind" class="esa-quota"><h3>{{label}}配额</h3><dl class="editor-summary"><div><dt>当日已用 / 上限</dt><dd>{{quota(capabilities.quotas?.[kind]?.used)}} / {{quota(capabilities.quotas?.[kind]?.limit)}}</dd></div><div><dt>当日剩余</dt><dd>{{quota(capabilities.quotas?.[kind]?.remaining)}}</dd></div><div><dt>30天已用 / 上限</dt><dd>{{quota(capabilities.quotas?.[kind]?.used30Day)}} / {{monthlyQuota(capabilities.quotas?.[kind]?.limit30Day,capabilities.quotas?.[kind]?.limit30Day)}}</dd></div><div><dt>30天剩余</dt><dd>{{monthlyQuota(capabilities.quotas?.[kind]?.remaining30Day,capabilities.quotas?.[kind]?.limit30Day)}}</dd></div></dl></section>
     <p class="muted small">官方30天配额上限为0表示无限制；当日及本地上限为0仍表示0。“未确认”表示接口未返回有效数值，不按0或无限额度处理。此处是最近一次连接测试快照。</p>
     <h3>发现的加速域名</h3><div class="esa-domains"><el-tag v-for="domain in capabilities.domains" :key="domain" type="info">{{domain}}</el-tag><span v-if="!capabilities.domains.length" class="muted small">尚未取得当前站点的加速域名</span></div>
     <el-alert v-for="warning in capabilities.warnings" :key="warning" :title="warning" type="warning" :closable="false"/>
    </template><p v-else class="muted small">保存密钥后测试连接，读取官方站点、加速域名、套餐和配额。未确认功能保持停用。</p>
    <el-alert v-for="warning in snapshot?.warnings||[]" :key="warning" :title="warning" type="warning" :closable="false"/>
   </aside></div>
  </el-tab-pane>
 </el-tabs>

 <el-dialog v-model="detailOpen" :title="'缓存任务 #'+detailId.slice(0,8)" width="1120px" :close-on-click-modal="false" @closed="closeDetail">
  <p class="trace">完整任务编号：{{detailId}}</p>
  <div class="section-heading"><p class="muted small">最近读取：{{lastDetailRead?beijingTime(lastDetailRead):'尚未读取'}}</p><el-button :disabled="unavailable" :loading="detailRequest.loading.value" @click="loadDetail">刷新详情</el-button></div>
  <el-alert v-if="detailRequest.error.value" :title="detailRequest.error.value" type="error" :closable="false"/><p v-if="detailRequest.requestId.value" class="trace">请求编号：{{detailRequest.requestId.value}}</p>
  <template v-if="detail"><div class="esa-detail-heading"><strong>{{esaScopeNames[detail.scope]}}{{actionName(detail.action)}}</strong><el-tag :type="tagType(detail.status)">{{stateName(detail.status)}}</el-tag><el-button v-if="detail.action==='preload'&&!detail.terminal" :disabled="operationsDisabled" :loading="busy==='pause-job'||busy==='resume-job'" @click="setJobPaused(detail)">{{detail.paused?'继续预热':'暂停预热'}}</el-button><el-button :disabled="operationsDisabled||!detail.counts.failed" :loading="busy==='retry'" @click="retryJob(detail)">重试已确认失败资源</el-button></div>
   <p v-if="detail.action==='preload'&&!detail.terminal" class="muted small">{{detail.paused?'本任务已暂停新提交。':detail.globalPaused?'全局已暂停新提交。':'按站点并发与间隔自动排队。'}}在途任务继续官方查询及完整缓存验收，官方结果与验收处理结束前保留在途名额；缓存刷新优先处理。</p>
   <div class="esa-stat-grid esa-detail-stats"><div><span>总资源</span><strong>{{detail.counts.total}}</strong></div><div><span>成功</span><strong>{{detail.counts.succeeded}}</strong></div><div><span>失败</span><strong>{{detail.counts.failed}}</strong></div><div><span>排队等待</span><strong>{{detail.counts.queued}}</strong></div><div><span>在途（含完整验收）</span><strong>{{detail.inflight}}</strong></div><div><span>提交结果待核查</span><strong>{{detail.counts.unknown}}</strong></div><div><span>跳过</span><strong>{{detail.counts.skipped}}</strong></div></div>
   <el-progress :percentage="detail.completedPercent"/><p class="muted small">完成率只统计已终结资源；云端处理中和提交结果待核查均不计为成功。预热成功同时要求官方完成、完整正文长度及SHA256一致、再次完整快速读取通过，单独HIT不算成功。单条官方进度由云端返回，可能延迟。</p>
   <div class="table-wrap"><el-table :data="detail.items" row-key="id" empty-text="当前页暂无资源"><el-table-column label="URL" min-width="310"><template #default="{row}"><span class="esa-url">{{row.url}}</span></template></el-table-column><el-table-column label="状态与官方进度" min-width="210"><template #default="{row}"><el-tag :type="tagType(row.state)" size="small">{{stateName(row.state)}}</el-tag><p class="muted small">官方进度：{{row.providerProgress===null||row.providerProgress===undefined?'未返回':row.providerProgress}}</p><span class="muted small">已尝试{{row.attempts}}次（含首次）</span><p v-if="row.state==='queued'&&row.attempts>0" class="muted small">等待重试与队列调度</p><p v-if="row.state==='queued'&&row.nextAttemptAt" class="muted small">最早处理时间：{{beijingTime(row.nextAttemptAt)}}</p></template></el-table-column><el-table-column label="原因 / 任务凭据" min-width="230"><template #default="{row}"><p v-if="row.errorMessage||row.errorCode" :class="row.state==='failed'?'esa-error':'muted small'">{{row.errorCode}} {{row.errorMessage}}</p><span v-else class="muted">—</span><p v-if="row.providerTaskId" class="trace">云端任务：{{row.providerTaskId}}</p></template></el-table-column><el-table-column label="更新时间 · 北京" min-width="175"><template #default="{row}">{{beijingTime(row.updatedAt)}}</template></el-table-column></el-table></div>
   <ListPagination v-model:page="detailPage" v-model:page-size="detailPageSize" :total="detail.total" :disabled="unavailable||detailRequest.loading.value" @change="loadDetail"/>
   <h3>任务日志</h3><p class="muted small">以下为服务端返回的最近日志；不包含AccessKey或Secret。</p><div class="esa-logs"><div v-for="log in detail.logs" :key="log.id" class="esa-log"><time>{{beijingTime(log.createdAt)}}</time><el-tag :type="log.level==='error'?'danger':log.level==='warn'?'warning':'info'" size="small">{{log.level}}</el-tag><span>{{log.code}} · {{log.message}}</span></div><p v-if="!detail.logs.length" class="muted small">暂无日志</p></div>
  </template><p v-else-if="detailRequest.loading.value" role="status">正在读取任务详情…</p>
  <template #footer><el-button :disabled="Boolean(busy)" @click="detailOpen=false">关闭</el-button></template>
 </el-dialog>
 <el-dialog v-model="exportOpen" title="公开资源URL清单" width="920px" :close-on-click-modal="false" @closed="closeExport"><template v-if="exportValue"><p>共{{exportValue.urls.length}}条合格URL · 生成于{{beijingTime(exportValue.generatedAt)}}</p><el-alert v-for="warning in exportValue.warnings||[]" :key="warning" :title="warning" type="warning" :closable="false"/><el-input :model-value="exportText" type="textarea" :rows="16" readonly aria-label="导出的ESA资源URL清单JSON"/><p class="muted small">可复制以下JSON文本或下载文件。该清单只包含服务端当前判定合格的公开URL。</p></template><template #footer><el-button @click="exportOpen=false">关闭</el-button><el-button type="primary" :disabled="!exportValue||!authorized" @click="downloadExport">下载JSON清单</el-button></template></el-dialog>
</AdminLayout></template>

<style scoped>
.esa-queue-controls{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;padding:14px 0;font-size:12px;color:var(--sub)}
.esa-tabs{margin-top:22px}.esa-summary-panel{margin-bottom:18px}.esa-stat-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin:18px 0}.esa-stat-grid>div{padding:16px 18px;background:var(--soft);border-radius:11px;min-width:0}.esa-stat-grid span{display:block;font-size:11px;color:var(--sub)}.esa-stat-grid strong{display:block;font-size:25px;font-weight:750;margin-top:8px;overflow-wrap:anywhere}.esa-action-block{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:16px;border-top:1px solid var(--line);padding-top:18px;margin-top:18px}.esa-action-block>div:first-child{display:grid;gap:6px}.esa-action-block strong{font-size:13px}.esa-resource-filters{margin-top:20px}.esa-resource-filters .el-form-item:first-child{max-width:360px;flex-basis:260px}.esa-plan-discovery{font-size:12px;border:1px solid var(--line);border-radius:11px;background:#fff;padding:14px 17px;margin:14px 0;color:var(--sub)}.esa-plan-discovery summary{cursor:pointer}.esa-plan-search{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:15px}.esa-plan-search .el-input{max-width:280px}.esa-plan-search .el-button{margin:0}.esa-plan-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:12px;padding:12px 0}.esa-plan-actions .el-button{margin:0}.esa-url{overflow-wrap:anywhere;white-space:normal;line-height:1.7;user-select:text}.esa-config-grid{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(300px,.75fr);gap:20px;align-items:start}.esa-config-grid .el-select{width:100%}.esa-config-grid .el-input-number{max-width:100%}.esa-credential-status{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 14px;background:var(--soft);border-radius:10px;margin-bottom:20px;font-size:12px}.esa-full{flex-basis:100%;margin:7px 0 0}.esa-capabilities h2{margin-top:0}.esa-quota{border-top:1px solid var(--line);padding-top:10px;margin-top:18px}.esa-domains{display:flex;gap:8px;flex-wrap:wrap}.esa-domains .el-tag{max-width:100%;height:auto;white-space:normal;overflow-wrap:anywhere;padding:6px 9px}.esa-count-success{color:#18835a;font-weight:600}.esa-detail-heading{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.esa-detail-stats{grid-template-columns:repeat(7,minmax(0,1fr))}.esa-detail-stats>div{padding:13px}.esa-detail-stats strong{font-size:23px}.esa-detail-stats span{min-height:32px;line-height:1.5}.esa-error{color:#b3111b;font-size:12px;white-space:pre-wrap}.esa-uncertain{border:1px solid #ead2a8;background:#fff9ef;padding:18px 20px;border-radius:13px;margin:18px 0}.esa-uncertain h2{margin:0}.esa-uncertain p{font-size:12px}.esa-logs{max-height:340px;overflow:auto;border:1px solid var(--line);background:#faf8f6;border-radius:10px;padding:10px 14px}.esa-log{display:grid;grid-template-columns:155px 65px minmax(0,1fr);align-items:start;gap:10px;padding:10px 0;border-bottom:1px solid var(--line);font-size:11px;line-height:1.75}.esa-log:last-child{border-bottom:0}.esa-log time{color:var(--sub)}.esa-log span{overflow-wrap:anywhere}.esa-log .el-tag{justify-self:start}
@media(max-width:1100px){.esa-config-grid{grid-template-columns:minmax(0,1fr)}.esa-detail-stats{grid-template-columns:repeat(4,minmax(0,1fr))}}@media(max-width:680px){.esa-stat-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.esa-stat-grid>div{padding:13px}.esa-stat-grid strong{font-size:23px}.esa-log{grid-template-columns:1fr 65px}.esa-log>span:last-child{grid-column:1/-1}.esa-plan-search .el-input{max-width:100%}.esa-action-block .row-actions{width:100%}.esa-action-block .el-button{flex:1 1 130px}.esa-resource-filters .el-form-item:first-child{max-width:none}}
</style>
