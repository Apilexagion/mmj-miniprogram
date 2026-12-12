import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {access} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {failure,keys} from './content-common.js';

const positions=['center','top-left','top','top-right','left','right','bottom-left','bottom','bottom-right','custom'];
export const defaultWatermarkRule=Object.freeze({position:'center',opacity:30,scale:28,marginX:3,marginY:3,mode:'single',spacing:80,rotation:0,type:'image',x:50,y:50,text:'美美佳',textSize:5,textColor:'#FFFFFF',textBold:false,textItalic:false});
export const watermarkLimits=Object.freeze({templateBytes:2*1024*1024,templatePixels:4*1024*1024,templateInputEdge:16384,templateEdge:2048,sampleBytes:15_000_000,inputPixels:64_000_000});
const invalid=()=>failure(422,'INVALID_WATERMARK','水印参数或图片无效');
const invalidTemplate=(code,message,status=422)=>failure(status,'WATERMARK_TEMPLATE_'+code,message);
const hash=value=>createHash('sha256').update(value).digest('hex');
const pngSignature=Buffer.from([137,80,78,71,13,10,26,10]);
const formats={'image/jpeg':'jpeg','image/png':'png','image/webp':'webp'};
const textFontFile=fileURLToPath(new URL('./assets/fonts/NotoSansCJKsc-Regular.otf',import.meta.url));
const transparent={r:0,g:0,b:0,alpha:0};
const hasVisibleAlpha=data=>{for(let i=3;i<data.length;i+=4)if(data[i]>0)return true;return false;};
async function requireVisiblePng(buffer){
 // Sharp stats读取输入图统计，不应用extractChannel等管线操作；这里PNG固定为RGBA。
 const stats=await sharp(buffer,{limitInputPixels:watermarkLimits.inputPixels}).timeout({seconds:10}).stats();
 if(stats.channels.length!==4||!(stats.channels[3]?.max>0))throw invalid();
}
const escapePango=value=>value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[char]));
// 仅服务端维护的几何字标，不依赖宿主中文字体；不接受任何用户SVG或远端图片。
const builtin=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="120" viewBox="0 0 400 120"><rect x="4" y="4" width="392" height="112" rx="18" fill="#101820" fill-opacity=".55" stroke="white" stroke-width="6"/><path d="M34 91V29L72 77L110 29V91M144 91V29L182 77L220 29V91M254 29H352V71Q352 94 326 94H304Q280 94 280 73" fill="none" stroke="white" stroke-width="12" stroke-linecap="square" stroke-linejoin="miter"/></svg>');
let builtinPromise;
export async function builtinWatermark(){
 builtinPromise??=sharp(builtin).png().toBuffer();
 const buffer=await builtinPromise;return {buffer,hash:hash(buffer)};
}
// scale/marginX/marginY为成图宽度/横纵轴百分比；spacing为成图像素；rotation为角度。
// custom坐标表示水印边界框在有符号剩余距离中的百分比；超幅图片保留比例并裁切。
export function normalizeWatermarkRule(value){
 keys(value,Object.keys(defaultWatermarkRule));
 const rule={...defaultWatermarkRule,...value};
 if(!positions.includes(rule.position)||!['single','tile'].includes(rule.mode)||!['image','text'].includes(rule.type))throw invalid();
 for(const [key,min,max]of [['opacity',1,100],['scale',5,300],['marginX',0,25],['marginY',0,25],['spacing',0,200],['rotation',-180,180],['textSize',2,15]])if(!Number.isInteger(rule[key])||rule[key]<min||rule[key]>max)throw invalid();
 for(const key of ['x','y']){
  if(typeof rule[key]!=='number'||!Number.isFinite(rule[key])||rule[key]<0||rule[key]>100||Number(rule[key].toFixed(2))!==rule[key])throw invalid();
  rule[key]=Number(rule[key].toFixed(2));
 }
 if(typeof rule.text!=='string'||typeof rule.textBold!=='boolean'||typeof rule.textItalic!=='boolean'||typeof rule.textColor!=='string'||!/^#[a-fA-F0-9]{6}$/.test(rule.textColor))throw invalid();
 rule.text=rule.text.replace(/\r\n?|\u2028|\u2029/g,'\n');
 if(Array.from(rule.text).length>100||rule.text.split('\n').length>3||/[\p{Cc}\p{Cf}\p{Cs}]/u.test(rule.text.replace(/\n/g,''))||rule.type==='text'&&!rule.text.replace(/[\p{White_Space}\p{Mark}]/gu,''))throw invalid();
 rule.textColor=rule.textColor.toUpperCase();
 return Object.freeze(rule);
}
export async function validateWatermarkTemplate(input){
 if(!Buffer.isBuffer(input)||input.length<33||!input.subarray(0,8).equals(pngSignature))throw invalidTemplate('INVALID_IMAGE','请选择可正常解码的PNG水印图片');
 if(input.length>watermarkLimits.templateBytes)throw invalidTemplate('TOO_LARGE','水印PNG不能超过2MiB',413);
 // PNG画布与动画标记先做有界检查；libvips可能只读取APNG首帧，不能仅依赖metadata.pages。
 if(input.readUInt32BE(8)!==13||input.toString('ascii',12,16)!=='IHDR')throw invalidTemplate('INVALID_IMAGE','PNG水印图片已损坏，请重新导出后上传');
 const inputWidth=input.readUInt32BE(16),inputHeight=input.readUInt32BE(20);
 if(!inputWidth||!inputHeight)throw invalidTemplate('INVALID_IMAGE','PNG水印图片尺寸无效');
 if(inputWidth>watermarkLimits.templateInputEdge||inputHeight>watermarkLimits.templateInputEdge)throw invalidTemplate('DIMENSIONS','水印PNG最长边不能超过16384像素');
 if(inputWidth*inputHeight>watermarkLimits.templatePixels)throw invalidTemplate('PIXELS','水印PNG总像素不能超过4194304，请等比缩小后上传');
 let ended=false;
 for(let offset=8;offset<input.length;){
  if(input.length-offset<12)throw invalidTemplate('INVALID_IMAGE','PNG水印图片不完整，请重新导出后上传');
  const length=input.readUInt32BE(offset),end=offset+12+length;
  if(end>input.length)throw invalidTemplate('INVALID_IMAGE','PNG水印图片不完整，请重新导出后上传');
  const type=input.toString('ascii',offset+4,offset+8);
  if(['acTL','fcTL','fdAT'].includes(type))throw invalidTemplate('ANIMATED','水印不支持动画PNG，请导出为单帧PNG');
  if(type==='IEND'){if(length!==0||end!==input.length)throw invalidTemplate('INVALID_IMAGE','PNG水印图片结构无效，请重新导出后上传');ended=true;break;}
  offset=end;
 }
 if(!ended)throw invalidTemplate('INVALID_IMAGE','PNG水印图片不完整，请重新导出后上传');
 try{
  const bitmap=sharp(input,{limitInputPixels:watermarkLimits.templatePixels,failOn:'error',animated:false});
  const metadata=await bitmap.metadata();
  if(metadata.format!=='png'||metadata.width!==inputWidth||metadata.height!==inputHeight)throw invalidTemplate('INVALID_IMAGE','PNG水印图片尺寸或内容无效');
  if((metadata.pages??1)>1)throw invalidTemplate('ANIMATED','水印不支持动画PNG，请导出为单帧PNG');
  // 完整解码原图后再缩放，RGBA统一为sRGB，避免灰度/16位输入误判Alpha。
  const decoded=await bitmap.toColourspace('srgb').ensureAlpha().raw().toBuffer({resolveWithObject:true});
  if(!hasVisibleAlpha(decoded.data))throw invalidTemplate('TRANSPARENT','水印PNG为全透明图片，请上传含可见图案的图片');
  // 输入长条Logo可超过2048边长，但存储/后续渲染仍严格使用原有2048上限，不放大。
  const {data,info}=await sharp(decoded.data,{raw:{width:decoded.info.width,height:decoded.info.height,channels:4}}).resize({width:watermarkLimits.templateEdge,height:watermarkLimits.templateEdge,fit:'inside',withoutEnlargement:true}).raw().toBuffer({resolveWithObject:true});
  if(!hasVisibleAlpha(data))throw invalidTemplate('TRANSPARENT','水印缩小后已不可见，请加粗图案或提高源图不透明度后上传');
  const buffer=await sharp(data,{raw:{width:info.width,height:info.height,channels:4}}).png().toBuffer();
  if(buffer.length>watermarkLimits.templateBytes)throw invalidTemplate('TOO_LARGE','水印标准化后超过2MiB，请简化图片后上传',413);
  return {buffer,hash:hash(buffer),width:info.width,height:info.height};
 }catch(e){if(e.code?.startsWith('WATERMARK_TEMPLATE_'))throw e;throw invalidTemplate('INVALID_IMAGE','PNG水印图片解码失败，请重新导出后上传');}
}
function renderOptions(input,{mimeType,edge=null,quality=null,snapshot}={}){
 if(!Buffer.isBuffer(input)||!formats[mimeType]||!snapshot)throw invalid();
 if(edge!==null&&(!Number.isInteger(edge)||edge<1||edge>16384)||quality!==null&&(!Number.isInteger(quality)||quality<1||quality>100))throw invalid();
 const rule=normalizeWatermarkRule(snapshot.rule);
 if(rule.type==='image'&&!Buffer.isBuffer(snapshot.templateBuffer))throw invalid();
 return {mimeType,edge,quality,snapshot,rule};
}
function boldBitmap(bitmap,radius,rgb){
 const width=bitmap.info.width,height=bitmap.info.height,outWidth=width+2*radius,outHeight=height+2*radius;
 const horizontal=new Uint8Array(outWidth*height),data=Buffer.alloc(outWidth*outHeight*4),queue=new Int32Array(Math.max(width,height));
 // 两次单调队列最大值滤波，O(像素数)，不随字重半径平方增加计算量。
 for(let y=0;y<height;y++){
  let start=0,end=0;
  for(let x=0;x<outWidth;x++){
   if(x<width){const alpha=bitmap.data[(y*width+x)*4+3];while(end>start&&bitmap.data[(y*width+queue[end-1])*4+3]<=alpha)end--;queue[end++]=x;}
   while(start<end&&queue[start]<x-2*radius)start++;
   horizontal[y*outWidth+x]=start<end?bitmap.data[(y*width+queue[start])*4+3]:0;
  }
 }
 for(let x=0;x<outWidth;x++){
  let start=0,end=0;
  for(let y=0;y<outHeight;y++){
   if(y<height){const alpha=horizontal[y*outWidth+x];while(end>start&&horizontal[queue[end-1]*outWidth+x]<=alpha)end--;queue[end++]=y;}
   while(start<end&&queue[start]<y-2*radius)start++;
   const index=(y*outWidth+x)*4;data[index]=rgb[0];data[index+1]=rgb[1];data[index+2]=rgb[2];data[index+3]=start<end?horizontal[queue[start]*outWidth+x]:0;
  }
 }
 return {data,info:{...bitmap.info,width:outWidth,height:outHeight}};
}
async function textOverlay(width,height,rule){
 // 只加载固定随包字体；缺文件时闭锁，不悄悄改用宿主字体。
 await access(textFontFile);
 const lines=rule.text.split('\n'),longest=Math.max(...lines.map(line=>Array.from(line).length),1);
 const wanted=Math.max(1,Math.round(width*rule.textSize/100));
 // 有界中间栅格避免长文本/极宽母本造成不可控内存，最后按成图比例缩放。
 const fontSize=Math.max(1,Math.min(wanted,512,Math.floor(Math.sqrt(watermarkLimits.templatePixels/(longest*lines.length*4)))));
 const rgb=[1,3,5].map(start=>parseInt(rule.textColor.slice(start,start+2),16));
 const markup='<span foreground="'+rule.textColor+'" weight="normal" style="normal">'+escapePango(rule.text)+'</span>';
 let bitmap=await sharp({text:{text:markup,font:'Noto Sans CJK SC '+fontSize,fontfile:textFontFile,dpi:72,rgba:true,align:'centre'},limitInputPixels:watermarkLimits.templatePixels}).ensureAlpha().raw().timeout({seconds:10}).toBuffer({resolveWithObject:true});
 if(!hasVisibleAlpha(bitmap.data))throw invalid();
 // 字重也由固定字形Alpha生成，避免平台对Regular字体的伪粗体支持不一致。
 if(rule.textBold)bitmap=boldBitmap(bitmap,Math.max(1,Math.round(fontSize*.025)),rgb);
 if(rule.textItalic){
  // Regular中文字体没有斜体变体，固定栅格剪切保证跨平台样式生效，不请求宿主替代字体。
  const width=bitmap.info.width+Math.ceil((bitmap.info.height-1)*.22),data=Buffer.alloc(width*bitmap.info.height*4);
  for(let y=0;y<bitmap.info.height;y++){const offset=Math.round((bitmap.info.height-1-y)*.22);bitmap.data.copy(data,(y*width+offset)*4,y*bitmap.info.width*4,(y+1)*bitmap.info.width*4);}
  bitmap={data,info:{...bitmap.info,width}};
 }
 const factor=Math.min(wanted/fontSize,width*.9/bitmap.info.width,height*.6/bitmap.info.height);
 const result=await sharp(bitmap.data,{raw:{width:bitmap.info.width,height:bitmap.info.height,channels:4}}).resize({width:Math.max(1,Math.round(bitmap.info.width*factor)),height:Math.max(1,Math.round(bitmap.info.height*factor)),fit:'fill'}).ensureAlpha().raw().timeout({seconds:10}).toBuffer({resolveWithObject:true});
 // 抗锯齿仅改变Alpha，统一RGB避免极低Alpha像素反预乘时的颜色舍入漂移。
 for(let i=0;i<result.data.length;i+=4)if(result.data[i+3]){result.data[i]=rgb[0];result.data[i+1]=rgb[1];result.data[i+2]=rgb[2];}
 return result;
}
function imageGeometry(width,height,sourceWidth,sourceHeight,rule){
 const imageWidth=Math.max(1,Math.round(width*rule.scale/100)),imageHeight=Math.max(1,Math.round(imageWidth*sourceHeight/sourceWidth));
 const snap=value=>value<1e-12?0:Math.abs(1-value)<1e-12?1:value;
 const radians=rule.rotation*Math.PI/180,cosine=snap(Math.abs(Math.cos(radians))),sine=snap(Math.abs(Math.sin(radians)));
 const markWidth=Math.ceil(imageWidth*cosine+imageHeight*sine),markHeight=Math.ceil(imageWidth*sine+imageHeight*cosine);
 const availableX=width-markWidth,availableY=height-markHeight;
 const marginX=Math.min(Math.max(0,availableX),Math.round(width*rule.marginX/100)),marginY=Math.min(Math.max(0,availableY),Math.round(height*rule.marginY/100));
 const left=(rule.position==='custom'?Math.round(availableX*rule.x/100):rule.position.includes('left')?marginX:rule.position.includes('right')?availableX-marginX:Math.floor(availableX/2))||0;
 const top=(rule.position==='custom'?Math.round(availableY*rule.y/100):rule.position.startsWith('top')?marginY:rule.position.startsWith('bottom')?availableY-marginY:Math.floor(availableY/2))||0;
 return {left,top,width:markWidth,height:markHeight,imageWidth,imageHeight,rotation:rule.rotation};
}
async function imageWatermarkOverlay(width,height,{snapshot,rule},includePlacement){
 // 仅解码已验证的PNG模板；放大/旋转始终是SVG中的数值变换，不生成超幅raw。
 const input=snapshot.templateBuffer;
 if(input.length>watermarkLimits.templateBytes||!input.subarray(0,8).equals(pngSignature))throw invalid();
 const source=sharp(input,{limitInputPixels:watermarkLimits.templatePixels,failOn:'error',animated:false}),metadata=await source.metadata();
 if(metadata.format!=='png'||!metadata.width||!metadata.height||(metadata.pages??1)>1)throw invalid();
 const bitmap=await source.toColourspace('srgb').ensureAlpha().raw().timeout({seconds:10}).toBuffer({resolveWithObject:true});
 if(!hasVisibleAlpha(bitmap.data))throw invalid();
 for(let i=3;i<bitmap.data.length;i+=4)bitmap.data[i]=Math.max(bitmap.data[i]?1:0,Math.round(bitmap.data[i]*rule.opacity/100));
 const sourcePng=await sharp(bitmap.data,{raw:{width:bitmap.info.width,height:bitmap.info.height,channels:4}}).png().timeout({seconds:10}).toBuffer(),pngBase64=sourcePng.toString('base64');
 const placement=imageGeometry(width,height,bitmap.info.width,bitmap.info.height,rule);
 const image='<g transform="translate('+placement.width/2+' '+placement.height/2+') rotate('+rule.rotation+')"><image x="'+(-placement.imageWidth/2)+'" y="'+(-placement.imageHeight/2)+'" width="'+placement.imageWidth+'" height="'+placement.imageHeight+'" preserveAspectRatio="none" xlink:href="data:image/png;base64,'+pngBase64+'"/></g>';
 let left=0,top=0,markWidth=width,markHeight=height,content;
 if(rule.mode==='tile'){
  const unitWidth=placement.width+rule.spacing,unitHeight=placement.height+rule.spacing;
  // pattern栅格自身也不超过成图；超幅轴只需居中的一个周期，不申请巨大离屏surface。
  const originX=Math.floor((width-unitWidth)/2),originY=Math.floor((height-unitHeight)/2);
  const tileWidth=Math.min(width,unitWidth),tileHeight=Math.min(height,unitHeight),x=unitWidth>width?0:originX,y=unitHeight>height?0:originY;
  const imageX=(unitWidth>width?originX:0)+rule.spacing/2,imageY=(unitHeight>height?originY:0)+rule.spacing/2;
  content='<defs><pattern id="mark" patternUnits="userSpaceOnUse" x="'+x+'" y="'+y+'" width="'+tileWidth+'" height="'+tileHeight+'"><g transform="translate('+imageX+' '+imageY+')">'+image+'</g></pattern></defs><rect width="100%" height="100%" fill="url(#mark)"/>';
 }else{
  left=Math.max(0,placement.left);top=Math.max(0,placement.top);
  markWidth=Math.min(width,placement.left+placement.width)-left;markHeight=Math.min(height,placement.top+placement.height)-top;
  if(markWidth<1||markHeight<1)throw invalid();
  content='<g transform="translate('+(placement.left-left)+' '+(placement.top-top)+')">'+image+'</g>';
 }
 // 所有XML结构固定，唯一图片内容是服务端PNG的Base64，无用户XML/URL/路径。
 const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="'+markWidth+'" height="'+markHeight+'" viewBox="0 0 '+markWidth+' '+markHeight+'" overflow="hidden">'+content+'</svg>');
 const png=await sharp(svg,{limitInputPixels:watermarkLimits.inputPixels}).ensureAlpha().png().timeout({seconds:10}).toBuffer();
 await requireVisiblePng(png);
 return {png,markWidth,markHeight,left,top,...(includePlacement&&rule.mode==='single'?{placement:{...placement,pngBase64}}:{})};
}
async function watermarkOverlay(width,height,{snapshot,rule},includePlacement=false){
 if(rule.type==='image')return imageWatermarkOverlay(width,height,{snapshot,rule},includePlacement);
 let overlay=await textOverlay(width,height,rule);
 // 直接调整Alpha，保留用户PNG自身的透明度。非零像素最少保留1，禁止隐形水印。
 for(let i=3;i<overlay.data.length;i+=4)overlay.data[i]=Math.max(overlay.data[i]?1:0,Math.round(overlay.data[i]*rule.opacity/100));
 let mark=sharp(overlay.data,{raw:{width:overlay.info.width,height:overlay.info.height,channels:4}});
 if(rule.rotation)mark=mark.rotate(rule.rotation,{background:transparent});
 const rotated=await mark.png().toBuffer();
 const rendered=await sharp(rotated).resize({width,height,fit:'inside',withoutEnlargement:true}).png().toBuffer({resolveWithObject:true});
 if(rule.mode==='tile'){
  const gap=rule.spacing;
  const tile=gap?await sharp(rendered.data).extend({top:Math.floor(gap/2),bottom:Math.ceil(gap/2),left:Math.floor(gap/2),right:Math.ceil(gap/2),background:transparent}).png().toBuffer():rendered.data;
  const unit=await sharp(tile).resize({width,height,fit:'inside',withoutEnlargement:true}).png().toBuffer();
  const png=await sharp({create:{width,height,channels:4,background:transparent}}).composite([{input:unit,tile:true,gravity:'centre'}]).png().timeout({seconds:10}).toBuffer();
  await requireVisiblePng(png);
  return {png,markWidth:width,markHeight:height,left:0,top:0};
 }
 await requireVisiblePng(rendered.data);
 const availableX=width-rendered.info.width,availableY=height-rendered.info.height;
 const marginX=Math.min(availableX,Math.round(width*rule.marginX/100)),marginY=Math.min(availableY,Math.round(height*rule.marginY/100));
 const left=rule.position==='custom'?Math.round(availableX*rule.x/100):rule.position.includes('left')?marginX:rule.position.includes('right')?availableX-marginX:Math.floor(availableX/2);
 const top=rule.position==='custom'?Math.round(availableY*rule.y/100):rule.position.startsWith('top')?marginY:rule.position.startsWith('bottom')?availableY-marginY:Math.floor(availableY/2);
 return {png:rendered.data,markWidth:rendered.info.width,markHeight:rendered.info.height,left,top};
}
async function preparedBase(input,edge){
 const base=sharp(input,{limitInputPixels:watermarkLimits.inputPixels,failOn:'error',animated:false});
 const metadata=await base.metadata();
 if(!['jpeg','png','webp'].includes(metadata.format)||!metadata.width||!metadata.height||(metadata.pages??1)>1)throw invalid();
 const swap=metadata.orientation>=5&&metadata.orientation<=8,w=swap?metadata.height:metadata.width,h=swap?metadata.width:metadata.height;
 const ratio=edge?Math.min(1,edge/w,edge/h):1,width=Math.max(1,Math.round(w*ratio)),height=Math.max(1,Math.round(h*ratio));
 return {base,width,height};
}
const renderFailure=e=>e.code==='INVALID_WATERMARK'?e:failure(422,'WATERMARK_RENDER_FAILED','图片水印处理失败，请稍后重试');
export async function renderWatermarked(input,options={}){
 const normalized=renderOptions(input,options),{mimeType,edge,quality}=normalized;
 try{
  const {base,width,height}=await preparedBase(input,edge),overlay=await watermarkOverlay(width,height,normalized);
  // 不调用keepMetadata/withMetadata；所有出口均重新编码合成后的像素。
  let output=base.autoOrient().resize(width,height,{fit:'fill'}).composite([{input:overlay.png,left:overlay.left,top:overlay.top}]);
  const format=edge?'jpeg':formats[mimeType];
  output=format==='png'?output.png():output.toFormat(format,{quality:quality??(edge?80:94)});
  return await output.timeout({seconds:10}).toBuffer();
 }catch(e){throw renderFailure(e);}
}
// 只返回透明水印层，不包含样图或业务母本。与实际出图共用方向、缩放、旋转和定位原语。
export async function renderWatermarkLayout(input,options={}){
 const normalized=renderOptions(input,options);
 try{
  const {base,width,height}=await preparedBase(input,normalized.edge);
  // layout也须完整解码，不能仅凭伪造头部把损坏样图当有效图片。
  await base.autoOrient().resize(width,height,{fit:'fill'}).raw().timeout({seconds:10}).toBuffer();
  const {png,...layout}=await watermarkOverlay(width,height,normalized,true);
  return {width,height,...layout,pngBase64:png.toString('base64')};
 }catch(e){throw renderFailure(e);}
}
export async function watermarkSample(){
 const backdrop=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#dae1e7"/><rect x="90" y="80" width="1020" height="560" fill="#f7f5f0"/><rect x="160" y="160" width="330" height="330" fill="#a8bcc8"/><path d="M325 160V490M160 325H490" stroke="white" stroke-width="12"/><rect x="600" y="370" width="380" height="190" rx="24" fill="#708a7a"/><rect x="560" y="520" width="460" height="80" rx="12" fill="#516d5b"/><path d="M0 640H1200V800H0Z" fill="#b8a58a"/></svg>');
 return sharp(backdrop).jpeg().toBuffer();
}
