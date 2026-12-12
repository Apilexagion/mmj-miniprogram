import test from 'node:test';
import assert from 'node:assert/strict';
import { createAliyunESA, ESAProviderError } from '../src/esa-provider.js';

const NOW = Date.parse('2026-12-01T08:00:00Z');
const URL1 = 'https://static.example.com/a.jpg';
const URL2 = 'https://static.example.com/b.mp4';
const SITE = { siteId: 7, siteName: 'example.com', status: 'active', planSpecName: 'standardplan' };
const CREDENTIALS = { accessKeyId: 'fixture-key', accessKeySecret: 'fixture-secret' };
const sentAt = new Date(NOW - 60_000).toISOString();

function fixture(overrides = {}, options = {}) {
  const calls = [];
  const responses = {
    listSitesWithOptions: { sites: [SITE], totalCount: 1 },
    getSiteWithOptions: { siteModel: SITE },
    listRecordsWithOptions: { records: [{ siteId: 7, proxied: true, recordName: 'static.example.com' }], totalCount: 1 },
    listInstanceQuotasWithOptions: { status: 'online', quotas: [
      { quotaName: 'preload', quotaValue: '10000', quotaValueType: 'num' },
      { quotaName: 'refresh_file', quotaValue: '10000', quotaValueType: 'num' },
    ] },
    getTieredCacheWithOptions: { cacheArchitectureMode: 'edge_smart' },
    getPurgeQuotaWithOptions: { quota: '10000', usage: '10', quota30Day: '0', usage30Day: '0' },
    preloadCachesWithOptions: { taskId: 'task-7', requestId: 'request-7' },
    purgeCachesWithOptions: { taskId: 'task-8', requestId: 'request-8' },
    describePreloadTasksWithOptions: { tasks: [], totalCount: 0 },
    describePurgeTasksWithOptions: { tasks: [], totalCount: 0 },
    ...overrides,
  };
  const client = Object.fromEntries(Object.entries(responses).map(([method, response]) => [method, async (request, runtime) => {
    calls.push({ method, request, runtime });
    const value = typeof response === 'function' ? await response(request, runtime) : response;
    return { body: value };
  }]));
  return { provider: createAliyunESA(CREDENTIALS, { client, now: () => NOW, ...options }), calls };
}

test('真实官方 SDK 可以仅初始化，尚不发起云请求', () => {
  const provider = createAliyunESA(CREDENTIALS);
  assert.deepEqual(Object.keys(provider).sort(), ['describe', 'discover', 'submit']);
});

test('连接发现严格验证套餐、配额、激活状态和精确 Proxied 域名', async () => {
  const { provider, calls } = fixture({ listRecordsWithOptions: { records: [
    { siteId: 7, proxied: true, recordName: 'STATIC.example.com' },
    { siteId: 7, proxied: true, recordName: '*.example.com' },
    { siteId: 7, proxied: false, recordName: 'private.example.com' },
    { siteId: 8, proxied: true, recordName: 'foreign.example.com' },
  ], totalCount: 4 } });
  const result = await provider.discover(7);
  assert.deepEqual(result.domains, ['static.example.com']);
  assert.equal(result.preloadAvailable, true);
  assert.equal(result.purgeAvailable, true);
  assert.deepEqual(result.quotas.preload, { limit: 10000, used: 10, remaining: 9990, limit30Day: 0, used30Day: 0, remaining30Day: 0 });
  assert.equal(result.checkedAt, new Date(NOW).toISOString());
  const entitlement = calls.find(({ method }) => method === 'listInstanceQuotasWithOptions');
  assert.equal(entitlement.request.quotaNames, 'preload,refresh_file');
  assert.equal(calls.filter(({ method }) => method === 'getPurgeQuotaWithOptions').map(({ request }) => request.type).sort().join(','), 'file,preload');
});

test('免费版只关闭预热，URL 刷新仍以真实权益判断', async () => {
  const { provider } = fixture({ getSiteWithOptions: { siteModel: { ...SITE, planSpecName: 'free' } } });
  const result = await provider.discover(7);
  assert.equal(result.preloadAvailable, false);
  assert.equal(result.purgeAvailable, true);
});

