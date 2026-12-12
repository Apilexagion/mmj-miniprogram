import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {defaultWatermarkRule,normalizeWatermarkRule,renderWatermarkLayout,renderWatermarked} from '../src/watermark-renderer.js';

const png=async(width,height,background={r:26,g:122,b:202,alpha:1})=>sharp({create:{width,height,channels:4,background}}).png().toBuffer();
const snapshot=(templateBuffer,rule={})=>({templateBuffer,rule:{...defaultWatermarkRule,...rule}});
const bytes=layout=>Buffer.from(layout.pngBase64,'base64');
const raw=buffer=>sharp(buffer).ensureAlpha().raw().toBuffer();
async function assertLayer(layout,placement=true){
 assert.deepEqual(Object.keys(layout).sort(),['width','height','markWidth','markHeight','left','top','pngBase64',...(placement?['placement']:[])].sort());
 for(const key of ['width','height','markWidth','markHeight','left','top'])assert.ok(Number.isSafeInteger(layout[key]));
 assert.ok(layout.left>=0&&layout.top>=0&&layout.markWidth>0&&layout.markHeight>0);
 assert.ok(layout.left+layout.markWidth<=layout.width&&layout.top+layout.markHeight<=layout.height);
 const meta=await sharp(bytes(layout)).metadata();assert.equal(meta.format,'png');assert.equal(meta.hasAlpha,true);assert.equal(meta.width,layout.markWidth);assert.equal(meta.height,layout.markHeight);
 if(placement){
  const p=layout.placement;assert.deepEqual(Object.keys(p).sort(),['left','top','width','height','imageWidth','imageHeight','rotation','pngBase64'].sort());
  for(const key of ['left','top','width','height','imageWidth','imageHeight','rotation'])assert.ok(Number.isSafeInteger(p[key]),key);
  assert.equal(layout.left,Math.max(0,p.left));assert.equal(layout.top,Math.max(0,p.top));
  assert.equal(layout.markWidth,Math.min(layout.width,p.left+p.width)-layout.left);assert.equal(layout.markHeight,Math.min(layout.height,p.top+p.height)-layout.top);
  const source=await sharp(Buffer.from(p.pngBase64,'base64')).metadata();assert.equal(source.format,'png');assert.equal(source.hasAlpha,true);assert.ok(source.width*source.height<=4*1024*1024);
 }
}
async function assertRecomposes(input,settings,layout){
 const composed=await sharp(input).composite([{input:bytes(layout),left:layout.left,top:layout.top}]).png().toBuffer();
 assert.deepEqual(await raw(composed),await raw(await renderWatermarked(input,{mimeType:'image/png',snapshot:settings})));
}

