import test from 'node:test';
import assert from 'node:assert/strict';
import {esaDefaults,normalizeESASettings} from '../src/esa-config.js';

test('默认自动开放公共媒体长缓存一年并自动预热，不缩成编辑触发',()=>{
 const {config}=normalizeESASettings({});
 assert.equal(config.publicCacheEnabled,true);assert.equal(config.autoPreload,true);assert.equal(config.preloadPaused,false);
 assert.equal(config.edgeCacheTtlSeconds,31536000);assert.equal(config.dailyPreloadLimit,10000);assert.deepEqual(config.publicCacheMediaIds,[]);
 assert.equal(esaDefaults.publicCacheEnabled,true);assert.equal(esaDefaults.autoPreload,true);assert.equal(esaDefaults.edgeCacheTtlSeconds,31536000);
});

test('公开图片失效保护默认关闭且只接受布尔值',()=>{
 assert.equal(normalizeESASettings({}).config.publicMutationGuardEnabled,false);
 assert.equal(esaDefaults.publicMutationGuardEnabled,false);
 assert.equal(normalizeESASettings({publicMutationGuardEnabled:true}).config.publicMutationGuardEnabled,true);
 for(const value of [1,'true',null,{},[]])assert.throws(()=>normalizeESASettings({publicMutationGuardEnabled:value}),error=>error.code==='INVALID_INPUT');
});

test('公开图片失效保护默认关闭且只接受布尔值',()=>{
 assert.equal(normalizeESASettings({}).config.publicMutationGuardEnabled,false);
 assert.equal(esaDefaults.publicMutationGuardEnabled,false);
 assert.equal(normalizeESASettings({publicMutationGuardEnabled:true}).config.publicMutationGuardEnabled,true);
 for(const value of [1,'true',null,{},[]])assert.throws(()=>normalizeESASettings({publicMutationGuardEnabled:value}),error=>error.code==='INVALID_INPUT');
});

test('后台TTL仅接受60至31536000整数秒',()=>{
 for(const edgeCacheTtlSeconds of [60,2592000,31536000])assert.equal(normalizeESASettings({edgeCacheTtlSeconds}).config.edgeCacheTtlSeconds,edgeCacheTtlSeconds);
 for(const edgeCacheTtlSeconds of [0,59,31536001,60.1,'2592000',null,Infinity])assert.throws(()=>normalizeESASettings({edgeCacheTtlSeconds}),error=>error.code==='INVALID_INPUT');
});

test('试点白名单严格uint64，去重后稳定排序，禁止内部失效门写入',()=>{
 assert.deepEqual(normalizeESASettings({publicCacheMediaIds:['243','242','243','18446744073709551615']}).config.publicCacheMediaIds,['242','243','18446744073709551615']);
 for(const publicCacheMediaIds of [['0'],['01'],['18446744073709551616'],[243],null,'243',Array(1001).fill('243')])assert.throws(()=>normalizeESASettings({publicCacheMediaIds}));
 assert.throws(()=>normalizeESASettings({publicMutationGate:{}}));
 assert.throws(()=>normalizeESASettings({publicCacheEnabled:1}));
});

test('普通设置归一化保留内部持久门，外部请求不能覆盖或删除它',()=>{
 const gate={id:'synthetic-internal-only',jobId:'synthetic-job'};
 const current={...esaDefaults,publicMutationGate:gate,publicCacheEnabled:true,publicCacheMediaIds:['243']};
 const next=normalizeESASettings({edgeCacheTtlSeconds:3600},current).config;
 assert.deepEqual(next.publicMutationGate,gate);assert.equal(next.publicCacheEnabled,true);assert.deepEqual(next.publicCacheMediaIds,['243']);
});