test('套餐不在线、未知套餐、未知配额分别关闭功能', async () => {
  const cases = [
    { listInstanceQuotasWithOptions: { status: 'offline', quotas: [] } },
    { getSiteWithOptions: { siteModel: { ...SITE, planSpecName: '' } } },
    { getPurgeQuotaWithOptions: { quota: '100', usage: '0' } },
    { getPurgeQuotaWithOptions: { quota: '100', usage: '0', quota30Day: '500', usage30Day: '500' } },
  ];
  for (const overrides of cases) {
    const { provider } = fixture(overrides);
    const result = await provider.discover(7);
    assert.equal(result.preloadAvailable, false);
    assert.equal(result.purgeAvailable, false);
  }
});

test('仅边缘缓存层或查询架构失败时禁止预热', async () => {
  for (const response of [{ cacheArchitectureMode: 'edge' }, () => { throw new Error('sensitive'); }]) {
    const { provider } = fixture({ getTieredCacheWithOptions: response });
    const result = await provider.discover(7);
    assert.equal(result.preloadAvailable, false);
    assert.equal(result.purgeAvailable, true);
    assert.equal(JSON.stringify(result).includes('sensitive'), false);
  }
});
test('套餐能力与暂时用尽配额分离，队列可以等待日/月预算恢复', async () => {
  const {provider}=fixture({getPurgeQuotaWithOptions:{quota:'100',usage:'100',quota30Day:'500',usage30Day:'500'}});
  const result=await provider.discover(7);
  assert.equal(result.preloadSupported,true);assert.equal(result.purgeSupported,true);
  assert.equal(result.preloadAvailable,false);assert.equal(result.purgeAvailable,false);
  await assert.rejects(provider.submit('preload',7,[URL1]),e=>e instanceof ESAProviderError&&!e.uncertain);
});

test('多个站点未选定时只返回候选，不猜测站点', async () => {
  const { provider, calls } = fixture({ listSitesWithOptions: { sites: [SITE, { ...SITE, siteId: 8 }], totalCount: 2 } });
  const result = await provider.discover();
  assert.equal(result.sites.length, 2);
  assert.equal(result.preloadAvailable, false);
  assert.equal(calls.length, 1);
});

test('提交使用官方模型，禁用 SDK 自动重试，成功只代表已提交', async () => {
  const { provider, calls } = fixture();
  assert.deepEqual(await provider.submit('preload', 7, [URL1]), { taskId: 'task-7', requestId: 'request-7' });
  const call = calls.find(({ method }) => method === 'preloadCachesWithOptions');
  assert.deepEqual(call.request.content, [URL1]);
  assert.equal(call.request.siteId, 7);
  assert.equal(call.runtime.autoretry, false);
  assert.equal(call.runtime.maxAttempts, 1);
  assert.equal(call.runtime.retryOptions.retryable, false);
  assert.equal(calls.filter(({ method }) => method === 'preloadCachesWithOptions').length, 1);
});

test('刷新使用 type=file 与 content.files，无全站刷新', async () => {
  const { provider, calls } = fixture();
  assert.deepEqual(await provider.submit('purge', 7, [URL1]), { taskId: 'task-8', requestId: 'request-8' });
  const call = calls.find(({ method }) => method === 'purgeCachesWithOptions');
  assert.equal(call.request.type, 'file');
  assert.deepEqual(call.request.content.files, [URL1]);
  assert.equal(call.request.content.purgeAll, undefined);
});

test('跨域、非静态目录、签名 URL、重复 URL、本地批量超限不会写云', async () => {
  const invalid = [
    ['https://elsewhere.example.com/a.jpg'], ['https://static.example.com/dir/'],
    [`${URL1}?token=fixture`], ['https://user:password@static.example.com/a.jpg'],
    [`${URL1}#fragment`], ['https://static.example.com/a%QQ.jpg'], [URL1, URL1],
    Array.from({ length: 101 }, (_, i) => `https://static.example.com/${i}.jpg`),
  ];
  for (const urls of invalid) {
    const { provider, calls } = fixture();
    await assert.rejects(provider.submit('preload', 7, urls), ESAProviderError);
    assert.equal(calls.some(({ method }) => method === 'preloadCachesWithOptions'), false);
  }
});

