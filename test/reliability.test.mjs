import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,writeFile,readFile,lstat,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {validateMedia,createMediaValidationPool} from '../src/media-validation.js';
import {prepareImportArchive} from '../src/import-archive.js';
import {createDerivedCache} from '../src/derived-cache.js';
const limits={imageMaxBytes:15_000_000,videoMaxBytes:200_000_000};
async function temporary(work){const dir=await mkdtemp(path.join(os.tmpdir(),'mmj-repair-test-'));try{await work(dir);}finally{assert.ok(path.basename(dir).startsWith('mmj-repair-test-'));await rm(dir,{recursive:true,force:true});}}
const crc32=b=>{let n=0xffffffff;for(const v of b){n^=v;for(let j=0;j<8;j++)n=n>>>1^((n&1)?0xedb88320:0);}return (n^0xffffffff)>>>0;};
const chunk=(type,data)=>{const b=Buffer.alloc(data.length+12);b.writeUInt32BE(data.length);b.write(type,4);data.copy(b,8);b.writeUInt32BE(crc32(b.subarray(4,8+data.length)),8+data.length);return b;};
test('B04/B05 坏图后正常PNG/JPEG/WebP继续通过，合法CRC坏像素拒绝',()=>temporary(async dir=>{
 const bad=path.join(dir,'bad.bin');await writeFile(bad,'虚构坏图');const pool=createMediaValidationPool(limits,2);
 try{await assert.rejects(pool.validate(bad));for(const format of ['png','jpeg','webp']){const good=path.join(dir,'good.'+format);await writeFile(good,await sharp({create:{width:32,height:16,channels:3,background:'#337799'}}).toFormat(format).toBuffer());assert.equal((await pool.validate(good)).kind,'image');}
 const header=Buffer.alloc(13);header.writeUInt32BE(16);header.writeUInt32BE(16,4);header[8]=8;header[9]=2;const corrupt=path.join(dir,'corrupt.png');await writeFile(corrupt,Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',Buffer.from([1,2,3,4,5])),chunk('IEND',Buffer.alloc(0))]));await assert.rejects(validateMedia(corrupt,limits));await assert.rejects(pool.validate(corrupt));
 }finally{await pool.close();}
}));
class Worker extends EventEmitter{terminate(){this.emit('exit');return Promise.resolve();}postMessage({file}){if(file==='crash')queueMicrotask(()=>this.emit('error',Error('虚构崩溃')));else if(file!=='timeout')queueMicrotask(()=>this.emit('message',{ok:true,value:file}));}}
test('B04 崩溃与超时只影响当前任务，补槽后接受正常文件；关闭拒绝在途队列',async()=>{
 const pool=createMediaValidationPool(limits,1,{workerFactory:()=>new Worker(),timeoutMs:20});
 await assert.rejects(pool.validate('crash'));assert.equal(await pool.validate('正常1'),'正常1');await assert.rejects(pool.validate('timeout'));assert.equal(await pool.validate('正常2'),'正常2');const pending=assert.rejects(pool.validate('timeout')),queued=assert.rejects(pool.validate('正常3'));await pool.close();await Promise.all([pending,queued]);await assert.rejects(pool.validate('正常4'));
});
test('B12 同图并发合并，缓存有界，替换源版本重新生成',async()=>{
 const cache=createDerivedCache({maxBytes:8,maxEntryBytes:8,maxConcurrent:2});let calls=0;const generate=async()=>{calls++;await new Promise(r=>setTimeout(r,5));return Buffer.alloc(4,1);};await Promise.all(Array.from({length:10},()=>cache.get('源-v1',generate)));assert.equal(calls,1);await cache.get('源-v1',generate);assert.equal(calls,1);await cache.get('源-v2',generate);await cache.get('源-v3',generate);assert.equal(calls,3);assert.ok(cache.stats().bytes<=8);assert.equal(cache.peek('源-v1'),undefined);
});
test('B15 交接前失败保留part；改名后重入验证摘要；冲突不覆盖',()=>temporary(async dir=>{
 const m={size:6},part=path.join(dir,'upload.part'),zip=path.join(dir,'upload.zip');await writeFile(part,'abcdef');await assert.rejects(prepareImportArchive(m,dir,async()=>{throw Error('隔离落盘失败');}));assert.equal((await lstat(part)).size,6);await prepareImportArchive(m,dir,async()=>{});assert.equal((await lstat(zip)).size,6);await prepareImportArchive(m,dir,async()=>{});await writeFile(part,'abcdef');await assert.rejects(prepareImportArchive(m,dir,async()=>{}),/CONFLICT/);assert.equal(await readFile(zip,'utf8'),'abcdef');
}));
