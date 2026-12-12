import {ApiError} from '../api/request.js';
const bad=message=>new ApiError('INVALID_MATERIAL_PARAMETERS',message);
const keyPattern=/^[a-z][a-zA-Z0-9_]{0,63}$/;
const safeText=(value,max)=>typeof value==='string'&&[...value].length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
export function parameterValues(value={}){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length>100)throw bad('材料参数须为有效的字段集合');
 const entries=Object.entries(value).map(([key,text])=>{
  if(!keyPattern.test(key)||text!==null&&!safeText(text,4000))throw bad('材料参数字段无效，请检查内容和字符上限');
  return[key,text===null?'':text.trim()];
 }).filter(([,text])=>text!=='').sort(([a],[b])=>a.localeCompare(b));
 const next=Object.fromEntries(entries);
 if(new TextEncoder().encode(JSON.stringify(next)).byteLength>16384)throw bad('材料参数总量最多16KB，请缩短内容');
 return next;
}
export function parameterSettings(result){
 const data=result?.data;
 if(!data||!Number.isSafeInteger(data.version)||data.version<1||!Array.isArray(data.definitions)||data.definitions.length>100||!Array.isArray(data.visibleKeys)||typeof result.etag!=='string'||!result.etag)throw bad('展示字段设置响应无效，请重新读取');
 const keys=new Set(),definitions=data.definitions.map(row=>{
  if(!row||!keyPattern.test(row.key)||keys.has(row.key)||!safeText(row.label,80)||!row.label.trim()||!safeText(row.unit,40)||typeof row.sensitive!=='boolean'||!['text','decimal','integer'].includes(row.valueType)||!Number.isInteger(row.maxLength)||row.maxLength<1||row.maxLength>4000)throw bad('材料字段定义无效，请重新读取');
  keys.add(row.key);return{...row,key:row.key,label:row.label,unit:row.unit,sensitive:row.sensitive};
 });
 if(data.visibleKeys.some(key=>!keys.has(key))||new Set(data.visibleKeys).size!==data.visibleKeys.length)throw bad('展示字段选择无效，请重新读取');
 return{...data,definitions,visibleKeys:[...data.visibleKeys],etag:result.etag};
}
export function selectedParameterKeys(keys,definitions){
 if(!Array.isArray(keys)||new Set(keys).size!==keys.length||keys.some(key=>!definitions.some(row=>row.key===key)))throw bad('请选择有效且不重复的展示字段');
 return definitions.filter(row=>keys.includes(row.key)).map(row=>row.key);
}
export function previewParameters(values,settings){
 if(!settings)return[];
 return settings.definitions.filter(row=>settings.visibleKeys.includes(row.key)&&typeof values?.[row.key]==='string'&&values[row.key].trim()!=='').map(row=>({key:row.key,label:row.label,value:values[row.key].trim(),unit:row.unit}));
}
export function validateParameterValues(values,definitions){
 const next=parameterValues(values);
 for(const[key,value]of Object.entries(next)){
  const field=definitions.find(row=>row.key===key);
  if(!field)throw bad('包含当前不支持的材料参数，请重新读取');
  if([...value].length>(field.maxLength||300))throw bad(field.label+'超过字符上限');
  const signed=key==='sourceStock',decimalPattern=signed?/^-?\d{1,12}(?:\.\d{1,6})?$/:/^\d{1,12}(?:\.\d{1,6})?$/;
  if(field.valueType!=='text'&&!decimalPattern.test(value))throw bad(field.label+'须为'+(signed?'':'非负')+'十进制数，最多12位整数及6位小数');
  if(field.valueType==='integer'&&!/^\d{1,12}$/.test(value))throw bad(field.label+'须为非负整数');
 }
 return next;
}
