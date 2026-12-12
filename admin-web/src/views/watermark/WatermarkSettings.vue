<script setup>
import {computed,reactive,ref,watch,onMounted,onBeforeUnmount} from 'vue';
import {onBeforeRouteLeave} from 'vue-router';
import {ElMessageBox} from 'element-plus';
import AdminLayout from '../../layouts/AdminLayout.vue';
import WatermarkGrantsPanel from '../../components/WatermarkGrantsPanel.vue';
import WatermarkPreviewStage from '../../components/WatermarkPreviewStage.vue';
import {session,identityRevision} from '../../state/session.js';
import {usePageRequest} from '../../utils/page-request.js';
import {beijingTime} from '../../utils/display-time.js';
import {defaultWatermarkRule,watermarkPositions,watermarkRule,watermarkSettingsDTO} from '../../utils/watermark-values.js';
import {getWatermarkSettings,saveWatermarkSettings,uploadWatermarkTemplate,previewWatermarkLayout} from '../../api/watermark.js';

const task=usePageRequest(),rule=reactive({...defaultWatermarkRule}),snapshot=ref(null),ready=ref(false),busy=ref(false),blocked=ref(false),error=ref(''),notice=ref(''),trace=ref('');
const selectedTemplate=ref(null),templateInput=ref(),sampleInput=ref(),sample=ref(null),grantBusy=ref(false),grantDirty=ref(false);
const previewBusy=ref(false),previewScheduled=ref(false),previewQueued=ref(false),previewError=ref(''),previewUrls=reactive({landscape:'',portrait:'',custom:''}),previewLayouts=reactive({landscape:null,portrait:null,custom:null}),previewVerified=ref(false),dragging=ref(false);
const previewPending=computed(()=>previewBusy.value||previewScheduled.value||previewQueued.value);
const sampleLabels={landscape:'横图',portrait:'竖图',custom:'自选样图'};
const visiblePreviews=computed(()=>sample.value?['custom']:['landscape','portrait']);
const textCount=computed(()=>Array.from((rule.text||'').replace(/\r\n?|\u2028|\u2029/g,'\n')).length);
const signature=()=>JSON.stringify(Object.fromEntries(Object.keys(defaultWatermarkRule).map(key=>[key,rule[key]])));
const savedSignature=()=>JSON.stringify(Object.fromEntries(Object.keys(defaultWatermarkRule).map(key=>[key,snapshot.value?.rule[key]])));
const dirty=computed(()=>Boolean(snapshot.value&&signature()!==savedSignature())||Boolean(selectedTemplate.value&&rule.type==='image'));
const unavailable=computed(()=>!ready.value||blocked.value||busy.value||grantBusy.value||session.user?.role!=='super_admin');
let previewTimer,previewController,previewSequence=0,alive=true;
const samples={};
function revokePreviews(){for(const key of Object.keys(previewUrls)){if(previewUrls[key])URL.revokeObjectURL(previewUrls[key]);if(previewLayouts[key]?.baseUrl)URL.revokeObjectURL(previewLayouts[key].baseUrl);if(previewLayouts[key]?.placement?.layerUrl)URL.revokeObjectURL(previewLayouts[key].placement.layerUrl);previewUrls[key]='';previewLayouts[key]=null;}previewVerified.value=false;}
function stopPreview(abort=false){clearTimeout(previewTimer);previewTimer=null;previewScheduled.value=false;previewQueued.value=false;previewSequence++;if(abort)previewController?.abort();}
function accept(result){const value=watermarkSettingsDTO(result);revokePreviews();snapshot.value=value;Object.assign(rule,value.rule);ready.value=true;blocked.value=false;selectedTemplate.value=null;if(templateInput.value)templateInput.value.value='';schedulePreview();}
function load(){if(busy.value||grantBusy.value||session.user?.role!=='super_admin')return;ready.value=false;blocked.value=true;error.value='';notice.value='';stopPreview();revokePreviews();task.run(getWatermarkSettings,accept);}
async function reload(){if(busy.value||grantBusy.value)return;if(dirty.value)try{await ElMessageBox.confirm('放弃尚未保存的水印设置并重新读取？','重新读取水印设置',{confirmButtonText:'放弃并读取',cancelButtonText:'继续编辑',type:'warning'});}catch{return;}load();}
async function mutate(action,message,preserveRule=null){
 if(unavailable.value)return;const rev=identityRevision();busy.value=true;blocked.value=true;error.value='';notice.value='';trace.value='';
 try{await action();if(!task.isCurrent(rev))return;const latest=await getWatermarkSettings();if(!task.isCurrent(rev))return;accept(latest);if(preserveRule)Object.assign(rule,preserveRule);notice.value=message;}
 catch(e){if(task.isCurrent(rev)){error.value=e.message;trace.value=e.requestId||'';blocked.value=true;error.value+='；请重新读取设置核对结果，未自动重试。';}}
 finally{if(alive&&rev===identityRevision())busy.value=false;}
}
function save(){
 if(unavailable.value)return;let next;try{next=watermarkRule(rule);}catch(e){error.value=e.message;return;}
 if(!dirty.value){notice.value='没有待保存的参数';return;}
 if(selectedTemplate.value&&rule.type==='image'){error.value='请先上传并应用已选择的水印文件，再保存参数';return;}
 const current=JSON.stringify(next),verified=previewVerified.value&&visiblePreviews.value.every(key=>previewLayouts[key]?.ruleSignature===current);
 // Enter提交与按钮点击共用门禁；先等真实预览完成，不能与保存的服务端预渲染争用槽位。
 if(previewPending.value||!verified){notice.value='水印预览正在核验，请等待预览完成后再保存。';if(!previewPending.value)schedulePreview();return;}
 mutate(()=>saveWatermarkSettings(next,snapshot.value.etag),'水印参数已保存，新请求使用新版本。');
}
function openTemplatePicker(){if(!unavailable.value)templateInput.value?.click();}
function clearTemplate(){if(unavailable.value)return;selectedTemplate.value=null;if(templateInput.value)templateInput.value.value='';error.value='';}
function chooseTemplate(event){const file=event.target.files?.[0];event.target.value='';if(unavailable.value)return;error.value='';selectedTemplate.value=null;if(!file)return;if(file.type!=='image/png'||file.size<1||file.size>2*1024*1024){error.value='请选择不超过2MiB的透明PNG水印';return;}selectedTemplate.value=file;}
async function uploadTemplate(){
 if(!selectedTemplate.value||unavailable.value||rule.type!=='image')return;
 let pendingRule=null;try{if(signature()!==savedSignature())pendingRule=watermarkRule(rule);}catch(e){error.value=e.message;return;}
 try{await ElMessageBox.confirm('上传后将立即应用新水印文件，后续图片请求使用新版本。确认继续？','更新水印文件',{confirmButtonText:'上传并应用',cancelButtonText:'取消',type:'warning'});}catch{return;}
 if(unavailable.value)return;const file=selectedTemplate.value,etag=snapshot.value.etag;mutate(()=>uploadWatermarkTemplate(file,etag),pendingRule?'水印文件已应用；当前参数仍待保存。':'水印文件已应用，预览已重新生成。',pendingRule);
}
function makeSample(width,height){return new Promise((resolve,reject)=>{const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;const context=canvas.getContext('2d');if(!context){reject(new Error('当前浏览器不能生成样图'));return;}
 const gradient=context.createLinearGradient(0,0,width,height);gradient.addColorStop(0,'#eee7dc');gradient.addColorStop(1,'#9bafb2');context.fillStyle=gradient;context.fillRect(0,0,width,height);context.fillStyle='#e5d3bb';context.fillRect(width*.1,height*.2,width*.55,height*.6);context.fillStyle='#708b82';context.fillRect(width*.68,height*.12,width*.2,height*.5);context.fillStyle='#fcfaf5';context.fillRect(width*.18,height*.36,width*.45,height*.28);context.fillStyle='#465b60';context.font=`${Math.round(width*.035)}px sans-serif`;context.fillText('美美佳 · 水印样图',width*.08,height*.9);canvas.toBlob(blob=>blob?resolve(new File([blob],`watermark-${width}x${height}.jpg`,{type:'image/jpeg'})):reject(new Error('无法生成预览样图')),'image/jpeg',.88);
 });}
