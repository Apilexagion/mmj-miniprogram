import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,lstat,rm,mkdir,symlink} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {EventEmitter} from 'node:events';
import {createESAVault,normalizeESASettings,esaDefaults} from '../src/esa-config.js';
import {jobCounts,jobStatus,stableUUID} from '../src/esa-store.js';
import {publicESAAddress,checkESAOrigin} from '../src/esa-origin.js';

test('密钥AES-GCM落盘不含明文，重启实例可解密，篡改密文与错误主密钥失败闭锁',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'mmj-esa-vault-'));
 try{const credentials={accessKeyId:'LTAI_TEST_FIXTURE',accessKeySecret:'fixture-only-32-byte-secret-value'},vault=createESAVault(dir),encrypted=await vault.seal(credentials);
 assert.ok(!encrypted.includes(credentials.accessKeyId));assert.ok(!encrypted.includes(credentials.accessKeySecret));assert.deepEqual(await createESAVault(dir).unseal(encrypted),credentials);
 const key=await readFile(path.join(dir,'esa-cache/master.key'));assert.equal(key.length,32);assert.equal((await lstat(path.join(dir,'esa-cache/master.key'))).size,32);
 const modified=JSON.parse(encrypted);modified.data=Buffer.from('changed').toString('base64');await assert.rejects(vault.unseal(JSON.stringify(modified)),e=>e.code==='ESA_CREDENTIALS_UNAVAILABLE');
 await writeFile(path.join(dir,'esa-cache/master.key'),Buffer.alloc(32,7));await assert.rejects(createESAVault(dir).unseal(encrypted),e=>e.code==='ESA_CREDENTIALS_UNAVAILABLE');
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('设置严格值域与只换完整密钥，禁止未知字段和带端口/路径/身份域名',()=>{
 assert.deepEqual(normalizeESASettings({}).config,esaDefaults);
 for(const body of [{domain:'https://example.com'},{domain:'a.example.com:443'},{siteId:'9007199254740993'},{accessKeyId:'onlyone'},{autoPreload:1},{batchSize:0},{requestsPerMinute:61},{dailyPreloadLimit:-1},{maxAttempts:11},{accessKeySecret:' '},{credentials:'x'}])assert.throws(()=>normalizeESASettings(body));
 assert.equal(normalizeESASettings({domain:'cdn.example.com',siteId:'10001',batchSize:100}).config.domain,'cdn.example.com');
});
test('主密钥丢失时读取失败闭锁且不隐式创建新主密钥',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'mmj-esa-key-loss-'));
 try{
  const credentials={accessKeyId:'LTAI_TEST_FIXTURE',accessKeySecret:'fixture-only-32-byte-secret-value'},encrypted=await createESAVault(dir).seal(credentials),file=path.join(dir,'esa-cache/master.key');
  await rm(file);const recovered=createESAVault(dir);
  await assert.rejects(recovered.unseal(encrypted),e=>e.code==='ESA_CREDENTIALS_UNAVAILABLE');
  await assert.rejects(lstat(file),e=>e.code==='ENOENT');
  const replacement=await recovered.seal(credentials);assert.deepEqual(await recovered.unseal(replacement),credentials);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('真实任务计数互斥且已提交100%不能冒充预热完成',()=>{
 const counts=jobCounts([{state:'queued',n:'1'},{state:'submitted',n:'3'},{state:'succeeded',n:'2'},{state:'failed',n:'1'}]);assert.equal(counts.total,7);assert.equal(jobStatus(counts),'running');assert.equal(jobStatus({...counts,unknown:1}),'unknown');assert.equal(jobStatus(jobCounts([{state:'succeeded',n:3},{state:'failed',n:1}])),'partial_failed');assert.equal(stableUUID('same'),stableUUID('same'));assert.notEqual(stableUUID('same'),stableUUID('changed'));
});
test('源站探测仅公网，拒绝环回/私网/链路本地/映射IPv6及文档网段',async()=>{
 for(const address of ['127.0.0.1','10.0.0.1','172.16.1.1','192.168.1.1','169.254.169.254','100.64.0.1','::1','::ffff:127.0.0.1','fc00::1','fe80::1','2001:db8::1'])assert.equal(publicESAAddress(address),false,address);
 for(const address of ['1.1.1.1','8.8.8.8','2606:4700:4700::1111'])assert.equal(publicESAAddress(address),true,address);
 let called=false;const result=await checkESAOrigin({url:'https://cdn.example.com/api/v1/media/1/content?ownerType=plan&ownerId=1',kind:'image'},{resolver:async()=>[{address:'127.0.0.1',family:4}],request:()=>{called=true;}});assert.equal(result.code,'ORIGIN_DNS_UNSAFE');assert.equal(called,false);
});
test('匿名HEAD no-store/身份依赖/私有图片/跳转不提交，可缓存水印图通过',async()=>{
  const resource={url:'https://cdn.example.com/api/v1/media/1/content?ownerType=plan&ownerId=1&size=original&public=1&v=3&wmv=7',kind:'image',planVersion:3,watermarkVersion:7};
 async function probe(headers,statusCode=200){return checkESAOrigin(resource,{resolver:async()=>[{address:'8.8.8.8',family:4}],request:(_u,options,callback)=>{assert.equal(options.method,'HEAD');assert.equal(options.agent,false);assert.ok(!options.headers.Authorization);const req=new EventEmitter();req.end=()=>queueMicrotask(()=>callback({statusCode,headers,resume(){}}));return req;}});}
 const valid={'cache-control':'public,no-cache,max-age=0,s-maxage=0,must-revalidate','content-type':'image/jpeg','content-length':'1234','etag':'"plan-watermarked-sha256-v2-1-'+ 'a'.repeat(64) +'"','x-mmj-cache-scope':'public-watermarked-plan-original','x-mmj-media-protection':'watermarked','x-mmj-watermark-version':'7'};
 assert.equal((await probe({...valid,'cache-control':'private,no-store'})).code,'ORIGIN_CACHE_DISABLED');assert.equal((await probe({...valid,vary:'Authorization, Cookie'})).code,'ORIGIN_CACHE_DISABLED');assert.equal((await probe({...valid,'set-cookie':['auth=x']})).ok,false);assert.equal((await probe({...valid,'x-mmj-media-protection':'unwatermarked'})).ok,false);assert.equal((await probe({...valid,'x-mmj-watermark-version':'6'})).code,'ORIGIN_WATERMARK_UNCONFIRMED');assert.equal((await probe(valid,302)).ok,false);assert.equal((await probe(valid)).ok,true);assert.equal((await probe({...valid,etag:'W/'+valid.etag})).code,'ORIGIN_CACHE_DISABLED');
});
