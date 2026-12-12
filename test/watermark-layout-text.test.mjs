import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {builtinWatermark,defaultWatermarkRule,normalizeWatermarkRule,renderWatermarked,renderWatermarkLayout} from '../src/watermark-renderer.js';

const png=async(width=420,height=280,background='#124578')=>sharp({create:{width,height,channels:4,background}}).png().toBuffer();
async function fixture(rule={}){return {rule:{...defaultWatermarkRule,...rule},templateBuffer:(await builtinWatermark()).buffer};}
const layoutBytes=layout=>Buffer.from(layout.pngBase64,'base64');
const hash=value=>createHash('sha256').update(value).digest('hex');
function assertBounds(layout){
 assert.deepEqual(Object.keys(layout).sort(),['width','height','markWidth','markHeight','left','top','pngBase64',...(layout.placement?['placement']:[])].sort());
 for(const key of ['width','height','markWidth','markHeight','left','top'])assert.ok(Number.isInteger(layout[key]),key);
 assert.ok(layout.width>0&&layout.height>0&&layout.markWidth>0&&layout.markHeight>0);
 assert.ok(layout.left>=0&&layout.top>=0);
 assert.ok(layout.left+layout.markWidth<=layout.width&&layout.top+layout.markHeight<=layout.height);
 assert.match(layout.pngBase64,/^[A-Za-z0-9+/]+={0,2}$/);
}
async function assertVisibleLayer(layout){
 assertBounds(layout);const {data,info}=await sharp(layoutBytes(layout)).ensureAlpha().raw().toBuffer({resolveWithObject:true});
 assert.equal(info.width,layout.markWidth);assert.equal(info.height,layout.markHeight);
 const alpha=[...data].filter((_,i)=>i%4===3);assert.ok(alpha.some(a=>a>0));assert.ok(alpha.some(a=>a<255));
 const metadata=await sharp(layoutBytes(layout)).metadata();assert.equal(metadata.format,'png');assert.equal(metadata.hasAlpha,true);assert.equal(metadata.exif,undefined);
 return {data,info};
}

