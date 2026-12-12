<script setup>
import {computed,ref,onBeforeUnmount,watch} from 'vue';
import {ElMessageBox} from 'element-plus';
import {request} from '../api/request.js';
import {identityRevision,session} from '../state/session.js';
import FileSelect from './FileSelect.vue';
const props=defineProps({type:{type:String,required:true},disabled:Boolean});const emit=defineEmits(['imported']);
const open=ref(false),busy=ref(false),batch=ref(null),error=ref(''),selected=ref([]),resolutions=ref({}),confirmed=ref(false),progress=ref(''),percent=ref(0),sessionInput=ref(''),dragging=ref(false),limits=ref({zipBytes:2000000000});
const candidates=computed(()=>batch.value?.rows||[]),count=computed(()=>selected.value.length),running=computed(()=>['prechecking','importing'].includes(batch.value?.state));
const hasWarnings=computed(()=>candidates.value.some(r=>selected.value.includes(r.row)&&r.warnings.length));
const unresolved=computed(()=>candidates.value.some(r=>selected.value.includes(r.row)&&r.unresolved.some(u=>!resolutions.value[r.row]?.[u.name])));
const storageKey=computed(()=>'mmj_zip_import_'+props.type);let disposed=false,timer,pollFailures=0,sequence=0,active;
function invalidate(){sequence++;clearTimeout(timer);active?.controller.abort();active=null;busy.value=false;}
function begin(id=null){invalidate();return active={sequence,revision:identityRevision(),id,controller:new AbortController(),request:0};}
function current(ctx){return !disposed&&active===ctx&&ctx.sequence===sequence&&ctx.revision===identityRevision()&&(!ctx.id||batch.value?.id===ctx.id);}
async function call(ctx,url,options={}){const n=++ctx.request;const r=await request(url,{...options,signal:ctx.controller.signal});if(!current(ctx)||n!==ctx.request)throw Object.assign(Error('已忽略旧批次响应'),{code:'STALE_IMPORT'});if(r.data?.id&&ctx.id&&r.data.id!==ctx.id)throw Error('返回批次不一致');return r;}
watch(open,value=>{if(!value)invalidate();});
watch(()=>[session.status,session.user?.id],()=>{if(active&&active.revision!==identityRevision()){invalidate();batch.value=null;selected.value=[];resolutions.value={};confirmed.value=false;sessionInput.value='';}});