test('当日剩余配额不足时本地阻断整批', async () => {
  const { provider, calls } = fixture({ getPurgeQuotaWithOptions: { quota: '11', usage: '10', quota30Day: '0', usage30Day: '0' } });
  await assert.rejects(provider.submit('preload', 7, [URL1, URL2]), { code: 'QuotaExceeded', uncertain: false });
  assert.equal(calls.some(({ method }) => method === 'preloadCachesWithOptions'), false);
});

test('明确拒绝可安全重试；网络超时和 5xx 标记结果未知且不重发', async () => {
  for (const [error, uncertain, code] of [
    [Object.assign(new Error('AccessKey=secret&Signature=secret'), { code: 'TooManyRequests', statusCode: 400 }), false, 'TooManyRequests'],
    [Object.assign(new Error('secret URL'), { code: 'ETIMEDOUT' }), true, 'ESA_UPSTREAM_ERROR'],
    [Object.assign(new Error('secret URL'), { code: 'InternalError', statusCode: 500 }), true, 'ESA_UPSTREAM_ERROR'],
  ]) {
    const { provider, calls } = fixture({ preloadCachesWithOptions: () => { throw error; } });
    await assert.rejects(provider.submit('preload', 7, [URL1]), (result) => {
      assert.equal(result.uncertain, uncertain);
      assert.equal(result.code, code);
      assert.equal(result.message.includes('secret'), false);
      assert.equal(result.stack.includes('AccessKey='), false);
      assert.equal(result.cause, undefined);
      return true;
    });
    assert.equal(calls.filter(({ method }) => method === 'preloadCachesWithOptions').length, 1);
  }
});

test('已发送但缺少任务编号属于未知结果', async () => {
  const { provider } = fixture({ preloadCachesWithOptions: { requestId: 'request-only' } });
  await assert.rejects(provider.submit('preload', 7, [URL1]), { code: 'ESA_TASK_ID_MISSING', uncertain: true });
});

test('精确 taskId 和 URL 匹配，旧任务以及 100% Refreshing 不算成功', async () => {
  const { provider, calls } = fixture({ describePreloadTasksWithOptions: { totalCount: 4, tasks: [
    { taskId: 'old-task', content: URL1, status: 'Complete', process: '100%' },
    { taskId: 'task-7', content: URL1, status: 'Refreshing', process: '100%' },
    { taskId: 'task-7', content: URL2, status: 'Complete', process: '100%' },
    { taskId: 'task-7', content: 'https://static.example.com/c.jpg', status: 'Complete' },
  ] } });
  const result = await provider.describe('preload', 7, { taskId: 'task-7', urls: [URL1, URL2, 'https://static.example.com/missing.jpg'], sentAt });
  assert.deepEqual(result.map(({ status }) => status), ['submitted', 'succeeded', 'submitted']);
  const call = calls[0];
  assert.equal(call.request.taskId, undefined);
  assert.equal(call.request.pageSize, 50);
  assert.equal(call.request.startTime, '2026-12-01T07:58:00Z');
  assert.equal(call.request.endTime, '2026-12-01T08:00:00Z');
});

test('轮询完整分页，第二页匹配任务正常认定', async () => {
  const first = Array.from({ length: 50 }, (_, i) => ({ taskId: `other-${i}`, content: URL1, status: 'Complete' }));
  const { provider, calls } = fixture({ describePurgeTasksWithOptions: (request) => ({ totalCount: 51, tasks: request.pageNumber === 1 ? first : [{ taskId: 'task-8', content: URL1, status: 'Complete' }] }) });
  const result = await provider.describe('purge', 7, { taskId: 'task-8', urls: [URL1], sentAt });
  assert.equal(result[0].status, 'succeeded');
  assert.deepEqual(calls.map(({ request }) => request.pageNumber), [1, 2]);
  assert.equal(calls.every(({ request }) => request.type === 'file'), true);
});

