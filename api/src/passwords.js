import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const derive=promisify(scrypt);
export const passwordParameters=Object.freeze({N:131072,r:8,p:1,maxmem:256*1024*1024,keylen:64,saltBytes:16,concurrency:2});
let active=0;
const dummySalt=randomBytes(16);
export function validPassword(value) { return typeof value==='string' && [...value].length>=6 && [...value].length<=128 && !/[\p{Cc}\p{Cf}]/u.test(value); }
export const validNewPassword=validPassword;
async function key(password,salt) {
  if(active>=2){const e=new Error('密码校验繁忙');e.status=429;e.code='AUTH_BUSY';throw e;}
  active++;
  try{return await derive(password,salt,64,{N:131072,r:8,p:1,maxmem:256*1024*1024});}finally{active--;}
}
export async function hashPassword(password) {
  if(!validPassword(password)){const e=new Error('密码须为6至128字符，不能含控制字符');e.status=400;e.code='INVALID_PASSWORD';throw e;}
  const salt=randomBytes(16), result=await key(password,salt);
  return `scrypt$131072$8$1$${salt.toString('hex')}$${result.toString('hex')}`;
}
export async function verifyPassword(password,encoded) {
  const match=typeof encoded==='string' && /^scrypt\$131072\$8\$1\$([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(encoded);
  // 未知账号/损坏摘要仍作同参数计算，不采信数据库中的任意高成本参数。
  const value=await key(password,match?Buffer.from(match[1],'hex'):dummySalt);
  const expected=match?Buffer.from(match[2],'hex'):Buffer.alloc(64);
  return timingSafeEqual(value,expected) && Boolean(match);
}