const byteText=n=>Number(n||0)>=1048576?(Number(n)/1048576).toFixed(1)+' MiB':Number(n||0).toLocaleString()+' B';
const uploadPercent=computed(()=>batch.value?.size?Math.min(100,Math.floor((batch.value.received||0)/batch.value.size*100)):percent.value);
const checking=computed(()=>batch.value?.state==='prechecking');
const totals=computed(()=>({records:batch.value?.progress?.totalRecords??batch.value?.summary?.records??0,images:batch.value?.progress?.totalImages??batch.value?.summary?.images??0}));
const workPercent=computed(()=>{const p=batch.value?.progress||{},total=totals.value.images+totals.value.records;if(!total)return 0;const done=(p.images||0)+(p.records||0);return Math.min(running.value?99:100,Math.floor(done/total*100));});
const timeText=n=>(Number(n||0)/1000).toFixed(1)+'秒';
onBeforeUnmount(()=>{disposed=true;invalidate();});
async function show(){open.value=true;sessionInput.value=sessionStorage.getItem(storageKey.value)||'';const ctx=begin(batch.value?.id);try{limits.value=(await call(ctx,'/admin/import-limits')).data;if(sessionInput.value&&!busy.value)await resume();}catch(e){if(current(ctx))error.value=e.message;}}
function setBatch(data,initial=false){batch.value=data;if(initial){selected.value=data.rows.filter(r=>!r.errors.length&&r.status!=='success').map(r=>r.row);resolutions.value={};confirmed.value=false;}else selected.value=selected.value.filter(n=>data.rows.some(r=>r.row===n&&r.status!=='success'));sessionInput.value=data.id;sessionStorage.setItem(storageKey.value,data.id);}
async function poll(initial=false,ctx=active){clearTimeout(timer);if(!ctx){ctx=begin(batch.value?.id);}if(!current(ctx)||!ctx.id)return;try{const r=await call(ctx,'/admin/excel-imports/'+ctx.id);pollFailures=0;const previous=batch.value.state;setBatch(r.data,initial||previous==='prechecking'&&r.data.state==='ready');if(r.data.state==='completed'&&previous==='importing')emit('imported');if(['prechecking','importing'].includes(r.data.state))timer=setTimeout(()=>poll(false,ctx),3000);}catch(e){if(!current(ctx)||e.code==='STALE_IMPORT')return;error.value=e.message+'；可用当前批次编号重新读取，无需重新导入';if(![401,403,404,410].includes(e.status)&&++pollFailures<=3)timer=setTimeout(()=>poll(false,ctx),5000);}}
async function upload(file){if(busy.value||running.value||!file)return;if(!/\.zip$/i.test(file.name)||file.size>limits.value.zipBytes){error.value='请选择不超过'+(limits.value.zipBytes/1e9)+'GB的ZIP文件';return;}
 const ctx=begin(batch.value?.state==='uploading'&&batch.value.size===file.size?batch.value.id:null);busy.value=true;error.value='';confirmed.value=false;resolutions.value={};percent.value=0;
 try{
  let data=ctx.id?batch.value:(await call(ctx,'/admin/excel-imports/'+props.type+'/uploads',{method:'POST',data:{name:file.name,size:file.size}})).data;
  setBatch(data);ctx.id=data.id;const chunkSize=4*1024*1024,received=data.received;
  // 已接收区间全部重传，由服务端逐字节比较；不能只凭名称、大小或首块复用。
  const offsets=Array.from({length:Math.ceil(file.size/chunkSize)},(_,i)=>i*chunkSize);
  for(const offset of offsets){if(!current(ctx))return;await new Promise(resolve=>setTimeout(resolve,350));if(!current(ctx))return;progress.value=offset<received?'正在核对已上传ZIP片段':'正在上传ZIP';const result=await call(ctx,'/admin/excel-imports/'+ctx.id+'/chunks/'+offset,{method:'PUT',data:file.slice(offset,Math.min(offset+chunkSize,file.size),'application/octet-stream'),timeout:30000});batch.value.received=result.data.received;batch.value.timings=result.data.timings||{};percent.value=Math.floor(Math.min(offset+chunkSize,file.size)/file.size*100);}
  const r=await call(ctx,'/admin/excel-imports/'+ctx.id+'/precheck',{method:'POST',data:{}});setBatch(r.data);await poll(false,ctx);
 }catch(e){if(current(ctx)&&e.code!=='STALE_IMPORT')error.value=e.message+'；请读取当前批次结果，勿重复确认导入';}finally{if(current(ctx)){busy.value=false;progress.value='';}}
}
function preview(event){upload(event.target.files?.[0]);}
function drop(event){dragging.value=false;upload(event.dataTransfer.files?.[0]);}
async function resume(){const id=sessionInput.value;if(!/^[a-f0-9-]{36}$/.test(id)){error.value='批次编号无效';return;}const ctx=begin();busy.value=true;error.value='';try{const r=await call(ctx,'/admin/excel-imports/'+id);if(r.data.type!==props.type||r.data.id!==id)throw Error('批次类型或编号不匹配');setBatch(r.data,true);ctx.id=id;pollFailures=0;await poll(false,ctx);}catch(e){if(current(ctx)&&e.code!=='STALE_IMPORT'){error.value=e.message;if([404,410].includes(e.status))sessionStorage.removeItem(storageKey.value);}}finally{if(current(ctx))busy.value=false;}}
function choice(row,name,value){resolutions.value={...resolutions.value,[row]:{...resolutions.value[row],[name]:value}};}
async function commit(){if(busy.value||running.value||!count.value||unresolved.value||hasWarnings.value&&!confirmed.value||!batch.value)return;
 const ctx=active||begin(batch.value.id),id=batch.value.id,rows=candidates.value.filter(r=>selected.value.includes(r.row)&&r.status!=='success').map(r=>({row:r.row,duplicateConfirmed:confirmed.value,resolutions:{...resolutions.value[r.row]}}));
 try{await ElMessageBox.confirm('确认新增'+rows.length+'条记录及对应图片？不会覆盖现有记录。','确认ZIP导入',{confirmButtonText:'确认导入',cancelButtonText:'取消',type:'warning'});}catch{return;}
 if(!current(ctx)||batch.value.id!==id||JSON.stringify(rows)!==JSON.stringify(candidates.value.filter(r=>selected.value.includes(r.row)&&r.status!=='success').map(r=>({row:r.row,duplicateConfirmed:confirmed.value,resolutions:{...resolutions.value[r.row]}}))))return;
 await action('commit',{rows},ctx);
}
async function action(name,data={},ctx=active||begin(batch.value?.id)){if(!ctx.id||!current(ctx))return;busy.value=true;error.value='';try{const r=await call(ctx,'/admin/excel-imports/'+ctx.id+'/'+name,{method:'POST',data});setBatch(r.data);await poll(false,ctx);}catch(e){if(current(ctx)&&e.code!=='STALE_IMPORT')error.value=e.message+'；结果待确认，请读取当前批次';}finally{if(current(ctx))busy.value=false;}}
async function precheck(){if(busy.value||running.value)return;await action('precheck');}
async function discard(){if(busy.value||running.value||!batch.value)return;const ctx=begin(batch.value.id);busy.value=true;try{await call(ctx,'/admin/excel-imports/'+ctx.id,{method:'DELETE'});batch.value=null;sessionStorage.removeItem(storageKey.value);sessionInput.value='';invalidate();}catch(e){if(current(ctx))error.value=e.message;}finally{if(current(ctx))busy.value=false;}}
</script>
<template><div class="excel-import-actions"><a :href="'/api/v1/admin/import-templates/'+type" class="el-button" download>下载导入模板</a><el-button :disabled="disabled" @click="show">批量导入</el-button><a :href="'/api/v1/admin/import-examples/'+type" class="example-link" download>下载填写示例</a></div>
<el-dialog v-model="open" title="批量导入" width="min(1220px,96vw)" :close-on-click-modal="!busy" :close-on-press-escape="!busy" destroy-on-close>
 <p>每批最多500条、{{type==='materials'?'5,000':'10,000'}}张图片，单条最多100张。ZIP≤{{limits.zipBytes/1e9}}GB，单图≤15MB；图片按文件名自然排序，第一张为封面。</p>
 <div class="zip-dropzone" :class="{'is-dragging':dragging}" @dragenter.prevent="dragging=true" @dragover.prevent @dragleave.prevent="dragging=false" @drop.prevent.stop="drop"><FileSelect accept=".zip" label="选择ZIP文件" :disabled="busy||running" @change="preview"/><span>或拖入ZIP；根目录包含Excel及“图片/记录完整名称/”文件夹</span></div>
 <section v-if="batch" class="import-progress" aria-live="polite" aria-label="批量导入进度">
  <div class="progress-heading"><strong>1. 上传ZIP</strong><span>{{batch.state==='uploading'?(busy?'正在上传':'上传中断，请重新选择同一ZIP续传'):'上传完成'}} · {{byteText(batch.received)}} / {{byteText(batch.size)}}</span></div>
  <el-progress :percentage="uploadPercent" color="#C4181F" :stroke-width="9"/>
  <template v-if="batch.state!=='uploading'"><div class="progress-heading"><strong>{{['importing','paused','completed'].includes(batch.state)?'3. 正式导入':'2. ZIP预检'}}</strong><span>{{batch.progress?.stage||'等待处理'}}</span></div>
   <el-progress v-if="totals.images||totals.records" :percentage="['ready','completed'].includes(batch.state)?100:workPercent" :status="batch.state==='completed'?(batch.summary.failed?'warning':'success'):undefined" color="#C4181F" :stroke-width="9"/>
   <p v-else class="small">{{batch.progress?.stage||'正在检查ZIP结构'}}，总量确认后显示进度</p>
   <p>已{{checking?'检查':'处理'}}记录 {{batch.progress?.records||0}} / {{totals.records||'待确定'}} · 图片 {{batch.progress?.images||0}} / {{totals.images||'待确定'}}<span v-if="batch.progress?.current"> · {{batch.progress.current}}</span></p>
   <p v-if="['importing','paused','completed'].includes(batch.state)">成功 {{batch.summary.success}}条 · 失败 {{batch.summary.failed}}条 · 已入库 {{batch.summary.completedImages}}张图片</p>
  </template>
  <p v-if="batch.state==='ready'" class="small">预检完成，等待确认导入。上传完成不代表业务数据已保存。</p>
  <p v-if="batch.timings?.uploadMs||batch.timings?.precheckMs||batch.timings?.importMs" class="small">耗时：<span v-if="batch.timings.uploadMs">上传 {{timeText(batch.timings.uploadMs)}} </span><span v-if="batch.timings.precheckMs"> · 预检 {{timeText(batch.timings.precheckMs)}} </span><span v-if="batch.timings.importMs"> · 入库 {{timeText(batch.timings.importMs)}}</span></p>
 </section>
 <div class="form-actions"><el-input v-model="sessionInput" placeholder="批次编号，刷新后可继续读取" aria-label="导入批次编号"/><el-button :disabled="busy||!sessionInput" @click="resume">读取批次结果</el-button></div>
 <el-alert v-if="error||batch?.error" :title="error||batch.error" type="error" :closable="false"/>
 <template v-if="batch"><p role="status">{{({uploading:'待完成上传',prechecking:'预检中',ready:'待确认',importing:'导入中',paused:'已暂停，可继续未完成记录',completed:'已完成',precheck_failed:'预检失败'})[batch.state]}}</p>
 <p>共{{batch.summary.records}}条 · 匹配{{batch.summary.folders}}个文件夹 · {{batch.summary.images}}张图片 · 可直接导入{{batch.summary.valid}}条 · 错误{{batch.summary.errors}}行 · 成功{{batch.summary.success}}条 · 失败{{batch.summary.failed}}条</p>
 <p v-for="w in batch.warnings" :key="w" class="small">{{w}}</p><p v-if="batch.summary.pendingTags.length">待创建字典：{{batch.summary.pendingTags.join('、')}}</p>
 <el-table :data="candidates" max-height="480" row-key="row"><el-table-column width="65" label="选择"><template #default="{row}"><el-checkbox :model-value="selected.includes(row.row)" @change="v=>selected=v?[...selected,row.row]:selected.filter(n=>n!==row.row)" :disabled="busy||running||row.errors.length>0||row.status==='success'" :aria-label="'导入第'+row.row+'行'"/></template></el-table-column><el-table-column prop="row" label="行" width="60"/><el-table-column prop="title" label="名称" min-width="150"/>
 <el-table-column label="自然排序预览" min-width="230"><template #default="{row}"><div class="excel-image-strip"><img v-for="f in row.images" :key="f.key" :src="'/api/v1/admin/excel-imports/'+batch.id+'/images/'+f.key" loading="lazy" :alt="f.name" :title="f.name"/></div><span>共{{row.imageCount}}张（仅预览前3张）</span></template></el-table-column>
 <el-table-column label="检查与关联材料" min-width="280"><template #default="{row}"><p v-for="e in row.errors" :key="e" class="field-error">{{e}}</p><p v-for="w in row.warnings" :key="w" class="small">{{w}}</p><p v-if="row.pendingTags.length">待创建：{{row.pendingTags.join('、')}}</p><div v-for="u in row.unresolved" :key="u.name"><span>{{u.name}} 存在重名，请选择</span><el-select :model-value="resolutions[row.row]?.[u.name]" :disabled="busy||running" :aria-label="'第'+row.row+'行关联材料'+u.name" @change="v=>choice(row.row,u.name,v)"><el-option v-for="c in u.candidates" :key="c.id" :value="c.id" :label="c.title+' / '+(c.category||'无分类')+' / '+(c.brand||'无品牌')+' / ID '+c.id"/></el-select></div></template></el-table-column>
 <el-table-column label="结果" min-width="180"><template #default="{row}"><span v-if="row.status==='success'">已新增 #{{row.result.id}}</span><span v-else-if="row.error" class="field-error">{{row.error}}</span><span v-else>{{row.errors.length?'需修正文件':row.unresolved.length?'待选择关联':'待确认'}}</span></template></el-table-column></el-table>
 <el-checkbox v-if="hasWarnings" v-model="confirmed" :disabled="busy||running">已检查同名提醒，确认仅新增、不覆盖</el-checkbox>
 </template>
 <template #footer><el-button :disabled="busy" @click="open=false">{{running?'关闭并在后台继续':'关闭'}}</el-button><el-button v-if="batch&&!running" :disabled="busy" @click="discard">清理此批暂存</el-button><el-button v-if="['precheck_failed','ready'].includes(batch?.state)&&!batch?.summary?.success" :disabled="busy" @click="precheck">重新预检</el-button><el-button type="primary" :loading="busy||running" :disabled="busy||running||!['ready','paused','completed'].includes(batch?.state)||!count||unresolved||(hasWarnings&&!confirmed)" @click="commit">确认导入{{count}}条</el-button></template>
</el-dialog></template>
<style scoped>.excel-import-actions{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap}.excel-import-actions .el-button{margin:0;text-decoration:none}.example-link{font-size:12px;color:#C4181F}.excel-image-strip{display:flex;gap:5px;max-width:240px}.excel-image-strip img{width:68px;height:55px;object-fit:contain;background:#f6f2ed}.field-error{color:#C4181F}.form-actions{margin:12px 0}.form-actions .el-input{max-width:370px}.zip-dropzone{border:1px dashed #b9afa7;border-radius:10px;padding:16px;display:flex;gap:14px;align-items:center;flex-wrap:wrap;background:#faf8f5}.zip-dropzone.is-dragging{border-color:#C4181F;background:#fff0f0}</style>
<style scoped>.import-progress{margin:14px 0;padding:14px 16px;border:1px solid #ece5df;border-radius:10px;background:#faf8f5}.progress-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:8px 0}.progress-heading strong{color:#842028}.import-progress p{margin:8px 0;font-size:13px;overflow-wrap:anywhere}</style>
