<script setup>
import {computed,ref,onBeforeUnmount} from 'vue';
import {ElMessageBox} from 'element-plus';
import {request} from '../api/request.js';
import {identityRevision} from '../state/session.js';
const props=defineProps({type:{type:String,required:true},disabled:Boolean});
const emit=defineEmits(['imported']);
const open=ref(false),busy=ref(false),batch=ref(null),error=ref(''),selected=ref([]),resolutions=ref({}),confirmed=ref(false),progress=ref(''),fileInput=ref(),sessionInput=ref('');
const candidates=computed(()=>batch.value?.rows||[]),count=computed(()=>selected.value.length);
const hasWarnings=computed(()=>candidates.value.some(r=>selected.value.includes(r.row)&&r.warnings.length));
const unresolved=computed(()=>candidates.value.some(r=>selected.value.includes(r.row)&&r.unresolved.some(u=>!resolutions.value[r.row]?.[u.name])));
const templateURL=computed(()=>'/api/v1/admin/import-templates/'+props.type);
const storageKey=computed(()=>'mmj_excel_import_'+props.type);
let disposed=false;
onBeforeUnmount(()=>{disposed=true;});
function show(){open.value=true;sessionInput.value=sessionStorage.getItem(storageKey.value)||'';}
function setBatch(data){batch.value=data;selected.value=data.rows.filter(r=>!r.errors.length&&r.status!=='success').map(r=>r.row);sessionInput.value=data.id;sessionStorage.setItem(storageKey.value,data.id);}
async function preview(event){const file=event.target.files?.[0];event.target.value='';if(!file)return;if(!file.name.toLowerCase().endsWith('.xlsx')||file.size>50_000_000){error.value='请选择不超过50MB的xlsx文件';return;}
 const revision=identityRevision();busy.value=true;error.value='';confirmed.value=false;resolutions.value={};progress.value='正在解析字段及嵌入图片…';
 try{const data=new FormData();data.append('file',file);const r=await request('/admin/excel-imports/'+props.type+'/preview',{method:'POST',data,timeout:180000});if(!disposed&&revision===identityRevision())setBatch(r.data);}catch(e){error.value=e.message;}finally{busy.value=false;progress.value='';}
}
async function resume(){if(!/^[a-f0-9-]{36}$/.test(sessionInput.value)){error.value='批次编号无效';return;}busy.value=true;error.value='';try{const r=await request('/admin/excel-imports/'+sessionInput.value);if(r.data.type!==props.type)throw Error('批次类型不匹配');setBatch(r.data);}catch(e){error.value=e.message;}finally{busy.value=false;}}
function chosen(row){return !row.errors.length&&row.status!=='success';}
function choice(row,name,value){resolutions.value={...resolutions.value,[row]:{...resolutions.value[row],[name]:value}};}
async function commit(){
 if(busy.value||!count.value||unresolved.value||hasWarnings.value&&!confirmed.value)return;
 try{await ElMessageBox.confirm('确认新增'+count.value+'条记录及对应图片？不会覆盖同名内容。','确认Excel导入',{confirmButtonText:'确认导入',cancelButtonText:'取消',type:'warning'});}catch{return;}
 busy.value=true;error.value='';const revision=identityRevision();let successes=0;
 try{
  const rows=candidates.value.filter(r=>selected.value.includes(r.row));
  for(const [i,row]of rows.entries()){
   if(disposed||revision!==identityRevision())break;progress.value='正在导入 '+(i+1)+' / '+rows.length+'（第'+row.row+'行）';
   try{const r=await request('/admin/excel-imports/'+batch.value.id+'/rows/'+row.row,{method:'POST',data:{duplicateConfirmed:confirmed.value,resolutions:resolutions.value[row.row]||{}},timeout:30000});row.status='success';row.result=r.data;row.error='';successes++;}
   catch(e){row.status='failed';row.error=e.message;if([401,403,503].includes(e.status)||['TIMEOUT','NETWORK_ERROR'].includes(e.code)){error.value='操作已暂停：'+e.message+'。请读取此批次结果，不要重新上传同一文件。';break;}}
  }
  selected.value=candidates.value.filter(r=>r.status==='failed'&&!r.errors.length).map(r=>r.row);
  progress.value='本次成功'+successes+'条；请核对逐行结果。';if(successes)emit('imported');
 }finally{busy.value=false;}
}
async function close(done){if(busy.value)return;done();}
</script>
<template><div class="excel-import-actions"><a :href="templateURL" class="el-button" download>下载导入模板</a><el-button :disabled="disabled" @click="show">Excel批量导入</el-button></div>
<el-dialog v-model="open" title="Excel批量导入" width="min(1220px,96vw)" :before-close="close" :close-on-click-modal="!busy" :close-on-press-escape="!busy" destroy-on-close>
 <p>仅读取“导入数据”。每批最多100条、200张图片，xlsx≤50MB。第一张图片自动作为封面；默认只新增。</p>
 <div class="form-actions"><input ref="fileInput" type="file" accept=".xlsx" :disabled="busy" aria-label="选择Excel导入文件" @change="preview"/><el-input v-model="sessionInput" :disabled="busy" placeholder="当前批次编号，可刷新后继续查询" aria-label="导入批次编号"/><el-button :disabled="busy||!sessionInput" @click="resume">读取批次结果</el-button></div>
 <el-alert v-if="error" :title="error" type="error" :closable="false"/><p v-if="progress" role="status">{{progress}}</p>
 <template v-if="batch"><p>共{{batch.summary.records}}条 · {{batch.summary.images}}张图片 · 预检可直接导入{{batch.summary.valid}}条 · 错误{{batch.summary.errors}}行</p><p v-if="batch.summary.pendingTags.length">待创建普通标签：{{batch.summary.pendingTags.join('、')}}</p>
 <el-table :data="candidates" max-height="530" row-key="row"><el-table-column width="65" label="选择"><template #default="{row}"><el-checkbox :model-value="selected.includes(row.row)" @change="v=>selected=v?[...selected,row.row]:selected.filter(n=>n!==row.row)" :disabled="busy||!chosen(row)" :aria-label="'导入第'+row.row+'行'"/></template></el-table-column><el-table-column prop="row" label="行" width="60"/><el-table-column prop="title" label="名称" min-width="150"/>
 <el-table-column label="图片（从左到右）" min-width="230"><template #default="{row}"><div class="excel-image-strip"><img v-for="f in row.images" :key="f.key" :src="'/api/v1/admin/excel-imports/'+batch.id+'/images/'+f.key" loading="lazy" :alt="'第'+row.row+'行预检图片'"/></div><span>{{row.images.length}}张</span></template></el-table-column>
 <el-table-column label="检查与关联材料" min-width="280"><template #default="{row}"><p v-for="e in row.errors" :key="e" class="field-error">{{e}}</p><p v-for="w in row.warnings" :key="w" class="small">{{w}}</p><p v-if="row.pendingTags.length">待创建：{{row.pendingTags.join('、')}}</p><div v-for="u in row.unresolved" :key="u.name"><span>{{u.name}} 存在重名，请明确选择</span><el-select :model-value="resolutions[row.row]?.[u.name]" :disabled="busy" :aria-label="'第'+row.row+'行关联材料'+u.name" @change="v=>choice(row.row,u.name,v)"><el-option v-for="c in u.candidates" :key="c.id" :value="c.id" :label="c.title+' / '+(c.category||'无分类')+' / '+(c.brand||'无品牌')+' / ID '+c.id"/></el-select></div></template></el-table-column>
 <el-table-column label="结果" min-width="180"><template #default="{row}"><span v-if="row.status==='success'">已新增 #{{row.result.id}}</span><span v-else-if="row.error" class="field-error">{{row.error}}</span><span v-else>{{row.errors.length?'需修正文件':row.unresolved.length?'待选择关联':'待确认'}}</span></template></el-table-column></el-table>
 <el-checkbox v-if="hasWarnings" v-model="confirmed" :disabled="busy">我已检查重复及图片布局提醒，确认仅新增、不覆盖</el-checkbox>
 </template>
 <template #footer><el-button :disabled="busy" @click="open=false">关闭</el-button><el-button type="primary" :loading="busy" :disabled="busy||!count||unresolved||(hasWarnings&&!confirmed)" @click="commit">确认导入{{count}}条</el-button></template>
</el-dialog></template>
<style scoped>.excel-import-actions{display:inline-flex;align-items:center;gap:8px}.excel-import-actions .el-button{margin:0;text-decoration:none}.excel-image-strip{display:flex;gap:5px;max-width:240px;overflow-x:auto}.excel-image-strip img{width:72px;height:58px;object-fit:contain;flex:none;background:#f6f2ed}.field-error{color:#C4181F}.form-actions .el-input{max-width:370px}</style>
