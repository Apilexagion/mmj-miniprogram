import test from 'node:test';
import assert from 'node:assert/strict';
import {publicMediaPath,publicMediaCacheControl} from '../src/public-media.js';

test('公开URL合同完整保留归属、尺寸及内容水印版本，固定唯一参数顺序',()=>{
 assert.equal(publicMediaPath({mediaId:'243',planId:'30',planVersion:5,watermarkVersion:17}),'/api/v1/media/243/content?ownerType=plan&ownerId=30&size=original&public=1&v=5&wmv=17');
 assert.equal(publicMediaPath({mediaId:'18446744073709551615',planId:'1',planVersion:4294967295,watermarkVersion:'4294967295'}),'/api/v1/media/18446744073709551615/content?ownerType=plan&ownerId=1&size=original&public=1&v=4294967295&wmv=4294967295');
 const base={mediaId:'243',planId:'30',planVersion:5,watermarkVersion:17};
 for(const invalid of [{mediaId:'0243'},{mediaId:'18446744073709551616'},{planId:'0'},{planId:'30&extra=1'},{planVersion:'05'},{planVersion:0},{watermarkVersion:4294967296},{watermarkVersion:undefined}])assert.throws(()=>publicMediaPath({...base,...invalid}),TypeError);
});
test('仅有效且已启用的公开策略给共享缓存新鲜期，浏览器仍立即验证',()=>{
 assert.equal(publicMediaCacheControl({enabled:true,ttlSeconds:2592000}),'public, max-age=0, s-maxage=2592000, must-revalidate');
 assert.equal(publicMediaCacheControl({enabled:true,ttlSeconds:1}),'public, max-age=0, s-maxage=1, must-revalidate');
 for(const policy of [undefined,{}, {enabled:false,ttlSeconds:2592000},{enabled:true,ttlSeconds:0},{enabled:true,ttlSeconds:31536001},{enabled:true,ttlSeconds:Infinity},{enabled:true,ttlSeconds:'2592000'}])assert.equal(publicMediaCacheControl(policy),'public, no-cache, max-age=0, s-maxage=0, must-revalidate');
});