test('扩展规则兼容旧存储，默认图章不改变既有参数，自由坐标精确到两位',async()=>{
 const legacy={position:'center',opacity:30,scale:28,marginX:3,marginY:3,mode:'single',spacing:80,rotation:0};
 const current=normalizeWatermarkRule(legacy);assert.deepEqual(current,defaultWatermarkRule);assert.equal(current.type,'image');
 assert.equal(current.x,50);assert.equal(current.y,50);assert.equal(current.text,'美美佳');assert.equal(current.textSize,5);assert.equal(current.textColor,'#FFFFFF');
 const normalized=normalizeWatermarkRule({position:'custom',x:57.01,y:0.01,textColor:'#12aBEf'});assert.equal(normalized.x,57.01);assert.equal(normalized.y,0.01);assert.equal(normalized.textColor,'#12ABEF');
 assert.equal(Object.isFrozen(normalized),true);
 const input=await png(),snapshot=await fixture();
 assert.deepEqual(await renderWatermarked(input,{mimeType:'image/png',snapshot:{...snapshot,rule:legacy}}),await renderWatermarked(input,{mimeType:'image/png',snapshot}));
});
test('文字规则限定码点、三行、样式和纯文本，拒绝控制字符/非法数值及任意字体路径',()=>{
 for(const rule of [
  {type:'none'},{x:-0.01},{x:100.01},{y:NaN},{x:Infinity},{x:'50'},{x:0.001},{x:0.00000000001},{y:99.999},
  {textSize:1},{textSize:16},{textSize:2.5},{textColor:'red'},{textColor:'#FFF'},{textColor:'#00000000'},
  {textBold:1},{textItalic:'true'},{text:[]},{text:'字'.repeat(101)},{text:'1\n2\n3\n4'},
  {type:'text',text:' \n\t'},{type:'text',text:'\u200B'},{type:'text',text:'\u0000字'},{type:'text',text:'字\u202E'},
  {type:'text',text:'\uFE0F'},{type:'text',text:'\u034F'},{type:'text',text:' \uFE0F\n\u034F '},{type:'text',text:'一\u2028二\u2029三\u2028四'},
  {type:'text',text:'\uD800'},{fontfile:'/etc/passwd'},{font:'serif'},{svg:'<svg/>'},{url:'https://invalid.example/font.otf'}
 ])assert.throws(()=>normalizeWatermarkRule(rule),JSON.stringify(rule));
 assert.equal(Array.from(normalizeWatermarkRule({text:'😀'.repeat(100)}).text).length,100);
 for(const value of [0,0.01,50,57.01,99.99,100])assert.equal(normalizeWatermarkRule({x:value,y:value}).x,value);
 assert.equal(normalizeWatermarkRule({type:'text',text:'一\r\n二\r三'}).text,'一\n二\n三');
 assert.equal(normalizeWatermarkRule({type:'text',text:'一\u2028二\u2029三'}).text,'一\n二\n三');
 assert.equal(normalizeWatermarkRule({type:'text',text:'美\uFE0F'}).text,'美\uFE0F');
 assert.equal(normalizeWatermarkRule({type:'text',text:'一\n二\n三',textSize:2,textColor:'#000000',textBold:true,textItalic:true}).textSize,2);
});
test('图片自由坐标使用旋转后边界框：四角、居中、小数位置均不越界',async()=>{
 const input=await png();
 for(const rotation of [0,37,-180])for(const [x,y]of [[0,0],[0,100],[100,0],[100,100],[50,50],[57.01,23.45]]){
  const snapshot=await fixture({position:'custom',x,y,rotation,opacity:40});
  const layout=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot});await assertVisibleLayer(layout);
  assert.equal(layout.placement.left,Math.round((layout.width-layout.placement.width)*x/100)||0);
  assert.equal(layout.placement.top,Math.round((layout.height-layout.placement.height)*y/100)||0);
 }
});
test('预览透明层与交付合成像素一致，单个和平铺共用一套原语',async()=>{
 const input=await png();
 for(const type of ['image','text'])for(const mode of ['single','tile']){
  const snapshot=await fixture({type,mode,text:'美美佳\n效果图',textSize:8,textBold:true,textColor:'#EC3852',position:'custom',x:12.34,y:78.9,rotation:31,opacity:35,spacing:37});
  const layout=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot});await assertVisibleLayer(layout);
  assert.equal(Object.hasOwn(layout,'placement'),type==='image'&&mode==='single');
  if(mode==='tile'){assert.equal(layout.markWidth,layout.width);assert.equal(layout.markHeight,layout.height);assert.equal(layout.left,0);assert.equal(layout.top,0);}
  const recomposed=await sharp(input).composite([{input:layoutBytes(layout),left:layout.left,top:layout.top}]).png().toBuffer();
  const delivered=await renderWatermarked(input,{mimeType:'image/png',snapshot});
  assert.deepEqual(await sharp(recomposed).raw().toBuffer(),await sharp(delivered).raw().toBuffer());
 }
});
test('中文文字真实合成，可调颜色/字号/粗体/斜体，标记背景透明',async()=>{
 const input=await png(1200,750),baseRule={type:'text',text:'美美佳 效果图',position:'custom',x:100,y:0,textColor:'#12ABEF',opacity:65};
 const normal=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot:await fixture(baseRule)}),bitmap=await assertVisibleLayer(normal);
 let strongest=0;for(let i=3;i<bitmap.data.length;i+=4)if(bitmap.data[i]>bitmap.data[strongest+3])strongest=i-3;
 assert.deepEqual([...bitmap.data.subarray(strongest,strongest+3)],[0x12,0xAB,0xEF]);
 assert.ok(bitmap.data[strongest+3]<=166&&bitmap.data[strongest+3]>0);
 for(const change of [{text:'佳'},{textSize:10},{textBold:true},{textItalic:true},{textColor:'#E43B59'}]){
  const changed=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot:await fixture({...baseRule,...change})});await assertVisibleLayer(changed);assert.notEqual(hash(changed.pngBase64),hash(normal.pngBase64),JSON.stringify(change));
 }
 const two=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot:await fixture({...baseRule,text:'美\n美\n佳'})});assert.ok(two.markHeight>normal.markHeight);
});
test('用户文本中的Pango/XML/URL只按字面绘制，不能注入样式或载入资源',async()=>{
 const input=await png(1200,750),snapshot=await fixture({type:'text',text:'<span foreground="#00FF00">美</span> & "佳" https://x.invalid/a',textColor:'#E31D42',opacity:100,textSize:5});
 const layout=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot});const {data}=await assertVisibleLayer(layout);
 for(let i=0;i<data.length;i+=4)if(data[i+3]>0){assert.equal(data[i],0xE3);assert.equal(data[i+1],0x1D);assert.equal(data[i+2],0x42);}
 const plain=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot:await fixture({...snapshot.rule,text:'美 & 佳'})});assert.ok(layout.markWidth>plain.markWidth);
});
test('透明布局先方向校正并缩到1280，不包含样图底色；坏样图完整解码失败',async()=>{
 const snapshot=await fixture(),input=await sharp({create:{width:2000,height:3000,channels:3,background:'#FE2300'}}).jpeg().withMetadata({orientation:6}).toBuffer();
 const layout=await renderWatermarkLayout(input,{mimeType:'image/jpeg',edge:1280,snapshot});assert.equal(layout.width,1280);assert.equal(layout.height,853);await assertVisibleLayer(layout);
 const clean=await renderWatermarkLayout(await png(1,1),{mimeType:'image/png',snapshot});assert.equal(clean.width,1);assert.equal(clean.height,1);assertBounds(clean);
 for(const bad of [Buffer.from('not image'),Buffer.from('<svg/>')])await assert.rejects(renderWatermarkLayout(bad,{mimeType:'image/png',edge:1280,snapshot}));
 const truncated=(await png(200,200)).subarray(0,100);assert.equal((await sharp(truncated).metadata()).width,200);
 await assert.rejects(renderWatermarkLayout(truncated,{mimeType:'image/png',edge:1280,snapshot}),error=>error.code==='WATERMARK_RENDER_FAILED');
 for(const options of [{edge:0},{edge:16385},{quality:0},{mimeType:'image/gif'}])await assert.rejects(renderWatermarkLayout(input,{mimeType:'image/jpeg',snapshot,...options}));
});
test('最小字号/最长文字边界有效；极小图旋转或平铺后完全透明必须闭锁，绝不交付清图',async()=>{
 const input=await png(1200,800);
 for(const text of ['字'.repeat(100),'字'.repeat(32)+'\n'+'佳'.repeat(32)+'\n'+'图'.repeat(32)]){
  const layout=await renderWatermarkLayout(input,{mimeType:'image/png',snapshot:await fixture({type:'text',text,textSize:15,textBold:true,textItalic:true,rotation:179})});await assertVisibleLayer(layout);
 }
 for(const type of ['text'])for(const [width,height,mode]of [[1,1,'single'],[1,1,'tile'],[16,7,'tile']]){
  const tiny=await png(width,height),snapshot=await fixture({type,mode,opacity:1,textSize:2,rotation:45,spacing:80});
  await assert.rejects(renderWatermarkLayout(tiny,{mimeType:'image/png',snapshot}),error=>error.code==='INVALID_WATERMARK');
  await assert.rejects(renderWatermarked(tiny,{mimeType:'image/png',snapshot}),error=>error.code==='INVALID_WATERMARK');
 }
 // 新图片视口栅格器可能在极小图保留可见Alpha；成功时也必须实际交付水印像素。
 for(const [width,height,mode]of [[1,1,'single'],[1,1,'tile'],[16,7,'tile']]){
  const tiny=await png(width,height),snapshot=await fixture({type:'image',mode,opacity:1,rotation:45,spacing:80});
  try{const layout=await renderWatermarkLayout(tiny,{mimeType:'image/png',snapshot});await assertVisibleLayer(layout);const result=await renderWatermarked(tiny,{mimeType:'image/png',snapshot});assert.notDeepEqual(await sharp(result).raw().toBuffer(),await sharp(tiny).raw().toBuffer());}
  catch(error){assert.equal(error.code,'INVALID_WATERMARK');await assert.rejects(renderWatermarked(tiny,{mimeType:'image/png',snapshot}),failure=>failure.code==='INVALID_WATERMARK');}
 }
});
