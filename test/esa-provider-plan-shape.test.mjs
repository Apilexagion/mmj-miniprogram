import test from 'node:test';
import assert from 'node:assert/strict';
import ESA from '@alicloud/esa20240910';
import OpenApi from '@alicloud/openapi-core';
import { createAliyunESA } from '../src/esa-provider.js';

// 运行真实 provider 和已安装官方 SDK；仅替换 SDK callApi 运输层。
// PascalCase 夹具经官方 SDK cast 解码，不连接 ESA，不证明云端套餐或真实剩余额度。
const NOW = Date.parse('2026-12-02T06:00:00Z');
const SITE = { SiteId: 7, SiteName: 'example.com', Status: 'active' };
const URL = 'https://static.example.com/a.jpg';
const QUOTA = { Quota: '10000', Usage: '10', Quota30Day: '200000', Usage30Day: '20' };
const EMPTY_QUOTA = { limit: null, used: null, remaining: null, limit30Day: null, used30Day: null, remaining30Day: null };

function fixture({ site = { ...SITE, PlanName: 'basicplan' }, listSite = site, quota = QUOTA } = {}) {
  const client = new ESA.default(new OpenApi.$OpenApiUtil.Config({
    accessKeyId: 'fixture-key', accessKeySecret: 'fixture-secret',
    endpoint: 'esa.cn-hangzhou.aliyuncs.com', regionId: 'cn-hangzhou',
  }));
  const calls = [];
  const responses = {
    ListSites: { Sites: [listSite], TotalCount: 1 },
    GetSite: { SiteModel: site },
    ListRecords: { Records: [{ SiteId: 7, Proxied: true, RecordName: 'static.example.com' }], TotalCount: 1 },
    ListInstanceQuotas: { Status: 'online', Quotas: [
      { QuotaName: 'preload', QuotaValue: '10000', QuotaValueType: 'num' },
      { QuotaName: 'refresh_file', QuotaValue: '10000', QuotaValueType: 'num' },
    ] },
    GetTieredCache: { CacheArchitectureMode: 'edge_regional' },
    GetPurgeQuota: quota,
  };
  client.callApi = async (parameters, request, runtime) => {
    calls.push({ action: parameters.action, query: request.query, runtime });
    assert.ok(Object.hasOwn(responses, parameters.action), `未允许的 SDK 操作：${parameters.action}`);
    return { statusCode: 200, headers: {}, body: responses[parameters.action] };
  };
  return { provider: createAliyunESA({}, { client, now: () => NOW }), calls };
}

test('当前官方模型同时声明两种套餐字段，配额仅有已知顶层字段', () => {
  const siteNames = ESA.GetSiteResponseBodySiteModel.names();
  assert.equal(siteNames.planSpecName, 'PlanSpecName');
  assert.equal(siteNames.planName, 'PlanName');
  assert.deepEqual(ESA.GetPurgeQuotaResponseBody.names(), {
    quota: 'Quota', quota30Day: 'Quota30Day', requestId: 'RequestId', usage: 'Usage', usage30Day: 'Usage30Day',
  });
});

test('真实 SDK 解码的 GetSite 仅 PlanName 时，详情与站点列表一致可用', async () => {
  const { provider, calls } = fixture();
  const result = await provider.discover(7);
  assert.equal(result.plan, 'basicplan');
  assert.equal(result.sites[0].plan, 'basicplan');
  assert.equal(result.preloadSupported, true);
  assert.equal(result.purgeSupported, true);
  assert.equal(result.preloadAvailable, true);
  assert.equal(result.purgeAvailable, true);
  assert.deepEqual(result.quotas.preload, { limit: 10000, used: 10, remaining: 9990, limit30Day: 200000, used30Day: 20, remaining30Day: 199980 });
  assert.deepEqual(calls.filter(({ action }) => action === 'GetPurgeQuota').map(({ query }) => query.Type).sort(), ['file', 'preload']);
  assert.equal(calls.every(({ runtime }) => runtime.autoretry === false && runtime.maxAttempts === 1), true);
});

test('空 PlanSpecName 回退到 PlanName', async () => {
  const { provider } = fixture({ site: { ...SITE, PlanSpecName: '', PlanName: 'basicplan' } });
  const result = await provider.discover(7);
  assert.equal(result.plan, 'basicplan');
  assert.equal(result.preloadAvailable, true);
});

test('PlanSpecName 优先，免费规格不可被 PlanName 回退绕过', async () => {
  const { provider } = fixture({ site: { ...SITE, PlanSpecName: 'free', PlanName: 'basicplan' } });
  const result = await provider.discover(7);
  assert.equal(result.plan, 'free');
  assert.equal(result.preloadSupported, false);
  assert.equal(result.preloadAvailable, false);
  assert.equal(result.purgeAvailable, true);
  const { provider: paid } = fixture({ site: { ...SITE, PlanSpecName: 'standardplan', PlanName: 'free' } });
  assert.equal((await paid.discover(7)).preloadAvailable, true);
});

