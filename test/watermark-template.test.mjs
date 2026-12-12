import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import sharp from 'sharp';
import {validateWatermarkTemplate,renderWatermarked,defaultWatermarkRule,watermarkLimits} from '../src/watermark-renderer.js';

const png=async(width,height,background='#ffffff')=>sharp({create:{width,height,channels:4,background}}).png().toBuffer();
const rejectCode=(input,code,status=422)=>assert.rejects(validateWatermarkTemplate(input),error=>error.code==='WATERMARK_TEMPLATE_'+code&&error.status===status);
function chunk(type,data){
 const name=Buffer.from(type),body=Buffer.concat([name,data]),result=Buffer.alloc(12+data.length);result.writeUInt32BE(data.length);body.copy(result,4);
 let crc=0xffffffff;for(const byte of body){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}result.writeUInt32BE((crc^0xffffffff)>>>0,result.length-4);return result;
}
function animatedPng(){
 const header=Buffer.alloc(13);header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;
 const control=Buffer.alloc(8);control.writeUInt32BE(2,0);
 const frame=sequence=>{const data=Buffer.alloc(26);data.writeUInt32BE(sequence,0);data.writeUInt32BE(1,4);data.writeUInt32BE(1,8);data.writeUInt16BE(1,20);data.writeUInt16BE(10,22);return data;};
 const data=deflateSync(Buffer.from([0,255,255,255,255])),sequence=Buffer.alloc(4);sequence.writeUInt32BE(2);
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('acTL',control),chunk('fcTL',frame(0)),chunk('IDAT',data),chunk('fcTL',frame(1)),chunk('fdAT',Buffer.concat([sequence,data])),chunk('IEND',Buffer.alloc(0))]);
}

test('长条水印等比归一化，存储最长边仍为2048；小图不放大',async()=>{
 assert.equal(watermarkLimits.templateBytes,2*1024*1024);assert.equal(watermarkLimits.templatePixels,4*1024*1024);assert.equal(watermarkLimits.templateInputEdge,16384);assert.equal(watermarkLimits.templateEdge,2048);
 const horizontal=await validateWatermarkTemplate(await png(8000,346));assert.equal(horizontal.width,2048);assert.equal(horizontal.height,89);
 const vertical=await validateWatermarkTemplate(await png(346,8000));assert.equal(vertical.width,89);assert.equal(vertical.height,2048);
 const previousRejection=await validateWatermarkTemplate(await png(2049,1));assert.equal(previousRejection.width,2048);assert.equal(previousRejection.height,1);
 const small=await validateWatermarkTemplate(await png(300,12));assert.equal(small.width,300);assert.equal(small.height,12);
 const meta=await sharp(horizontal.buffer).metadata();assert.equal(meta.format,'png');assert.equal(meta.width,2048);assert.equal(meta.height,89);assert.equal(meta.hasAlpha,true);assert.equal(meta.exif,undefined);
});
test('源边长/像素边界独立校验，保留2MiB上限与明确错误码',async()=>{
 const maxEdge=await validateWatermarkTemplate(await png(16384,256));assert.equal(maxEdge.width,2048);assert.equal(maxEdge.height,32);
 const maxSquare=await validateWatermarkTemplate(await png(2048,2048));assert.equal(maxSquare.width,2048);assert.equal(maxSquare.height,2048);
 await rejectCode(await png(16385,1),'DIMENSIONS');await rejectCode(await png(1,16385),'DIMENSIONS');await rejectCode(await png(2049,2049),'PIXELS');
 const input=Buffer.alloc(2*1024*1024+1);Buffer.from([137,80,78,71,13,10,26,10]).copy(input);await rejectCode(input,'TOO_LARGE',413);
});
test('全透明与缩后不可见均拒绝；RGBA与灰度Alpha正确保留',async()=>{
 await rejectCode(await png(8000,346,{r:255,g:255,b:255,alpha:0}),'TRANSPARENT');
 const rgba=Buffer.from([255,0,0,0,0,255,0,64,0,0,255,255,255,255,255,32]);
 const input=await sharp(rgba,{raw:{width:4,height:1,channels:4}}).png().toBuffer();const saved=await validateWatermarkTemplate(input);const decoded=await sharp(saved.buffer).ensureAlpha().raw().toBuffer();assert.deepEqual([...decoded].filter((_,i)=>i%4===3),[0,64,255,32]);
 const mono=await sharp(rgba,{raw:{width:4,height:1,channels:4}}).toColourspace('b-w').png().toBuffer();assert.equal((await sharp(mono).metadata()).channels,2);const gray=await validateWatermarkTemplate(mono);assert.deepEqual([...await sharp(gray.buffer).raw().toBuffer()].filter((_,i)=>i%4===3),[0,64,255,32]);
 const sparse=Buffer.alloc(8000*346*4);sparse[3]=1;await rejectCode(await sharp(sparse,{raw:{width:8000,height:346,channels:4}}).png().toBuffer(),'TRANSPARENT');
});
test('拒绝动画PNG、伪PNG、截断与完整解码失败，不仅检查头部',async()=>{
 const animated=animatedPng();assert.equal((await sharp(animated).metadata()).format,'png');await rejectCode(animated,'ANIMATED');
 const valid=await png(32,32);await rejectCode(valid.subarray(0,valid.length-1),'INVALID_IMAGE');await rejectCode(Buffer.from('<svg/>'),'INVALID_IMAGE');await rejectCode(await sharp(valid).jpeg().toBuffer(),'INVALID_IMAGE');
 const bad=Buffer.from(valid);let offset=8;while(bad.toString('ascii',offset+4,offset+8)!=='IDAT')offset+=12+bad.readUInt32BE(offset);const data=Buffer.from(bad.subarray(offset+8,offset+8+bad.readUInt32BE(offset)));data[0]=0;chunk('IDAT',data).copy(bad,offset);assert.equal((await sharp(bad).metadata()).width,32);await rejectCode(bad,'INVALID_IMAGE');
});
test('标准化长条PNG参与实际水印合成；透明区域仍透出底图',async()=>{
 const source=Buffer.alloc(8000*346*4);for(let y=100;y<246;y++)for(let x=2000;x<6000;x++){const p=(y*8000+x)*4;source[p]=255;source[p+3]=128;}
 const template=await validateWatermarkTemplate(await sharp(source,{raw:{width:8000,height:346,channels:4}}).png().toBuffer()),base=await png(1200,800,'#000000');
 const output=await renderWatermarked(base,{mimeType:'image/png',snapshot:{rule:{...defaultWatermarkRule,opacity:100,scale:60},templateBuffer:template.buffer}});
 const raw=await sharp(output).ensureAlpha().raw().toBuffer({resolveWithObject:true});assert.equal(raw.info.width,1200);assert.equal(raw.info.height,800);let marked=0;for(let i=0;i<raw.data.length;i+=4){if(raw.data[i])marked++;assert.equal(raw.data[i+1],0);assert.equal(raw.data[i+2],0);assert.equal(raw.data[i+3],255);}assert.ok(marked>0);assert.ok(marked<1200*800/4);assert.deepEqual([...raw.data.subarray(0,4)],[0,0,0,255]);
});
