import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import path from 'node:path';
import {unzipSync} from 'fflate';
import {XMLParser} from 'fast-xml-parser';
import {materialParameterHeaders,materialParameterDefinitions,normalizeMaterialParameters} from './material-parameter-definitions.js';

export const excelHeaders={materials:['型号（材料名称）','详细介绍','一级分类','二级分类/规格组','品牌','规格/尺寸','材质/类型','内容标签'],plans:['方案名称','公开简介','详细介绍','场景','装修风格','普通标签','关联材料']};
const array=x=>x==null?[]:Array.isArray(x)?x:[x];
const value=x=>x&&typeof x==='object'?String(x['#text']??''):String(x??'');
const fail=message=>{throw Error(message);};
const crcTable=Array.from({length:256},(_,i)=>{let n=i;for(let k=0;k<8;k++)n=(n>>>1)^((n&1)?0xedb88320:0);return n>>>0;});
const crc32=bytes=>{let n=0xffffffff;for(const b of bytes)n=(n>>>8)^crcTable[(n^b)&255];return (n^0xffffffff)>>>0;};
const parser=new XMLParser({ignoreAttributes:false,attributeNamePrefix:'@',removeNSPrefix:true,parseTagValue:false,parseAttributeValue:false,trimValues:false,processEntities:true});
function unzip(bytes){
 const b=Buffer.from(bytes);if(b.length>8_000_000)fail('参数Excel文件超过8MB');
 let e=b.length-22;for(;e>=Math.max(0,b.length-65558)&&b.readUInt32LE(e)!==0x06054b50;e--);if(e<0||e<Math.max(0,b.length-65558))fail('不是完整xlsx文件');
 if(b.readUInt16LE(e+4)||b.readUInt16LE(e+6)||b.readUInt16LE(e+8)!==b.readUInt16LE(e+10)||b.readUInt16LE(e+10)>2500)fail('不支持分卷、ZIP64或过多文件');
 const count=b.readUInt16LE(e+10),sizes=new Map(),checksums=new Map();let p=b.readUInt32LE(e+16),total=0;
 for(let i=0;i<count;i++){
  if(p+46>b.length||b.readUInt32LE(p)!==0x02014b50)fail('Excel压缩目录损坏');
  const n=b.readUInt16LE(p+28),extra=b.readUInt16LE(p+30),comment=b.readUInt16LE(p+32),compressed=b.readUInt32LE(p+20),size=b.readUInt32LE(p+24),method=b.readUInt16LE(p+10);
  if(p+46+n+extra+comment>e||n>1024||(b.readUInt16LE(p+8)&1)||![0,8].includes(method)||size>16_000_000||compressed>b.length||(total+=size)>128_000_000)fail('压缩包加密、格式或解压大小超出限制');
  const name=b.subarray(p+46,p+46+n).toString('utf8');
  if(!name||name.includes('\\')||name.startsWith('/')||name.split('/').includes('..')||name.includes('\0')||sizes.has(name))fail('压缩包路径或重复条目无效');
  sizes.set(name,size);checksums.set(name,b.readUInt32LE(p+16));p+=46+n+extra+comment;
 }
 const files=unzipSync(new Uint8Array(b),{filter:f=>{if(!sizes.has(f.name)||sizes.get(f.name)!==f.originalSize||f.originalSize>16_000_000)fail('压缩包大小声明不一致');return true;}});
 for(const [name,data]of Object.entries(files))if(data.length!==sizes.get(name)||crc32(data)!==checksums.get(name))fail('压缩包文件长度或校验和不一致');
 return files;
}
export function parseExcel(bytes,type){
 if(!excelHeaders[type])fail('不支持的导入类型');const files=unzip(bytes);
 const xml=name=>{
  const data=files[name];if(!data||data.length>8_000_000)fail('Excel必需XML缺失或过大');
  const source=new TextDecoder('utf-8',{fatal:true}).decode(data);
  if(/<!DOCTYPE|<!ENTITY/i.test(source))fail('Excel含不允许的实体声明');
  // fast-xml-parser在当前配置下保留数字实体。仅还原OOXML的换行字符引用，
  // 不对单元格文字做HTML反转义；&amp;#10;等真实字面文本仍保持原状。
  return parser.parse(source.replace(/&#(?:0*(10|13)|x0*([ad]));/gi,(_m,decimal,hex)=>String.fromCharCode(decimal?Number(decimal):parseInt(hex,16))));
 };
 const relative=(base,target)=>{
  if(typeof target!=='string'||/^[a-z]+:/i.test(target)||target.includes('\\'))fail('不允许外部媒体链接');
  const result=target.startsWith('/')?target.slice(1):path.posix.normalize(path.posix.join(path.posix.dirname(base),target));
  if(result.startsWith('../')||!result.startsWith('xl/'))fail('Excel引用路径无效');return result;
 };
 const rels=base=>{
  const file=path.posix.join(path.posix.dirname(base),'_rels',path.posix.basename(base)+'.rels');
  return files[file]?array(xml(file).Relationships?.Relationship):[];
 };
 if(Object.keys(files).some(n=>/vbaProject|cellimages|richData|oleObject|embeddings/i.test(n)))fail('含宏、专属单元格图片或嵌入对象，请改用浮动PNG/JPEG/WebP图片');
 const sheets=array(xml('xl/workbook.xml').workbook?.sheets?.sheet),sheet=sheets.find(s=>s['@name']==='导入数据');
 if(!sheet||sheets.filter(s=>s['@name']==='导入数据').length!==1)fail('必须包含唯一的“导入数据”工作表');
 const bookRel=rels('xl/workbook.xml').find(r=>r['@Id']===sheet['@id']);if(!bookRel||bookRel['@TargetMode']==='External')fail('工作表引用无效');
 const sheetPath=relative('xl/workbook.xml',bookRel['@Target']),sheetXML=xml(sheetPath).worksheet;
 if(sheetXML.mergeCells)fail('导入数据表不允许合并单元格');
 const strings=files['xl/sharedStrings.xml']?array(xml('xl/sharedStrings.xml').sst?.si).map(s=>s.t!==undefined?value(s.t):array(s.r).map(r=>value(r.t)).join('')):[];
 const cellValue=c=>{
  if(c.f!==undefined)fail('导入表含公式，请转换为文本或浮动图片');
  if(c['@t']==='s'){const i=Number(value(c.v));if(!Number.isInteger(i)||i<0||i>=strings.length)fail('共享字符串索引损坏');return strings[i];}
  if(c['@t']==='inlineStr')return c.is?.t!==undefined?value(c.is.t):array(c.is?.r).map(r=>value(r.t)).join('');
  if(['e','b'].includes(c['@t']))fail('业务字段不支持错误值或布尔类型');return value(c.v);
 };
 const column=s=>{let n=0;for(const ch of s)n=n*26+ch.charCodeAt(0)-64;return n-1;};
 const rows=new Map(),numericModels=new Set();let cellCount=0;
 for(const row of array(sheetXML.sheetData?.row))for(const c of array(row.c)){
  if(++cellCount>50000)fail('Excel单元格过多，请分批导入');
  const ref=/^([A-Z]{1,3})([1-9]\d*)$/.exec(c['@r']||'');if(!ref)fail('单元格地址无效');
  const r=Number(ref[2]),col=column(ref[1]);if(col>16383||r>10000)fail('单元格超出导入范围');
  const v=cellValue(c);if(type==='materials'&&r>1&&col===0&&v.trim()&&!['str','s','inlineStr'].includes(c['@t']))numericModels.add(r);
  if(!rows.has(r))rows.set(r,new Map());if(rows.get(r).has(col))fail('重复单元格地址');rows.get(r).set(col,v);
 }
 const headers=excelHeaders[type],imageCol=headers.length,head=rows.get(1);
 if(!head||headers.some((h,i)=>head.get(i)?.trim()!==h))fail('表头与已确认模板不一致，请下载对应模板');
 for(const [col,v]of head)if(col>=imageCol&&v.trim())fail('不需要图片或排序列，请使用最新版模板');
 const result=new Map();
 for(const [row,cells]of rows)if(row!==1&&[...cells.values()].some(v=>v.trim())){
  const errors=[],warnings=[];if(numericModels.has(row))errors.push('型号单元格须设为文本，请从原始型号重新填写，避免前导零或科学计数丢失');for(const [col,v]of cells)if(col>=imageCol&&v.trim())errors.push('存在多余业务列，请使用最新版模板');
  const values=headers.slice(0,imageCol).map((_,i)=>cells.get(i)||'');
  if(type==='materials'&&/^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(values[0]))errors.push('型号为科学计数法，请恢复原始型号并设置文本格式');
  result.set(row,{row,values,errors,warnings,images:[]});
 }
 const drawing=sheetXML.drawing;if(array(drawing).length>1)fail('多个绘图集合暂不支持，请使用普通浮动图片');
 if(drawing)fail('Excel只填写业务参数，请将图片放入ZIP内同名文件夹');
 const records=[...result.values()].sort((a,b)=>a.row-b.row);if(!records.length||records.length>500)fail('每批需有1～500条业务记录');
 if(type==='materials'){
  const parameterSheets=sheets.filter(s=>s['@name']==='材料参数');if(parameterSheets.length>1)fail('材料参数工作表必须唯一');
  if(parameterSheets.length){
   const rel=rels('xl/workbook.xml').find(r=>r['@Id']===parameterSheets[0]['@id']);if(!rel||rel['@TargetMode']==='External')fail('材料参数工作表引用无效');
   const extra=xml(relative('xl/workbook.xml',rel['@Target'])).worksheet;
   if(extra.mergeCells||extra.drawing)fail('材料参数工作表不允许合并单元格或绘图');
   const paramRows=new Map();
   for(const row of array(extra.sheetData?.row))for(const c of array(row.c)){
    if(++cellCount>50000)fail('Excel单元格过多，请分批导入');
    const ref=/^([A-Z]{1,3})([1-9]\d*)$/.exec(c['@r']||'');if(!ref)fail('材料参数单元格地址无效');
    const rowNumber=Number(ref[2]),col=column(ref[1]);if(rowNumber>10000||col>16383)fail('材料参数单元格超出范围');
    if(!paramRows.has(rowNumber))paramRows.set(rowNumber,new Map());const cells=paramRows.get(rowNumber);if(cells.has(col))fail('材料参数存在重复单元格');
    cells.set(col,cellValue(c));
    if(rowNumber>1&&[0,1,2].includes(col)&&value(c.v).trim()&&!['str','s','inlineStr'].includes(c['@t']))fail('材料参数名称和商品编码/来源ID须为文本');
   }
   const header=paramRows.get(1);if(!header||materialParameterHeaders.some((label,i)=>header.get(i)?.trim()!==label)||[...header].some(([i,v])=>i>=materialParameterHeaders.length&&v.trim()))fail('材料参数表头与固定字段定义不一致');
   const byTitle=new Map(),seen=new Set();for(const record of records){const title=record.values[0].trim();if(byTitle.has(title))fail('材料参数无法关联同名导入记录');byTitle.set(title,record);}
   let count=0;
   for(const [rowNumber,cells]of paramRows){
    if(rowNumber===1||![...cells.values()].some(v=>v.trim()))continue;if(++count>500)fail('材料参数每批最多500行');
    if([...cells].some(([i,v])=>i>=materialParameterHeaders.length&&v.trim()))fail('材料参数含未知列');
    const title=(cells.get(0)||'').trim();if(!title||seen.has(title))fail('材料参数名称缺失或重复');seen.add(title);
    const record=byTitle.get(title);if(!record)fail('材料参数存在无对应导入记录的名称：'+title);
    const params=Object.fromEntries(materialParameterDefinitions.map((d,i)=>[d.key,cells.get(i+1)||'']));
    try{record.parameters=normalizeMaterialParameters(params);}catch(e){fail('材料参数第'+rowNumber+'行：'+e.message);}
   }
  }
 }
 for(const row of records)row.images.sort((a,b)=>a.col-b.col);
 return records;
}
export function readExcel(bytes,type){
 return new Promise((resolve,reject)=>{
  const worker=new Worker(new URL(import.meta.url),{workerData:{bytes,type},resourceLimits:{maxOldGenerationSizeMb:256,maxYoungGenerationSizeMb:16}});let done=false;
  const finish=(e,data)=>{if(done)return;done=true;clearTimeout(timer);void worker.terminate();e?reject(Error(e)):resolve(data);};
  const timer=setTimeout(()=>finish('Excel解析超时，请缩小文件后重试'),15000);
  worker.once('message',r=>finish(r.error,r.rows));worker.once('error',()=>finish('Excel文件无法安全解析'));worker.once('exit',()=>finish('Excel解析意外终止'));
 });
}
if(!isMainThread){try{parentPort.postMessage({rows:parseExcel(workerData.bytes,workerData.type)});}catch(e){parentPort.postMessage({error:e.message});}}