function shapeSignature(value=rule){const next=watermarkRule(value);delete next.position;delete next.x;delete next.y;return JSON.stringify(next);}
function schedulePreview(){
 stopPreview();previewVerified.value=false;
 let shape,current;try{shape=shapeSignature();current=JSON.stringify(watermarkRule(rule));}catch(e){revokePreviews();previewError.value=e.message;return;}
 // 只有同一真实图层的自由定位可即时移动；内容、样式、预设变化立即撤下旧预览。
 for(const key of Object.keys(previewLayouts)){const layout=previewLayouts[key];if(layout&&(layout.shape!==shape||(rule.position!=='custom'&&layout.ruleSignature!==current))){revokePreviews();break;}}
 if(!alive||dragging.value||!ready.value||!samples.landscape||session.status!=='authenticated'||session.user?.role!=='super_admin')return;previewScheduled.value=true;previewTimer=setTimeout(renderPreviews,350);
}
function applyPosition(value){if(unavailable.value||rule.mode==='tile')return;Object.assign(rule,{position:value.position||'custom',x:value.x,y:value.y});}
function previewFailed(){stopPreview();revokePreviews();previewError.value='预览图片无法显示，请重新预览或更换样图';}
function startDrag(){if(unavailable.value)return;dragging.value=true;stopPreview();previewVerified.value=false;}
function endDrag(){dragging.value=false;if(alive)schedulePreview();}
function useCustom(){if(unavailable.value||rule.mode==='tile')return;const layout=previewLayouts[visiblePreviews.value[0]];if(layout&&rule.position!=='custom'){const mark=layout.placement||{left:layout.left,top:layout.top,width:layout.markWidth,height:layout.markHeight},dx=layout.width-mark.width,dy=layout.height-mark.height;rule.x=dx!==0?Math.round(mark.left/dx*10000)/100:50;rule.y=dy!==0?Math.round(mark.top/dy*10000)/100:50;}rule.position='custom';}
function changeMode(value){if(value==='tile'&&rule.position==='custom')rule.position='center';}
function normalizeTextColor(){if(/^#[0-9a-f]{6}$/i.test(rule.textColor))rule.textColor=rule.textColor.toUpperCase();}
function layerBlob(base64){const binary=atob(base64),bytes=Uint8Array.from(binary,char=>char.charCodeAt(0));return new Blob([bytes],{type:'image/png'});}
async function renderPreviews(){
 previewTimer=null;previewScheduled.value=false;
 // 规则变更仅淘汰结果；已开始的HTTP须真实完成，避免客户端abort后服务端仍占渲染槽。
 if(previewBusy.value){previewQueued.value=true;return;}
 if(!alive||dragging.value||!ready.value||session.status!=='authenticated'||session.user?.role!=='super_admin')return;
 const seq=++previewSequence,rev=identityRevision(),controller=new AbortController();previewController=controller;previewBusy.value=true;previewQueued.value=false;previewError.value='';
 try{
  const next=watermarkRule(rule),targets=sample.value?[['custom',sample.value]]:[['landscape',samples.landscape],['portrait',samples.portrait]];
  const results=await Promise.allSettled(targets.map(async([key,file])=>({key,file,...await previewWatermarkLayout(next,file,controller.signal)})));
  if(!alive||seq!==previewSequence||!task.isCurrent(rev))return;
  // 整组预览成功后再替换，避免横竖样图混用不同规则。
  const failure=results.find(result=>result.status==='rejected');
  if(failure){revokePreviews();previewError.value=failure.reason?.message||'预览生成失败，请重试';return;}
  const prepared=[],createdUrls=[];const objectURL=blob=>{const url=URL.createObjectURL(blob);createdUrls.push(url);return url;};
  try{for(const result of results){const{key,file,data}=result.value,{pngBase64,placement,...geometry}=data;let complete;if(placement){const{pngBase64:completePNG,...box}=placement;complete={...box,layerUrl:objectURL(layerBlob(completePNG))};}prepared.push({key,...geometry,...(complete?{placement:complete}:{}),shape:shapeSignature(next),ruleSignature:JSON.stringify(next),baseUrl:objectURL(file),layerUrl:objectURL(layerBlob(pngBase64))});}}catch(e){for(const url of createdUrls)URL.revokeObjectURL(url);revokePreviews();previewError.value='预览图层无法读取，请重新预览';return;}
  revokePreviews();for(const layout of prepared){previewUrls[layout.key]=layout.layerUrl;previewLayouts[layout.key]=layout;}previewVerified.value=true;
 }catch(e){if(alive&&seq===previewSequence&&task.isCurrent(rev)){revokePreviews();previewError.value=e.message||'预览生成失败，请重试';}}
 finally{previewBusy.value=false;if(previewQueued.value&&alive){previewQueued.value=false;schedulePreview();}}
}
function openSamplePicker(){if(!unavailable.value)sampleInput.value?.click();}
function chooseSample(event){const file=event.target.files?.[0];event.target.value='';if(unavailable.value)return;if(!file)return;if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size<1||file.size>15000000){previewError.value='样图须为不超过15MB的JPEG、PNG或WebP图片';return;}previewError.value='';revokePreviews();sample.value=file;schedulePreview();}
function resetSample(){if(unavailable.value)return;revokePreviews();sample.value=null;if(sampleInput.value)sampleInput.value.value='';previewError.value='';schedulePreview();}
watch(rule,schedulePreview,{deep:true});
watch(()=>[session.status,session.user?.id,session.user?.role],()=>{stopPreview(true);revokePreviews();dragging.value=false;if(session.status!=='authenticated'||session.user?.role!=='super_admin'){ready.value=false;snapshot.value=null;selectedTemplate.value=null;sample.value=null;}else load();});
async function canLeave(){if(busy.value||grantBusy.value)return false;if(dirty.value||grantDirty.value)try{await ElMessageBox.confirm('放弃尚未保存的水印或授权修改？','离开水印设置',{confirmButtonText:'放弃并离开',cancelButtonText:'继续编辑',type:'warning'});}catch{return false;}return true;}
onBeforeRouteLeave(canLeave);function unload(event){if(dirty.value||grantDirty.value||busy.value||grantBusy.value){event.preventDefault();event.returnValue='';}}
onMounted(async()=>{window.addEventListener('beforeunload',unload);try{[samples.landscape,samples.portrait]=await Promise.all([makeSample(1200,750),makeSample(750,1100)]);if(alive)schedulePreview();}catch(e){previewError.value=e.message;}});
onBeforeUnmount(()=>{alive=false;stopPreview(true);revokePreviews();window.removeEventListener('beforeunload',unload);sample.value=null;selectedTemplate.value=null;});
load();
</script>
<template><AdminLayout>
 <div class="page-title"><div><h1>水印设置</h1><p class="muted small">后台与小程序统一使用服务端水印图片。</p></div><el-button :disabled="busy||grantBusy" @click="reload">重新读取</el-button></div>
 <el-alert v-if="error||task.error.value" :title="error||task.error.value" type="error" :closable="false"/>
 <p v-if="trace||task.requestId.value" class="trace">请求编号：{{trace||task.requestId.value}}</p><el-alert v-if="notice" :title="notice" type="success" :closable="false"/>
 <p v-if="task.loading.value" role="status">正在读取水印设置…</p>
 <div v-if="snapshot" class="watermark-grid">
  <div class="watermark-controls">
   <section class="editor-panel"><h2>水印内容</h2><el-radio-group v-model="rule.type" :disabled="unavailable" aria-label="水印类型"><el-radio-button value="image">图片水印</el-radio-button><el-radio-button value="text">文字水印</el-radio-button></el-radio-group><p class="muted small">切换为文字水印后，已应用的Logo仍会保留，可随时切回。</p>
    <div v-if="rule.type==='image'" class="watermark-content"><p><strong>{{snapshot.template.name}}</strong><el-tag v-if="snapshot.template.isDefault" size="small">默认水印</el-tag></p><p class="muted small"><template v-if="snapshot.template.width&&snapshot.template.height">{{snapshot.template.width}} × {{snapshot.template.height}} · </template>版本 {{snapshot.version}}</p>
    <div class="watermark-file">
     <input ref="templateInput" class="watermark-file-input" type="file" accept="image/png,.png" :disabled="unavailable" tabindex="-1" aria-hidden="true" @change="chooseTemplate"/>
     <el-button native-type="button" type="primary" plain :disabled="unavailable" aria-describedby="watermark-template-selection watermark-template-help" @click="openTemplatePicker">{{selectedTemplate?'更换PNG水印':'选择PNG水印'}}</el-button>
     <span id="watermark-template-selection" class="watermark-file-name" :class="{'is-empty':!selectedTemplate}" :title="selectedTemplate?.name||''" role="status">{{selectedTemplate?.name||'未选择新文件'}}</span>
     <el-button v-if="selectedTemplate" native-type="button" size="small" text :disabled="unavailable" @click="clearTemplate">取消选择</el-button>
    </div><p id="watermark-template-help" class="muted small">静态PNG，不超过2MiB；总像素不超过4,194,304，单边不超过16,384像素。长图会等比优化至最长边2048像素，不接受全透明图片。</p>
    <el-button :disabled="unavailable||!selectedTemplate" :loading="busy" @click="uploadTemplate">上传并应用水印文件</el-button></div>
    <el-form v-if="rule.type==='text'" label-position="top" :disabled="unavailable" class="watermark-content" @submit.prevent>
     <el-form-item label="水印文字"><el-input v-model="rule.text" type="textarea" :rows="3" resize="vertical" placeholder="输入水印文字，最多三行" aria-describedby="watermark-text-help"/><p id="watermark-text-help" class="muted small watermark-field-help">{{textCount}} / 100 字符 · 最多三行 · 内置中文黑体</p></el-form-item>
     <el-form-item :label="'文字大小 · 成图宽度的 '+rule.textSize+'%'"><el-slider v-model="rule.textSize" :min="2" :max="15" show-input/></el-form-item>
     <el-form-item label="文字颜色"><div class="watermark-color"><input v-model="rule.textColor" type="color" aria-label="选择文字颜色" :disabled="unavailable"/><el-input v-model="rule.textColor" placeholder="#FFFFFF" aria-label="文字颜色十六进制" :maxlength="7" @blur="normalizeTextColor"/></div></el-form-item>
     <el-form-item label="文字样式"><el-checkbox v-model="rule.textBold">加粗</el-checkbox><el-checkbox v-model="rule.textItalic">斜体</el-checkbox></el-form-item>
    </el-form>
   </section>
   <section class="editor-panel"><h2>显示参数</h2>
    <el-form label-position="top" :disabled="unavailable" @submit.prevent="save">
     <el-form-item label="排列方式"><el-radio-group v-model="rule.mode" @change="changeMode"><el-radio-button value="single">单个水印</el-radio-button><el-radio-button value="tile">平铺水印</el-radio-button></el-radio-group></el-form-item>
     <el-form-item label="位置"><div><div class="watermark-position" role="group" aria-label="水印位置"><button v-for="(label,key) in watermarkPositions" :key="key" type="button" :disabled="unavailable||rule.mode==='tile'" :class="{selected:rule.position===key}" :aria-pressed="rule.position===key" @click="rule.position=key">{{label}}</button></div><el-button class="watermark-custom-button" :type="rule.position==='custom'?'primary':'default'" :plain="rule.position==='custom'" :disabled="unavailable||rule.mode==='tile'" :aria-pressed="rule.position==='custom'" @click="useCustom">自由定位 / 拖动预览</el-button><p class="muted small watermark-field-help">{{rule.mode==='tile'?'平铺模式按间距重复，不使用单个位置。':'可选九宫格位置，也可直接拖动右侧水印。'}}</p></div></el-form-item>
     <div v-if="rule.position==='custom'&&rule.mode==='single'" class="form-grid"><el-form-item label="横向位置（%）"><el-input-number v-model="rule.x" :min="0" :max="100" :precision="2" :step="0.01"/></el-form-item><el-form-item label="纵向位置（%）"><el-input-number v-model="rule.y" :min="0" :max="100" :precision="2" :step="0.01"/></el-form-item></div>
     <el-form-item :label="'不透明度 · '+rule.opacity+'%'"><el-slider v-model="rule.opacity" :min="1" :max="100" show-input/></el-form-item>
     <el-form-item v-if="rule.type==='image'" :label="'相对尺寸 · '+rule.scale+'%'"><el-slider v-model="rule.scale" :min="5" :max="300" show-input/><p class="muted small watermark-field-help">100%为成图宽度；放大后超出图片的部分会裁切，可拖动调整显示区域。</p></el-form-item>
     <div v-if="rule.position!=='custom'&&rule.mode==='single'" class="form-grid"><el-form-item label="水平边距（%）"><el-input-number v-model="rule.marginX" :min="0" :max="25" :precision="0"/></el-form-item><el-form-item label="垂直边距（%）"><el-input-number v-model="rule.marginY" :min="0" :max="25" :precision="0"/></el-form-item></div>
     <el-form-item label="旋转角度"><el-slider v-model="rule.rotation" :min="-180" :max="180" show-input/></el-form-item>
     <el-form-item v-if="rule.mode==='tile'" label="平铺间距（像素）"><el-slider v-model="rule.spacing" :min="0" :max="200" show-input/></el-form-item>
     <el-button native-type="submit" type="primary" :loading="busy" :disabled="unavailable||!dirty||previewPending||!previewVerified">保存参数</el-button><span class="muted small watermark-save-note">{{blocked?'请重新读取后核对':previewPending?'请等待预览完成后保存':dirty?'有未保存修改':'参数已读取'}}<template v-if="snapshot.updatedAt"> · {{beijingTime(snapshot.updatedAt)}}</template></span>
    </el-form>
   </section>
  </div>
  <section class="editor-panel watermark-preview"><div class="watermark-preview-title"><h2>即时预览</h2><el-button size="small" :disabled="!ready||previewBusy||unavailable" @click="schedulePreview">重新预览</el-button></div><p class="muted small">水印由服务端真实渲染，背景仅使用本地生成或自选样图。参数保存后才会应用到业务图片。</p><p id="watermark-drag-help" class="watermark-drag-help">{{rule.mode==='tile'?'平铺预览不可拖动；切换“单个水印”后可自由定位。':'直接拖动水印调整位置；选中水印后也可用方向键微调，按住 Shift 加速。'}}<span class="watermark-preview-state" role="status">{{dragging?'正在拖动，松开后核验':previewVerified?'服务端预览已核验':'等待服务端预览核验'}}</span></p>
   <el-alert v-if="previewError" :title="previewError" type="error" :closable="false"/><p v-if="previewBusy" role="status" class="muted small">正在生成预览…</p>
   <div class="watermark-samples"><figure v-for="key in visiblePreviews" :key="key" :class="{portrait:key==='portrait'}"><figcaption>{{key==='custom'?sample?.name:sampleLabels[key]}}</figcaption><WatermarkPreviewStage v-if="previewLayouts[key]" :layout="previewLayouts[key]" :position="rule.position" :x="rule.x" :y="rule.y" :mode="rule.mode" :disabled="unavailable" :label="sampleLabels[key]" aria-describedby="watermark-drag-help" @position="applyPosition" @drag-start="startDrag" @drag-end="endDrag" @error="previewFailed"/><div v-else class="watermark-placeholder">{{previewError?'预览暂不可用':'正在准备服务端预览…'}}</div></figure></div>
   <div class="watermark-file">
    <input ref="sampleInput" class="watermark-file-input" type="file" accept="image/jpeg,image/png,image/webp" :disabled="unavailable" tabindex="-1" aria-hidden="true" @change="chooseSample"/>
    <el-button native-type="button" type="primary" plain :disabled="unavailable" aria-describedby="watermark-sample-selection watermark-sample-help" @click="openSamplePicker">{{sample?'更换样图':'选择预览样图'}}</el-button>
    <span id="watermark-sample-selection" class="watermark-file-name" :class="{'is-empty':!sample}" :title="sample?.name||''" role="status">{{sample?.name||'未选择样图，使用横竖样图'}}</span>
    <el-button v-if="sample" native-type="button" size="small" text :disabled="unavailable" @click="resetSample">恢复横竖样图</el-button>
   </div><p id="watermark-sample-help" class="muted small">JPEG、PNG或WebP，不超过15MB。样图仅用于预览，不加入业务图库。</p>
  </section>
 </div>
 <WatermarkGrantsPanel v-if="session.status==='authenticated'&&session.user?.role==='super_admin'" @busy="value=>grantBusy=value" @dirty="value=>grantDirty=value"/>
</AdminLayout></template>
<style scoped>
.watermark-grid{display:grid;grid-template-columns:minmax(320px,.9fr) minmax(360px,1.1fr);gap:20px;align-items:start;margin-top:20px}.watermark-controls{display:grid;gap:20px}.watermark-controls .editor-panel{padding:22px}.watermark-file{display:flex;align-items:center;flex-wrap:wrap;gap:10px 12px;margin:16px 0 10px;padding:12px;border:1px dashed var(--line);border-radius:8px;background:var(--soft);min-width:0}.watermark-file-input{display:none}.watermark-file-name{flex:1 1 140px;min-width:0;font-size:12px;line-height:1.6;overflow-wrap:anywhere}.watermark-file-name.is-empty{color:var(--sub)}.watermark-file :deep(.el-button){margin-left:0}.watermark-file :deep(.el-button:focus-visible){outline:2px solid var(--brand);outline-offset:3px}.watermark-position{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;width:260px}.watermark-position button{border:1px solid var(--line);border-radius:7px;padding:10px;background:#fff;font:inherit;cursor:pointer}.watermark-position button.selected{border-color:var(--brand);background:#fff2f1;color:var(--brand)}.watermark-position button:disabled{opacity:.5;cursor:default}.watermark-preview{position:sticky;top:92px;min-width:0}.watermark-preview-title{display:flex;justify-content:space-between;align-items:center;gap:12px}.watermark-samples{display:grid;gap:20px}.watermark-samples figure{margin:0;min-width:0}.watermark-samples figcaption{font-size:12px;color:var(--sub);margin:8px 0;overflow-wrap:anywhere}.watermark-samples img{display:block;width:100%;height:auto;max-height:450px;object-fit:contain;border-radius:10px;background:var(--soft)}.watermark-samples .portrait img{max-height:390px}.watermark-placeholder{background:var(--soft);min-height:120px;display:grid;place-items:center;color:var(--sub);font-size:12px}.watermark-save-note{display:inline-block;margin:10px 12px}.watermark-controls .el-slider{margin-right:8px}.watermark-controls .el-tag{margin-left:10px}@media(max-width:1100px){.watermark-grid{grid-template-columns:minmax(0,1fr)}.watermark-preview{position:static}.watermark-samples{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:680px){.watermark-samples{grid-template-columns:minmax(0,1fr)}.watermark-controls .editor-panel{padding:16px}.watermark-file-name{flex-basis:100%;order:1}}
.watermark-content{margin-top:18px}.watermark-field-help{margin:8px 0 0;line-height:1.6}.watermark-color{display:flex;align-items:center;gap:12px;width:240px;max-width:100%}.watermark-color input[type=color]{flex:0 0 44px;width:44px;height:34px;padding:3px;border:1px solid var(--line);border-radius:6px;background:#fff;cursor:pointer}.watermark-color input[type=color]:focus-visible{outline:2px solid var(--brand);outline-offset:3px}.watermark-custom-button{margin-top:10px}.watermark-drag-help{padding:12px 14px;border-radius:8px;background:var(--soft);font-size:12px;line-height:1.7;color:var(--sub)}.watermark-preview-state{display:block;color:var(--brand);font-weight:500;margin-top:4px}
</style>