test('回退得到免费套餐仍关闭预热，刷新继续按明确权益及配额判断', async () => {
  const { provider } = fixture({ site: { ...SITE, PlanName: 'free' } });
  const result = await provider.discover(7);
  assert.equal(result.plan, 'free');
  assert.equal(result.preloadAvailable, false);
  assert.equal(result.purgeAvailable, true);
});

test('缺失或未知套餐保持闭锁，未知非空规格不被另一字段覆盖', async () => {
  for (const fields of [{}, { PlanSpecName: '', PlanName: '' }, { PlanName: 'unknown' }, { PlanSpecName: 'unknown', PlanName: 'basicplan' }]) {
    const { provider } = fixture({ site: { ...SITE, ...fields } });
    const result = await provider.discover(7);
    assert.equal(result.preloadSupported, false);
    assert.equal(result.purgeSupported, false);
    assert.equal(result.preloadAvailable, false);
    assert.equal(result.purgeAvailable, false);
  }
});

test('详情缺少套餐时，不用列表中的已知套餐猜测详情资格', async () => {
  const { provider } = fixture({ site: SITE, listSite: { ...SITE, PlanSpecName: 'standardplan' } });
  const result = await provider.discover(7);
  assert.equal(result.sites[0].plan, 'standardplan');
  assert.equal(result.plan, '');
  assert.equal(result.preloadSupported, false);
  assert.equal(result.purgeSupported, false);
});

test('仅有未知嵌套或别名配额时，不从套餐权益猜测额度且禁止提交', async () => {
  for (const quota of [{ Data: QUOTA }, { QuotaInfo: QUOTA }, { PreloadQuota: '10000', UsedQuota: '10', Remaining: '9990' }]) {
    const { provider, calls } = fixture({ quota });
    const result = await provider.discover(7);
    assert.deepEqual(result.quotas.preload, EMPTY_QUOTA);
    assert.deepEqual(result.quotas.purge, EMPTY_QUOTA);
    assert.equal(result.preloadSupported, false);
    assert.equal(result.purgeSupported, false);
    await assert.rejects(provider.submit('preload', 7, [URL]), { code: 'ESA_FEATURE_UNAVAILABLE', uncertain: false });
    await assert.rejects(provider.submit('purge', 7, [URL]), { code: 'ESA_FEATURE_UNAVAILABLE', uncertain: false });
    assert.equal(calls.some(({ action }) => action === 'PreloadCaches' || action === 'PurgeCaches'), false);
  }
});

test('顶层任一必要日配额字段或月上限缺失、格式非法时保持闭锁', async () => {
  const invalid = [
    { Usage: '10', Quota30Day: '0' },
    { Quota: '10000', Quota30Day: '0' },
    { Quota: '10000', Usage: '10' },
    { Quota: '10000', Usage: '10', Quota30Day: '200000' },
    ...['', '-1', '1.5', '0x100', 'Infinity', '9007199254740992'].map((Quota) => ({ ...QUOTA, Quota })),
  ];
  for (const quota of invalid) {
    const { provider } = fixture({ quota });
    const result = await provider.discover(7);
    assert.equal(result.preloadSupported, false);
    assert.equal(result.purgeSupported, false);
    assert.equal(result.preloadAvailable, false);
    assert.equal(result.purgeAvailable, false);
  }
});

test('明确 Quota30Day=0 只表示未配置月上限，日配额仍必须明确且足够', async () => {
  const { provider } = fixture({ quota: { Quota: '100', Usage: '99', Quota30Day: '0' } });
  const result = await provider.discover(7);
  assert.deepEqual(result.quotas.preload, { limit: 100, used: 99, remaining: 1, limit30Day: 0, used30Day: null, remaining30Day: null });
  assert.equal(result.preloadAvailable, true);
  const { provider: exhausted } = fixture({ quota: { Quota: '100', Usage: '100', Quota30Day: '0' } });
  const exhaustedResult = await exhausted.discover(7);
  assert.equal(exhaustedResult.preloadSupported, true);
  assert.equal(exhaustedResult.preloadAvailable, false);
  assert.equal(exhaustedResult.purgeAvailable, false);
});

test('未知嵌套即便声称有额度，也不能覆盖明确顶层已用尽配额', async () => {
  const { provider } = fixture({ quota: { Quota: '100', Usage: '100', Quota30Day: '0', Data: QUOTA, Remaining: '9999' } });
  const result = await provider.discover(7);
  assert.equal(result.quotas.preload.remaining, 0);
  assert.equal(result.preloadSupported, true);
  assert.equal(result.preloadAvailable, false);
  assert.equal(result.purgeAvailable, false);
});
