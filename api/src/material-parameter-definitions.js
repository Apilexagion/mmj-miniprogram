// 稳定字段合同；值不携带HTML、脚本或任意JSON。单位未知时不猜填。
export const materialParameterDefinitions=Object.freeze([
 ['code','商品编码'],['sourceProductId','来源商品ID',true],['sourceCategory','来源分类'],['series','系列'],['specification','规格原值'],['model','型号'],['productMaterial','产品材质'],['surfaceProcess','表面工艺'],['color','颜色'],['piecesPerBox','每箱数量',false,'decimal'],['price','参考单价',true,'decimal'],['priceUnit','计价单位'],['boxPrice','箱价',true,'decimal'],['sourceStock','来源库存',true,'decimal'],['skuUnits','包装/单位明细',true,'text',4000],['sourceExtra','来源其他参数',true,'text',4000],['standard','来源Standard原值',true],['type','来源Type原值',true],['proArea','来源ProArea原值',true],['usefulLifeDay','来源UsefulLifeDay原值',true],['usefulLifeMonth','来源UsefulLifeMonth原值',true],['pointsRate','来源PointsRate原值',true],['baseUnit','来源BaseUnit原值',true],['productCarCount','来源ProductCarCount原值',true],['saleCount','来源SaleCount原值',true],['isCanBuy','来源ProductIsCanBuy原值',true],['enableMOQ','来源EnableMOQ原值',true],['enableNoStock','来源EnableNoStock原值',true],['normalizedSpecification','规范化规格'],['skuCount','单位数量',false,'integer']
].map(([key,label,sensitive=false,valueType='text',maxLength=300])=>Object.freeze({key,label,unit:'',sensitive,valueType,maxLength})));
export const defaultMaterialVisibleKeys=Object.freeze(materialParameterDefinitions.filter(d=>!d.sensitive).map(d=>d.key));
export const materialParameterHeaders=Object.freeze(['型号（材料名称）',...materialParameterDefinitions.map(d=>d.label)]);
const fields=new Map(materialParameterDefinitions.map(d=>[d.key,d]));
const invalid=message=>{throw Object.assign(Error(message),{code:'INVALID_MATERIAL_PARAMETERS'});};
export function normalizeMaterialParameters(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||![Object.prototype,null].includes(Object.getPrototypeOf(input)))invalid('材料参数必须为对象');
 if(Object.keys(input).some(key=>!fields.has(key)))invalid('材料参数含未知字段');
 const out={};
 for(const d of materialParameterDefinitions){
  if(!Object.hasOwn(input,d.key)||input[d.key]===null||input[d.key]==='')continue;
  if(typeof input[d.key]!=='string')invalid(d.label+'必须为文本');
  let value=input[d.key].trim();if(!value)continue;
  if([...value].length>d.maxLength||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))invalid(d.label+'超过长度或含控制字符');
  if(d.valueType!=='text'){
   const signed=d.key==='sourceStock',pattern=signed?/^-?\d{1,12}(?:\.\d{1,6})?$/:/^\d{1,12}(?:\.\d{1,6})?$/;
   if(!pattern.test(value)||d.valueType==='integer'&&value.includes('.'))invalid(d.label+'须为'+(signed?'':'非负')+'十进制'+(d.valueType==='integer'?'整数':'数'));
   const negative=value.startsWith('-'),[whole,fraction='']=(negative?value.slice(1):value).split('.');const decimal=fraction.replace(/0+$/,'');value=whole.replace(/^0+(?=\d)/,'')+(decimal?'.'+decimal:'');if(negative&&value!=='0')value='-'+value;
  }
  out[d.key]=value;
 }
 if(Buffer.byteLength(JSON.stringify(out))>16384)invalid('材料参数总大小超过16KB');return out;
}
export function normalizeMaterialVisibleKeys(input){
 if(!Array.isArray(input)||input.length>fields.size||input.some(key=>typeof key!=='string'||!fields.has(key))||new Set(input).size!==input.length)invalid('展示字段无效或重复');
 const selected=new Set(input);return materialParameterDefinitions.filter(d=>selected.has(d.key)).map(d=>d.key);
}
export function publicMaterialParameters(parameters,visibleKeys){
 const visible=new Set(visibleKeys);return materialParameterDefinitions.filter(d=>visible.has(d.key)&&Object.hasOwn(parameters,d.key)).map(d=>({key:d.key,label:d.label,value:parameters[d.key],unit:d.unit}));
}
