// 仅解析受限上传文件。工作线程限制恶意容器的CPU时间和堆内存，不执行解码或转码。
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {open,readFile,stat} from 'node:fs/promises';
import {fileTypeFromBuffer} from 'file-type';
import {imageSize} from 'image-size';
import {createFile} from 'mp4box';

export function validateMedia(file,limits){
 return new Promise((resolve,reject)=>{
  const worker=new Worker(new URL(import.meta.url),{workerData:{file,limits},resourceLimits:{maxOldGenerationSizeMb:128,maxYoungGenerationSizeMb:16}});
  let settled=false;
  const finish=(e,v)=>{if(settled)return;settled=true;clearTimeout(timer);void worker.terminate();e?reject(new Error(e==='FILE_TOO_LARGE'?e:'INVALID_MEDIA')):resolve(v);};
  const timer=setTimeout(()=>finish(true),10000);
  worker.once('message',v=>finish(v.ok?false:v.code??true,v.value));worker.once('error',()=>finish(true));worker.once('exit',()=>finish(true));
 });
}
function requireValue(value){if(!value)throw new Error('INVALID_MEDIA');}
function crc32(data){let crc=0xffffffff;for(const byte of data){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function imageStructure(b,ext){
 if(ext==='png'){
  let pos=8,ended=false,data=false,first=true;
  while(pos<b.length){requireValue(pos+12<=b.length);const n=b.readUInt32BE(pos),end=pos+12+n;requireValue(end<=b.length);const type=b.toString('ascii',pos+4,pos+8);requireValue(!first||type==='IHDR');first=false;requireValue(crc32(b.subarray(pos+4,pos+8+n))===b.readUInt32BE(pos+8+n));if(type==='IDAT')data=true;if(type==='IEND'){requireValue(n===0&&end===b.length);ended=true;}pos=end;}
  requireValue(ended&&data);
 }else if(ext==='webp'){
  requireValue(b.length>=20&&b.readUInt32LE(4)+8===b.length);let p=12,frames=0;
  while(p<b.length){requireValue(p+8<=b.length);const n=b.readUInt32LE(p+4),type=b.toString('ascii',p,p+4);requireValue(n>0&&p+8+n+(n%2)<=b.length);if(['VP8 ','VP8L','ANMF'].includes(type))frames++;p+=8+n+(n%2);}requireValue(p===b.length&&frames>0);
 }else{
  requireValue(b.length>12&&b.readUInt16BE(0)===0xffd8&&b.readUInt16BE(b.length-2)===0xffd9);
  let p=2,scan=false;
  while(p<b.length-2){requireValue(b[p++]===255);while(b[p]===255)p++;const marker=b[p++];if(marker===0xd9)break;if(marker===0||marker===0xd8)throw new Error('INVALID_MEDIA');if(marker===1||(marker>=0xd0&&marker<=0xd7))continue;requireValue(p+2<=b.length);const n=b.readUInt16BE(p);requireValue(n>=2&&p+n<=b.length);p+=n;
   if(marker===0xda){scan=true;while(p<b.length-2){if(b[p]===255&&b[p+1]!==0&&b[p+1]!==255&&!(b[p+1]>=0xd0&&b[p+1]<=0xd7))break;p++;}}
  }requireValue(scan);
 }
}
async function video(file,size){
 const fd=await open(file,'r');
 try{
  // mdat仅核对边界，不交给解析器缓存；累计元数据最多16MB，单个盒最多8MB。
  const boxes=[],mdat=[];let pos=0,total=0,count=0;
  while(pos<size){requireValue(++count<=10000&&pos+8<=size);const head=Buffer.alloc(16);await fd.read(head,0,Math.min(16,size-pos),pos);let n=head.readUInt32BE(0),header=8;const type=head.toString('ascii',4,8);
   if(n===1){requireValue(pos+16<=size);const wide=head.readBigUInt64BE(8);requireValue(wide<=BigInt(Number.MAX_SAFE_INTEGER));n=Number(wide);header=16;}else if(n===0)n=size-pos;
   requireValue(n>=header&&pos+n<=size);
   if(type==='mdat')mdat.push([pos+header,pos+n]);
   if(['ftyp','moov','moof'].includes(type)){total+=n;requireValue(n<=8_000_000&&total<=16_000_000);const b=Buffer.alloc(n);requireValue((await fd.read(b,0,n,pos)).bytesRead===n);boxes.push({pos,type,b});}
   pos+=n;
  }
  requireValue(pos===size&&mdat.length&&boxes.filter(b=>b.type==='moov').length===1&&boxes.some(b=>b.type==='ftyp'));
  const mp4=createFile(false);let info,error=false;mp4.onError=()=>{error=true;};mp4.onReady=v=>{info=v;};
  for(const box of boxes){const a=box.b.buffer.slice(box.b.byteOffset,box.b.byteOffset+box.b.length);a.fileStart=box.pos;mp4.appendBuffer(a);}mp4.flush();
  requireValue(!error&&info&&info.videoTracks?.length>0&&info.tracks.length<=32);
  let samples=0;
  for(const track of info.tracks){const entries=mp4.getTrackSamplesInfo(track.id);requireValue(Array.isArray(entries));samples+=entries.length;requireValue(samples<=1_000_000);for(const s of entries)requireValue(Number.isSafeInteger(s.offset)&&Number.isSafeInteger(s.size)&&s.size>0&&mdat.some(([start,end])=>s.offset>=start&&s.offset+s.size<=end));}
  requireValue(samples>0);
  const v=info.videoTracks[0].codec,a=info.audioTracks?.[0]?.codec??null;requireValue(typeof v==='string'&&v.length<=32&&(!a||a.length<=32));
  return {videoCodec:v,audioCodec:a,compatibility:/^(avc1|avc3)/.test(v)&&(!a||/^mp4a\.40\./.test(a))?'preferred':'播放兼容性待客户端验证，建议H.264/AAC'};
 }finally{await fd.close();}
}
async function inspect({file,limits}){
 const {size}=await stat(file);requireValue(size>0);if(size>limits.videoMaxBytes)throw new Error('FILE_TOO_LARGE');
 const f=await open(file,'r');let header;try{header=Buffer.alloc(Math.min(size,65536));await f.read(header,0,header.length,0);}finally{await f.close();}
 const detected=await fileTypeFromBuffer(header);requireValue(detected&&['jpg','png','webp','mp4'].includes(detected.ext));
 if(detected.ext==='mp4')return {kind:'video',ext:'mp4',mime:'video/mp4',sizeBytes:size,...await video(file,size)};
 if(size>limits.imageMaxBytes)throw new Error('FILE_TOO_LARGE');const b=await readFile(file),dimensions=imageSize(b);requireValue(Number.isInteger(dimensions.width)&&Number.isInteger(dimensions.height)&&dimensions.width>0&&dimensions.height>0&&dimensions.width<=16384&&dimensions.height<=16384&&dimensions.width*dimensions.height<=64_000_000);imageStructure(b,detected.ext);
 return {kind:'image',ext:detected.ext,mime:detected.mime,sizeBytes:size,width:dimensions.width,height:dimensions.height};
}
// 批量导入复用两个受限工作线程，避免为一万张图片创建一万个线程。
export function createMediaValidationPool(limits,size=2){
 const workers=Array.from({length:size},()=>({worker:new Worker(new URL(import.meta.url),{workerData:{pool:true},resourceLimits:{maxOldGenerationSizeMb:128,maxYoungGenerationSizeMb:16}}),busy:false}));
 const queue=[];let closed=false;
 function pump(){for(const slot of workers){if(slot.busy||!queue.length||closed)continue;const item=queue.shift();slot.busy=true;let done=false;
  const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);slot.worker.off('message',message);slot.worker.off('error',failed);slot.worker.off('exit',failed);slot.busy=false;error?item.reject(Error('INVALID_MEDIA')):item.resolve(value);if(error){closed=true;for(const q of queue.splice(0))q.reject(Error('INVALID_MEDIA'));}else pump();};
  const message=m=>finish(!m.ok,m.value),failed=()=>finish(true);const timer=setTimeout(()=>{finish(true);void slot.worker.terminate();},10000);
  slot.worker.once('message',message);slot.worker.once('error',failed);slot.worker.once('exit',failed);slot.worker.postMessage({file:item.file,limits});
 }}
 return {validate:file=>new Promise((resolve,reject)=>{if(closed){reject(Error('INVALID_MEDIA'));return;}queue.push({file,resolve,reject});pump();}),close:async()=>{closed=true;for(const q of queue.splice(0))q.reject(Error('INVALID_MEDIA'));await Promise.all(workers.map(s=>s.worker.terminate()));}};
}
if(!isMainThread){const run=async data=>{try{parentPort.postMessage({ok:true,value:await inspect(data)});}catch(e){parentPort.postMessage({ok:false,code:e.message==='FILE_TOO_LARGE'?'FILE_TOO_LARGE':'INVALID_MEDIA'});}};if(workerData.pool)parentPort.on('message',run);else await run(workerData);}
