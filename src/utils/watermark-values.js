import {ApiError} from '../api/request.js';
import {requireId} from './material-values.js';
import {beijingInputUTC,utcInstant} from './display-time.js';

export const watermarkPositions={
 'top-left':'左上','top':'上中','top-right':'右上',
 'left':'左中','center':'居中','right':'右中',
 'bottom-left':'左下','bottom':'下中','bottom-right':'右下'
};
export const defaultWatermarkRule=Object.freeze({type:'image',position:'center',x:50,y:50,opacity:28,scale:24,marginX:3,marginY:3,mode:'single',spacing:40,rotation:0,text:'美美佳',textSize:5,textColor:'#FFFFFF',textBold:false,textItalic:false});
const invalid=message=>{throw new ApiError('INVALID_WATERMARK',message);};
const bounds={opacity:[1,100],scale:[5,300],marginX:[0,25],marginY:[0,25],spacing:[0,200],rotation:[-180,180]};
export function watermarkRule(value){
 if(!value||!(Object.hasOwn(watermarkPositions,value.position)||value.position==='custom')||!['single','tile'].includes(value.mode))invalid('请选择有效的水印位置与排列方式');
 const source={...defaultWatermarkRule,...value};
 if(!['image','text'].includes(source.type))invalid('请选择图片水印或文字水印');
 const rule={type:source.type,position:source.position,mode:source.mode};
 for(const[key,[min,max]]of Object.entries(bounds)){if(!Number.isInteger(value[key])||value[key]<min||value[key]>max)invalid('水印参数超出范围，请检查后重试');rule[key]=value[key];}
 for(const key of ['x','y']){const coordinate=source[key];if(!Number.isFinite(coordinate)||coordinate<0||coordinate>100||Math.abs(coordinate*100-Math.round(coordinate*100))>1e-7)invalid('自定义位置须为0到100，最多保留两位小数');rule[key]=Math.round(coordinate*100)/100;}
 if(typeof source.text!=='string')invalid('文字水印内容无效');
 source.text=source.text.replace(/\r\n?|\u2028|\u2029/g,'\n');
 if(Array.from(source.text).length>100||source.text.split('\n').length>3||/[\p{Cc}\p{Cf}\p{Cs}]/u.test(source.text.replace(/\n/g,'')))invalid('文字水印最多100个字符、三行，不支持控制字符或不可见格式字符');
 if(source.type==='text'&&!/[^\p{White_Space}\p{M}]/u.test(source.text))invalid('请输入可见文字，不能仅使用空白或组合标记');
 if(!Number.isInteger(source.textSize)||source.textSize<2||source.textSize>15||typeof source.textColor!=='string'||!/^#[0-9a-f]{6}$/i.test(source.textColor)||typeof source.textBold!=='boolean'||typeof source.textItalic!=='boolean')invalid('请检查文字水印的字号、颜色和样式');
 Object.assign(rule,{text:source.text,textSize:source.textSize,textColor:source.textColor.toUpperCase(),textBold:source.textBold,textItalic:source.textItalic});
 return rule;
}
// 布局只接受同源预览接口返回的真实PNG像素，不接受远程图片地址或SVG。
const validPreviewPNG=value=>typeof value==='string'&&value.length>=12&&value.length<=32*1024*1024&&value.length%4===0&&/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value);
export function watermarkPreviewLayoutDTO(result,rule){
 const value=result?.data;
 if(!value||['width','height','markWidth','markHeight'].some(key=>!Number.isInteger(value[key])||value[key]<1||value[key]>20000)||['left','top'].some(key=>!Number.isInteger(value[key])||value[key]<0)||value.markWidth>value.width||value.markHeight>value.height||value.left+value.markWidth>value.width||value.top+value.markHeight>value.height)invalid('水印预览布局无效，请重新预览');
 if(!validPreviewPNG(value.pngBase64))invalid('水印预览图层无效，请重新预览');
 if(Object.hasOwn(value,'placement')){
  const p=value.placement,keys=['left','top','width','height','imageWidth','imageHeight','rotation','pngBase64'];
  if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).length!==keys.length||keys.some(key=>!Object.hasOwn(p,key))||(rule&&(rule.type!=='image'||rule.mode!=='single'))||keys.filter(key=>key!=='pngBase64').some(key=>!Number.isSafeInteger(p[key]))||['width','height','imageWidth','imageHeight'].some(key=>p[key]<1)||p.imageWidth>Math.ceil(value.width*3)||p.imageHeight>p.imageWidth*2048||p.rotation < -180||p.rotation>180||!validPreviewPNG(p.pngBase64))invalid('图片水印完整图层无效，请重新预览');
  const angle=p.rotation*Math.PI/180,cos=Math.abs(Math.cos(angle)),sin=Math.abs(Math.sin(angle));
  if(Math.abs(p.width-Math.ceil(p.imageWidth*cos+p.imageHeight*sin))>1||Math.abs(p.height-Math.ceil(p.imageWidth*sin+p.imageHeight*cos))>1)invalid('图片水印旋转布局无效，请重新预览');
  const dx=value.width-p.width,dy=value.height-p.height,left=Math.max(0,p.left),top=Math.max(0,p.top),right=Math.min(value.width,p.left+p.width),bottom=Math.min(value.height,p.top+p.height);
  if(p.left<Math.min(0,dx)||p.left>Math.max(0,dx)||p.top<Math.min(0,dy)||p.top>Math.max(0,dy)||right<=left||bottom<=top||value.left!==left||value.top!==top||value.markWidth!==right-left||value.markHeight!==bottom-top)invalid('图片水印裁切布局无效，请重新预览');
 }
 return {...value};
}
export function watermarkSettingsDTO(result){
 const value=result?.data,version=value?.version,etag=result?.etag||value?.etag;
 if(!Number.isSafeInteger(version)||version<0||etag!==`"watermark-v${version}"`)invalid('水印设置版本无效，请重新读取');
 const rule=watermarkRule(value.rule),source=value.template;
 const sha256=source?.sha256||source?.hash,isDefault=typeof source?.isDefault==='boolean'?source.isDefault:source?.source==='builtin';
 if(!source||typeof sha256!=='string'||!/^[a-fA-F0-9]{64}$/.test(sha256)||!(typeof source.isDefault==='boolean'||['builtin','uploaded'].includes(source.source)))invalid('水印文件信息不完整，请重新读取');
 if(['width','height'].some(key=>Object.hasOwn(source,key)&&(!Number.isInteger(source[key])||source[key]<1)))invalid('水印文件尺寸无效，请重新读取');
 const template={...source,sha256,isDefault,name:source.name||(isDefault?'系统默认水印':'已上传PNG水印'),width:Number.isInteger(source.width)&&source.width>0?source.width:null,height:Number.isInteger(source.height)&&source.height>0?source.height:null};
 return {...value,rule,template,etag};
}
export const staffWatermarkRoles=['employee','designer','admin'];
export function watermarkGrantDTO(result,accountId){
 const value=result?.data,id=requireId(value?.accountId||accountId),version=value?.version,etag=result?.etag||value?.etag;
 if(id!==requireId(accountId)||!Number.isSafeInteger(version)||version<0||typeof value.enabled!=='boolean'||etag!==`"watermark-grant-${id}-v${version}"`)invalid('无水印授权版本无效，请重新读取');
 if(value.enabled&&(!utcInstant(value.startsAt)||!utcInstant(value.endsAt)||Date.parse(value.endsAt)<=Date.parse(value.startsAt)))invalid('无水印授权时间无效');
 return {...value,accountId:id,etag};
}
export function watermarkGrantBody(enabled,startsAt,endsAt){
 if(typeof enabled!=='boolean')invalid('请选择授权状态');
 if(!enabled)return {enabled:false,startsAt:null,endsAt:null};
 const start=beijingInputUTC(startsAt),end=beijingInputUTC(endsAt);
 if(!start||!end||Date.parse(end)<=Date.parse(start))invalid('请填写有效的北京时间，结束时间须晚于开始时间');
 return {enabled:true,startsAt:start,endsAt:end};
}
// 只转换本系统已声明的后台预览入口，不转换公开媒体、导入临时图片或任意URL。
export function unwatermarkedPreviewURL(media,url){
 if(media?.kind!=='image'||typeof url!=='string')return '';
 let id;try{id=requireId(media.id);}catch{return '';}
 const patterns=[
  new RegExp(`^/api/v1/admin/media/${id}/preview(?:\\?size=(?:screen|original))?$`),
  new RegExp(`^/api/v1/admin/designer/media/${id}/preview(?:\\?(?:(?:draftId|submissionId)=[1-9][0-9]{0,19})(?:&size=(?:screen|original))?)?$`),
  new RegExp(`^/api/v1/admin/contents/plans/[1-9][0-9]{0,19}(?:/materials/[1-9][0-9]{0,19})?/media/${id}/preview(?:\\?size=(?:screen|original))?$`)
 ];
 return patterns.some(pattern=>pattern.test(url))?url.replace('/preview','/unwatermarked'):'';
}
// 用服务端时钟计算相对截止时间；不因浏览器时区或系统时钟偏差延长授权。
export function watermarkAccessDTO(value,now=Date.now()){
 if(!value||typeof value.allowed!=='boolean'||!utcInstant(value.serverTime)||!(value.endsAt===null||utcInstant(value.endsAt)))invalid('无水印权限响应无效');
 const remaining=value.endsAt===null?null:Date.parse(value.endsAt)-Date.parse(value.serverTime);
 if(value.allowed&&remaining!==null&&remaining<=0)invalid('无水印授权已结束');
 return {...value,deadline:remaining===null?null:now+Math.max(0,remaining)};
}