test('分页保护或返回不完整均不把未查到的任务当成功', async () => {
  const first = Array.from({ length: 50 }, (_, i) => ({ taskId: `other-${i}`, content: URL1, status: 'Complete' }));
  const { provider } = fixture({ describePreloadTasksWithOptions: { totalCount: 51, tasks: first } }, { maxPages: 1 });
  await assert.rejects(provider.describe('preload', 7, { taskId: 'task-7', urls: [URL1], sentAt }), { code: 'ESA_PAGE_LIMIT' });
  const { provider: incomplete } = fixture({ describePreloadTasksWithOptions: { totalCount: 51, tasks: first.slice(0, 1) } });
  await assert.rejects(incomplete.describe('preload', 7, { taskId: 'task-7', urls: [URL1], sentAt }), { code: 'ESA_PAGE_INCOMPLETE' });
});

test('上游失败原因只映射白名单，不回显任意 description', async () => {
  const url3 = 'https://static.example.com/c.jpg';
  const { provider } = fixture({ describePreloadTasksWithOptions: { totalCount: 3, tasks: [
    { taskId: 'task-7', content: URL1, status: 'Failed', description: 'https://secret.example/?token=abc' },
    { taskId: 'task-7', content: URL2, status: 'Failed', description: 'Origin Timeout' },
    { taskId: 'task-7', content: url3, status: 'Failed', description: '__proto__' },
  ] } });
  const result = await provider.describe('preload', 7, { taskId: 'task-7', urls: [URL1, URL2, url3], sentAt });
  assert.equal(result[0].reasonCode, 'ESA_REMOTE_FAILED');
  assert.equal(result[1].reasonCode, 'ESA_ORIGIN_TIMEOUT');
  assert.equal(result[2].reasonCode, 'ESA_REMOTE_FAILED');
  assert.equal(JSON.stringify(result).includes('secret.example'), false);
});

test('同一任务矛盾状态、缺 taskId、超过三日均保持待核对', async () => {
  const { provider, calls } = fixture({ describePreloadTasksWithOptions: { totalCount: 2, tasks: [
    { taskId: 'task-7', content: URL1, status: 'Failed' }, { taskId: 'task-7', content: URL1, status: 'Complete' },
  ] } });
  const conflict = await provider.describe('preload', 7, { taskId: 'task-7', urls: [URL1], sentAt });
  assert.equal(conflict[0].status, 'submitted');
  assert.equal(conflict[0].reasonCode, 'ESA_TASK_STATE_CONFLICT');
  const before = calls.length;
  const missing = await provider.describe('preload', 7, { taskId: '', urls: [URL1], sentAt });
  const expired = await provider.describe('preload', 7, { taskId: 'task-7', urls: [URL1], sentAt: '2026-11-25T08:00:00Z' });
  assert.equal(missing[0].reasonCode, 'ESA_TASK_ID_MISSING');
  assert.equal(expired[0].reasonCode, 'ESA_TASK_HISTORY_EXPIRED');
  assert.equal(calls.length, before);
});

test('官方终态失败仅已知暂态状态组合可重试，鉴权及未知说明不重试',async()=>{
 for(const [description,retryable] of [['Origin Return StatusCode 525,429',true],['Origin Return StatusCode 522,525,429',true],['Origin Return StatusCode 403,429',false],['Origin Return StatusCode 404',false],['Origin Return StatusCode 429;secret',false],['Origin Timeout',true]]){
  const {provider}=fixture({describePreloadTasksWithOptions:{totalCount:1,tasks:[{taskId:'task-7',content:URL1,status:'Failed',description}]}});
  const [result]=await provider.describe('preload',7,{taskId:'task-7',urls:[URL1],sentAt});assert.equal(result.status,'failed');assert.equal(result.retryable,retryable);assert.equal(JSON.stringify(result).includes(description),false);
 }
});
