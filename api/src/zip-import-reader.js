import {open,stat} from 'node:fs/promises';
import {createReadStream,createWriteStream} from 'node:fs';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createInflateRaw} from 'node:zlib';
import {createHash} from 'node:crypto';

const invalid=m=>{throw Error(m);};
const crcTable=Array.from({length:256},(_,i)=>{let n=i;for(let k=0;k<8;k++)n=n>>>1^((n&1)?0xedb88320:0);return n>>>0;});
function crcUpdate(crc,b){for(const n of b)crc=crc>>>8^crcTable[(crc^n)&255];return crc;}
const folded=s=>s.normalize('NFC').toLocaleLowerCase('en-US');
export function validFolderName(name){return typeof name==='string'&&name.length>0&&name.length<=160&&!/[<>:"/\\|?*\x00-\x1f]/.test(name)&&!/[. ]$/.test(name)&&!['.','..'].includes(name)&&! /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(name);}
function decode(raw,flags,extra){
 let name;try{name=new TextDecoder(flags&2048?'utf-8':'gb18030',{fatal:true}).decode(raw);}catch{invalid('ZIP文件名编码无效，请以UTF-8重新打包');}
 for(let i=0;i+4<=extra.length;){const kind=extra.readUInt16LE(i),n=extra.readUInt16LE(i+2);if(i+4+n>extra.length)invalid('ZIP扩展目录损坏');if(kind===1)invalid('当前不支持ZIP64，请拆分压缩包');if(kind===0x7075&&n>=5&&extra[i+4]===1){const crc=(crcUpdate(0xffffffff,raw)^0xffffffff)>>>0;if(extra.readUInt32LE(i+5)===crc)name=new TextDecoder('utf-8',{fatal:true}).decode(extra.subarray(i+9,i+4+n));}i+=4+n;}
 return name;
}
export async function inspectZip(file,limits){
 const size=(await stat(file)).size;if(size<22||size>limits.zipBytes)invalid('ZIP上传大小超过限制或文件不完整');
 const fd=await open(file,'r');
 try{
  const tail=Buffer.alloc(Math.min(size,65557));await fd.read(tail,0,tail.length,size-tail.length);
  let e=tail.length-22;while(e>=0&&(tail.readUInt32LE(e)!==0x06054b50||e+22+tail.readUInt16LE(e+20)!==tail.length))e--;
  if(e<0)invalid('不是完整ZIP文件');const count=tail.readUInt16LE(e+10),cdSize=tail.readUInt32LE(e+12),cdStart=tail.readUInt32LE(e+16),end=size-tail.length+e;
  if(tail.readUInt16LE(e+4)||tail.readUInt16LE(e+6)||count!==tail.readUInt16LE(e+8)||count===65535||count>limits.entries||cdSize>8_000_000||cdStart+cdSize!==end)invalid('ZIP目录过大、分卷或ZIP64不受支持');
  const cd=Buffer.alloc(cdSize);await fd.read(cd,0,cd.length,cdStart);let p=0,total=0;const entries=[],seen=new Set(),ranges=[];
  for(let i=0;i<count;i++){
   if(p+46>cd.length||cd.readUInt32LE(p)!==0x02014b50)invalid('ZIP目录损坏');const flags=cd.readUInt16LE(p+8),method=cd.readUInt16LE(p+10),crc=cd.readUInt32LE(p+16),compressed=cd.readUInt32LE(p+20),bytes=cd.readUInt32LE(p+24),n=cd.readUInt16LE(p+28),x=cd.readUInt16LE(p+30),c=cd.readUInt16LE(p+32),offset=cd.readUInt32LE(p+42),attr=cd.readUInt32LE(p+38);
   if(p+46+n+x+c>cd.length||n>1024||!n||flags&1||flags&64||![0,8].includes(method)||bytes===0xffffffff||offset===0xffffffff||cd.readUInt16LE(p+34)||(attr>>>16&0xf000)===0xa000)invalid('ZIP含加密、不支持的压缩方式、软链接或非法条目');
   const raw=cd.subarray(p+46,p+46+n),name=decode(raw,flags,cd.subarray(p+46+n,p+46+n+x));p+=46+n+x+c;
   const dir=name.endsWith('/'),parts=(dir?name.slice(0,-1):name).split('/');
   if(parts.some(s=>!validFolderName(s))||seen.has(folded(name)))invalid('ZIP路径非法或名称重复：'+name);seen.add(folded(name));
   if((total+=bytes)>limits.expandedBytes||bytes>Math.max(limits.imageBytes,limits.excelBytes)||compressed>limits.zipBytes||(bytes>1_000_000&&bytes/Math.max(compressed,1)>300))invalid('ZIP解压体积或压缩比例超过安全限制');
   if(dir&&(bytes||compressed>(method===8?2:0)))invalid('ZIP目录项内容无效');
   const head=Buffer.alloc(30);if(offset+30>cdStart||(await fd.read(head,0,30,offset)).bytesRead!==30||head.readUInt32LE(0)!==0x04034b50||head.readUInt16LE(6)!==flags||head.readUInt16LE(8)!==method||head.readUInt16LE(26)!==n)invalid('ZIP本地目录不一致');
   const localName=Buffer.alloc(n);await fd.read(localName,0,n,offset+30);if(!localName.equals(raw))invalid('ZIP文件名声明不一致');
   const start=offset+30+n+head.readUInt16LE(28),finish=start+compressed;if(finish>cdStart||method===0&&compressed!==bytes)invalid('ZIP文件边界无效');ranges.push([offset,finish]);entries.push({name,dir,parts,bytes,compressed,start,crc,method});
  }
  if(p!==cd.length)invalid('ZIP目录长度不一致');ranges.sort((a,b)=>a[0]-b[0]);for(let i=1;i<ranges.length;i++)if(ranges[i][0]<ranges[i-1][1])invalid('ZIP条目范围重叠');
  return {entries,expandedBytes:total,zipBytes:size};
 }finally{await fd.close();}
}
export async function extractEntry(zip,entry,destination,signal){
 if(!entry.compressed||!entry.bytes)invalid('ZIP内文件为空：'+entry.name);
 let bytes=0,crc=0xffffffff;const sha=createHash('sha256');
 const check=new Transform({transform(chunk,_encoding,cb){bytes+=chunk.length;if(bytes>entry.bytes){cb(Error('ZIP实际解压量超出声明'));return;}crc=crcUpdate(crc,chunk);sha.update(chunk);cb(null,chunk);}});
 const streams=[createReadStream(zip,{start:entry.start,end:entry.start+entry.compressed-1})];if(entry.method===8)streams.push(createInflateRaw());streams.push(check,createWriteStream(destination,{flags:'wx',mode:0o600}));await pipeline(...streams,{signal});
 if(bytes!==entry.bytes||((crc^0xffffffff)>>>0)!==entry.crc)invalid('ZIP文件CRC或长度校验失败：'+entry.name);return sha.digest('hex');
}
const natural=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
export function sortPictures(entries){
 const sorted=[...entries].sort((a,b)=>natural.compare(a.parts.at(-1),b.parts.at(-1)));
 for(let i=1;i<sorted.length;i++)if(natural.compare(sorted[i-1].parts.at(-1),sorted[i].parts.at(-1))===0)invalid('图片文件名排序存在歧义：'+sorted[i].name);return sorted;
}