test('图片scale接受5至300整数；文字隐藏scale保留300且不改变文字像素',async()=>{
 for(const scale of [5,60,61,100,200,300])for(const type of ['image','text'])assert.equal(normalizeWatermarkRule({type,scale}).scale,scale);
 for(const scale of [4,301,5.5,NaN,Infinity,'300'])assert.throws(()=>normalizeWatermarkRule({scale}));
 const input=await png(400,260),rule={type:'text',text:'美美佳',opacity:70};
 assert.deepEqual(await renderWatermarked(input,{mimeType:'image/png',snapshot:snapshot(undefined,{...rule,scale:5})}),await renderWatermarked(input,{mimeType:'image/png',snapshot:snapshot(undefined,{...rule,scale:300})}));
});
test('真实宽度比例不受画面高度60%限制，超幅中心裁切且预览交付一致',async()=>{
 const input=await png(200,100),template=await png(20,8);
 for(const scale of [5,60,100,150,300]){
  const settings=snapshot(template,{scale,opacity:70}),layout=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot:settings});await assertLayer(layout);
  const p=layout.placement;assert.equal(p.imageWidth,Math.round(200*scale/100));assert.equal(p.imageHeight,Math.round(p.imageWidth*8/20));assert.equal(p.width,p.imageWidth);assert.equal(p.height,p.imageHeight);
  assert.equal(p.left,Math.floor((200-p.width)/2));assert.equal(p.top,Math.floor((100-p.height)/2));await assertRecomposes(input,settings,layout);
 }
 const tall=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot:snapshot(await png(20,100),{scale:100})});assert.equal(tall.placement.imageHeight,1000);assert.equal(tall.markHeight,100);
});
test('横竖图超幅坐标保持有符号跨度；超幅边缘margin归零，旋转bbox无90度浮点加一',async()=>{
 const template=await png(30,20);
 for(const [width,height]of [[240,100],[100,240]])for(const rotation of [0,90,-90,180,-180,37])for(const [x,y]of [[0,0],[50,50],[100,100],[12.34,78.9]]){
  const input=await png(width,height),settings=snapshot(template,{scale:300,position:'custom',x,y,rotation}),layout=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot:settings});await assertLayer(layout);const p=layout.placement;
  assert.equal(p.left,Math.round((width-p.width)*x/100)||0);assert.equal(p.top,Math.round((height-p.height)*y/100)||0);
  if(Math.abs(rotation)===90){assert.equal(p.width,p.imageHeight);assert.equal(p.height,p.imageWidth);}else if(rotation%180===0){assert.equal(p.width,p.imageWidth);assert.equal(p.height,p.imageHeight);}else{const a=rotation*Math.PI/180;assert.equal(p.width,Math.ceil(p.imageWidth*Math.abs(Math.cos(a))+p.imageHeight*Math.abs(Math.sin(a))));assert.equal(p.height,Math.ceil(p.imageWidth*Math.abs(Math.sin(a))+p.imageHeight*Math.abs(Math.cos(a))));}
  await assertRecomposes(input,settings,layout);
 }
 const input=await png(120,60);for(const position of ['top-left','bottom-right']){const layout=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot:snapshot(template,{scale:300,position,marginX:25,marginY:25})});assert.equal(layout.placement.left,position==='top-left'?0:120-layout.placement.width);assert.equal(layout.placement.top,position==='top-left'?0:60-layout.placement.height);}
});
test('长条与极端纵横模板只输出画布内PNG，placement源保持模板像素而非放大尺寸',async()=>{
 const input=await png(320,180);
 for(const [sw,sh,rotation]of [[2048,1,0],[2048,1,90],[1,2048,0],[1,2048,37]])for(const mode of ['single','tile']){
  const settings=snapshot(await png(sw,sh),{scale:300,mode,rotation,spacing:37}),layout=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot:settings});await assertLayer(layout,mode==='single');assert.ok(layout.markWidth*layout.markHeight<=320*180);
  if(mode==='single'){const source=await sharp(Buffer.from(layout.placement.pngBase64,'base64')).metadata();assert.equal(source.width,sw);assert.equal(source.height,sh);}await assertRecomposes(input,settings,layout);
 }
});
test('源Alpha先应用opacity且不降为零；放大裁切后全透明仍闭锁',async()=>{
 const input=await png(64,64),template=await png(8,8,{r:255,g:0,b:0,alpha:128/255});
 const layout=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot:snapshot(template,{scale:300,opacity:50})});
 const source=await raw(Buffer.from(layout.placement.pngBase64,'base64'));for(let i=3;i<source.length;i+=4)assert.equal(source[i],64);
 const low=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot:snapshot(await png(8,8,{r:0,g:0,b:0,alpha:1/255}),{scale:300,opacity:1})});const lowRaw=await raw(bytes(low));assert.ok(lowRaw.some((value,index)=>index%4===3&&value===1));
 const sparse=Buffer.alloc(32*32*4);for(let y=0;y<4;y++)for(let x=0;x<4;x++)sparse[(y*32+x)*4+3]=255;
 const sparsePng=await sharp(sparse,{raw:{width:32,height:32,channels:4}}).png().toBuffer(),settings=snapshot(sparsePng,{scale:300,opacity:100});
 await assert.rejects(renderWatermarkLayout(input,{mimeType:'image/png',snapshot:settings}),error=>error.code==='INVALID_WATERMARK');await assert.rejects(renderWatermarked(input,{mimeType:'image/png',snapshot:settings}),error=>error.code==='INVALID_WATERMARK');
 for(const bad of [Buffer.from('<svg/>'),Buffer.from('bad')])await assert.rejects(renderWatermarkLayout(input,{mimeType:'image/png',snapshot:snapshot(bad)}));
});
test('平铺保留真实周期与spacing；超幅/透明侧边/旋转与显式无限网格窗口一致',async()=>{
 const sw=36,sh=24,source=Buffer.alloc(sw*sh*4);for(let y=3;y<21;y++)for(let x=9;x<27;x++){const i=(y*sw+x)*4;source[i]=220;source[i+1]=40;source[i+2]=80;source[i+3]=180;}
 const template=await sharp(source,{raw:{width:sw,height:sh,channels:4}}).png().toBuffer(),width=150,height=100,input=await png(width,height);
 for(const [scale,rotation,spacing]of [[28,0,0],[28,37,13],[100,37,0],[300,0,37],[300,37,17],[60,90,200]]){
  const settings=snapshot(template,{scale,rotation,spacing,opacity:70}),single=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot:settings}),p=single.placement;
  const tileSettings=snapshot(template,{...settings.rule,mode:'tile'}),layout=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot:tileSettings});await assertLayer(layout,false);
  const periodX=p.width+spacing,periodY=p.height+spacing,startX=Math.floor((width-periodX)/2)+spacing/2,startY=Math.floor((height-periodY)/2)+spacing/2,groups=[];
  for(let iy=-Math.ceil(height/periodY)-1;iy<=Math.ceil(height/periodY)+1;iy++)for(let ix=-Math.ceil(width/periodX)-1;ix<=Math.ceil(width/periodX)+1;ix++){
   const x=startX+ix*periodX,y=startY+iy*periodY;if(x>=width||y>=height||x+p.width<=0||y+p.height<=0)continue;
   groups.push('<g transform="translate('+(x+p.width/2)+' '+(y+p.height/2)+') rotate('+rotation+')"><image x="'+(-p.imageWidth/2)+'" y="'+(-p.imageHeight/2)+'" width="'+p.imageWidth+'" height="'+p.imageHeight+'" preserveAspectRatio="none" xlink:href="data:image/png;base64,'+p.pngBase64+'"/></g>');
  }
  const reference=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="'+width+'" height="'+height+'">'+groups.join('')+'</svg>')).ensureAlpha().png().toBuffer();
  const actual=await raw(bytes(layout)),expected=await raw(reference);let differentAlpha=0;for(let i=3;i<actual.length;i+=4)if(Math.abs(actual[i]-expected[i])>2)differentAlpha++;assert.equal(differentAlpha,0,JSON.stringify({scale,rotation,spacing}));await assertRecomposes(input,tileSettings,layout);
 }
});
