import ESA from '@alicloud/esa20240910';
import OpenApi from '@alicloud/openapi-core';
import Dara from '@darabonba/typescript';

// 仅使用官方 ESA 2024-09-10 SDK。SDK 的 Config 位于 $OpenApiUtil 中。
const Client = ESA.default;
const { Config } = OpenApi.$OpenApiUtil;
const ENDPOINT = 'esa.cn-hangzhou.aliyuncs.com';
const THREE_DAYS = 3 * 24 * 60 * 60 * 1000;
const SAFE_CODES = new Set([
  'TooManyRequests', 'Throttling', 'Throttling.User', 'Throttling.Api',
  'QuotaExceeded', 'PreloadQueueFull', 'InvalidParameters.InvalidUrls',
  'InvalidParameter.RecordNotBelongToSite', 'InvalidParameter.RecordNotProxied',
  'InvalidParameter.SiteNotActivated', 'InvalidParameter', 'InvalidTime',
  'MissingTimeParameter', 'InvalidEndTime.Mismatch', 'DomainNameOverLimit',
  'Forbidden', 'AccessDenied', 'InvalidAccessKeyId.NotFound', 'SignatureDoesNotMatch',
  'QuotaNotExist', 'InstanceNotExist', 'Site.NotExist', 'SiteNotFound', 'UnsupportQuota',
]);
const DEFINITIVE_REJECTS = new Set([...SAFE_CODES]);
const TEMPORARY_REJECTS = new Set([
  'TooManyRequests', 'Throttling', 'Throttling.User', 'Throttling.Api', 'PreloadQueueFull',
]);

export class ESAProviderError extends Error {
  constructor(code, message, { uncertain = false, retryable = false } = {}) {
    super(message);
    this.name = 'ESAProviderError';
    this.code = code;
    this.uncertain = uncertain;
    this.retryable = retryable;
  }
}

function fail(code, message, details) {
  return new ESAProviderError(code, message, details);
}

// 不保留 cause 或 SDK message/data；其中可能包含签名、AccessKey 或完整 URL。
function safeError(error, write = false) {
  if (error instanceof ESAProviderError) return error;
  const rawCode = typeof error?.code === 'string' ? error.code : '';
  const code = SAFE_CODES.has(rawCode) ? rawCode : 'ESA_UPSTREAM_ERROR';
  const status = Number(error?.statusCode ?? error?.data?.statusCode ?? error?.data?.httpCode);
  const definitive = (status >= 400 && status < 500) || DEFINITIVE_REJECTS.has(rawCode);
  const uncertain = write && !definitive;
  let message = write ? 'ESA 提交失败，请查看任务状态后再处理。' : 'ESA 查询失败，请检查站点配置及云端权限。';
  if (uncertain) message = 'ESA 提交结果未知，系统将核对任务，不能直接重复提交。';
  else if (code === 'QuotaExceeded') message = 'ESA 配额已用完，请等待配额恢复后重试。';
  else if (TEMPORARY_REJECTS.has(code)) message = 'ESA 当前限流或预热队列已满，请稍后重试。';
  return fail(code, message, { uncertain, retryable: !write || TEMPORARY_REJECTS.has(code) });
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === '' || !/^\d+$/.test(String(value))) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function quotaOf(body) {
  // 仅接收官方 GetPurgeQuota 模型的顶层字段；不从套餐名、权益值或未知嵌套结构猜测额度。
  const limit = numberOrNull(body?.quota);
  const used = numberOrNull(body?.usage);
  const limit30Day = numberOrNull(body?.quota30Day);
  const used30Day = numberOrNull(body?.usage30Day);
  return {
    limit, used, remaining: limit === null || used === null ? null : Math.max(0, limit - used),
    limit30Day, used30Day,
    remaining30Day: limit30Day === null || used30Day === null ? null : Math.max(0, limit30Day - used30Day),
  };
}

function quotaUsable(quota, count = 1) {
  return quota.limit > 0 && quota.remaining !== null && quota.remaining >= count &&
    quota.limit30Day !== null && (quota.limit30Day === 0 ||
      (quota.remaining30Day !== null && quota.remaining30Day >= count));
}
function quotaKnown(quota) {
  return quota.limit > 0 && quota.remaining !== null && quota.limit30Day !== null &&
    (quota.limit30Day === 0 || quota.remaining30Day !== null);
}

function hasEntitlement(quotas, name) {
  const item = Array.isArray(quotas) ? quotas.find((quota) => quota?.quotaName === name) : null;
  if (!item) return false;
  if (item.quotaValueType === 'bool') return ['true', '1', 'on'].includes(String(item.quotaValue).toLowerCase());
  if (item.quotaValueType === 'num') return (numberOrNull(item.quotaValue) ?? 0) > 0;
  return false;
}

function siteNumber(value) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result <= 0) throw fail('ESA_SITE_INVALID', 'ESA 站点 ID 无效。');
  return result;
}

function actionName(action) {
  if (!['preload', 'purge'].includes(action)) throw fail('ESA_ACTION_INVALID', 'ESA 操作类型无效。');
  return action;
}

function normalizedUrl(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\u0000-\u0020\u007f]/.test(value) || /%(?![0-9a-f]{2})/i.test(value)) {
    throw fail('ESA_URL_INVALID', '资源 URL 格式无效。');
  }
  let url;
  try { url = new URL(value); } catch { throw fail('ESA_URL_INVALID', '资源 URL 格式无效。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.port || url.pathname.endsWith('/')) {
    throw fail('ESA_URL_INVALID', '仅支持无鉴权信息的公开静态文件 URL。');
  }
  for (const key of url.searchParams.keys()) {
    if (/^(?:token|access_?token|authorization|auth|signature|sign|sig|accesskeyid|access_?key|security_?token|expires|x-oss-.*|x-amz-.*|x-acs-.*)$/i.test(key)) {
      throw fail('ESA_URL_PRIVATE', '包含鉴权或临时签名信息的资源不能提交 ESA。');
    }
  }
  return url.href;
}

function taskUrl(value) {
  try { return normalizedUrl(value); } catch { return null; }
}

function taskResult(url, task) {
  const raw = typeof task?.process === 'string' && /^\d+(?:\.\d+)?%?$/.test(task.process) ? Number(task.process.replace('%', '')) : 0;
  const progress = Math.max(0, Math.min(100, raw));
  if (!task) return { url, status: 'submitted', progress: 0, reasonCode: 'ESA_TASK_NOT_FOUND', reasonMessage: '尚未查询到对应的 ESA 任务，等待再次核对。' };
  if (task.status === 'Complete') return { url, status: 'succeeded', progress: 100, reasonCode: '', reasonMessage: 'ESA 已确认任务完成。' };
  if (task.status === 'Failed') {
    const reasons = new Map([
      ['Origin Timeout', ['ESA_ORIGIN_TIMEOUT', 'ESA 回源超时。']],
      ['Origin Return StatusCode 5XX', ['ESA_ORIGIN_5XX', 'ESA 回源收到服务端错误。']],
      ['Internal Error', ['ESA_INTERNAL_ERROR', 'ESA 执行任务时发生内部错误。']],
    ]);
    const [reasonCode, reasonMessage] = reasons.get(task.description) ?? ['ESA_REMOTE_FAILED', 'ESA 已确认任务失败。'];
    // 只解析官方固定说明中的状态码；不回传原始说明或SDK报错。混合权限/配置错误不可自动重试。
    const statuses = /^Origin Return StatusCode ([1-5]\d{2}(?:,[1-5]\d{2})*)$/.exec(task.description ?? '')?.[1].split(',').map(Number);
    const retryable = ['ESA_ORIGIN_TIMEOUT','ESA_ORIGIN_5XX','ESA_INTERNAL_ERROR'].includes(reasonCode) ||
      Boolean(statuses?.length && statuses.every(status => [429,500,502,503,504,522,524,525].includes(status)));
    return { url, status: 'failed', progress, reasonCode: statuses && retryable ? 'ESA_ORIGIN_TRANSIENT' : reasonCode, reasonMessage, retryable };
  }
  return { url, status: 'submitted', progress, reasonCode: 'ESA_PROCESSING', reasonMessage: 'ESA 任务处理中。' };
}

/** 第二参数仅为无网络单元测试注入依赖；业务调用只传服务端密钥。 */
export function createAliyunESA({ accessKeyId, accessKeySecret }, { client: injectedClient, now = () => Date.now(), maxPages = 100 } = {}) {
  if ((!accessKeyId || !accessKeySecret) && !injectedClient) throw fail('ESA_CREDENTIALS_MISSING', '请先配置 ESA 服务端访问密钥。');
  const pageLimit = Number.isSafeInteger(maxPages) && maxPages > 0 ? Math.min(maxPages, 1000) : 100;
  const retryOptions = new Dara.RetryOptions({ retryable: false });
  const client = injectedClient ?? new Client(new Config({
    accessKeyId, accessKeySecret, regionId: 'cn-hangzhou', endpoint: ENDPOINT,
    connectTimeout: 5000, readTimeout: 15000, retryOptions,
  }));
  const runtime = () => {
    const options = new Dara.RuntimeOptions({ connectTimeout: 5000, readTimeout: 15000, autoretry: false, maxAttempts: 1 });
    // 1.0.7 的 RuntimeOptions.names() 未包含 retryOptions；显式赋值并且在 Config 中关闭重试。
    options.retryOptions = new Dara.RetryOptions({ retryable: false });
    return options;
  };
  let cached = null;

  async function call(method, request, write = false) {
    try {
      const result = await client[method](request, runtime());
      if (!result?.body || typeof result.body !== 'object') throw fail('ESA_RESPONSE_INVALID', 'ESA 返回格式无效。', { uncertain: write });
      return result.body;
    } catch (error) { throw safeError(error, write); }
  }

  async function pages(method, Request, parameters, key, size) {
    const values = [];
    for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber += 1) {
      const body = await call(method, new Request({ ...parameters, pageNumber, pageSize: size }));
      const items = body[key];
      if (!Array.isArray(items)) throw fail('ESA_RESPONSE_INVALID', 'ESA 返回的列表格式无效。');
      values.push(...items);
      const total = numberOrNull(body.totalCount);
      if (total !== null && values.length >= total) return values;
      if (items.length < size) {
        if (total !== null && values.length < total) throw fail('ESA_PAGE_INCOMPLETE', 'ESA 分页结果不完整，已停止处理。');
        return values;
      }
    }
    throw fail('ESA_PAGE_LIMIT', 'ESA 返回记录过多，已停止处理，避免遗漏任务。');
  }

  async function discover(requestedSiteId) {
    const allSites = await pages('listSitesWithOptions', ESA.ListSitesRequest, {}, 'sites', 500);
    const sites = allSites.map((site) => ({ id: String(site.siteId), name: site.siteName, status: site.status, plan: site.planSpecName || site.planName || '' }));
    const selectedId = requestedSiteId ? siteNumber(requestedSiteId) : (sites.length === 1 ? siteNumber(sites[0].id) : null);
    const warnings = [];
    const emptyQuota = () => quotaOf(null);
    const result = { sites, domains: [], siteName: '', plan: '', preloadSupported: false, purgeSupported: false, preloadAvailable: false, purgeAvailable: false, quotas: { preload: emptyQuota(), purge: emptyQuota() }, warnings, checkedAt: new Date(now()).toISOString() };
    if (!selectedId) { warnings.push('请先选择需要管理的 ESA 站点。'); return result; }
    const siteBody = await call('getSiteWithOptions', new ESA.GetSiteRequest({ siteId: selectedId }));
    const site = siteBody.siteModel;
    if (!site || Number(site.siteId) !== selectedId) throw fail('ESA_SITE_MISMATCH', 'ESA 返回的站点与配置不一致。');
    result.siteName = typeof site.siteName === 'string' ? site.siteName : '';
    const plan = site.planSpecName || site.planName;
    result.plan = typeof plan === 'string' ? plan : '';
    const records = await pages('listRecordsWithOptions', ESA.ListRecordsRequest, { siteId: selectedId, proxied: true }, 'records', 500);
    result.domains = [...new Set(records.filter((record) => record?.proxied === true && Number(record.siteId) === selectedId)
      .map((record) => typeof record.recordName === 'string' ? record.recordName.toLowerCase().replace(/\.$/, '') : '')
      .filter((domain) => domain && /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(domain) && !domain.includes('..')))].sort();
    if (site.status !== 'active') warnings.push('当前 ESA 站点未激活，缓存操作不可用。');
    if (!result.domains.length) warnings.push('当前站点没有可使用的精确加速域名，泛域名记录不能直接作为资源 URL。');
    let entitlement;
    let architecture;
    try { entitlement = await call('listInstanceQuotasWithOptions', new ESA.ListInstanceQuotasRequest({ siteId: selectedId, quotaNames: 'preload,refresh_file' })); }
    catch { warnings.push('无法确认套餐权益，已停用缓存提交，请检查 ESA 查询权限。'); }
    try { architecture = await call('getTieredCacheWithOptions', new ESA.GetTieredCacheRequest({ siteId: selectedId })); }
    catch { warnings.push('无法确认多级缓存模式，已停用预热。'); }
    for (const [action, type] of [['preload', 'preload'], ['purge', 'file']]) {
      try { result.quotas[action] = quotaOf(await call('getPurgeQuotaWithOptions', new ESA.GetPurgeQuotaRequest({ siteId: selectedId, type }))); }
      catch { warnings.push(action === 'preload' ? '无法确认预热剩余配额，已停用预热。' : '无法确认刷新剩余配额，已停用刷新。'); }
    }
    const online = entitlement?.status === 'online';
    const knownPlan = Boolean(result.plan) && !/^(?:unknown|none|null|undefined)$/i.test(result.plan);
    const freePlan = /free|免费/i.test(result.plan);
    const ready = site.status === 'active' && result.domains.length > 0 && online && knownPlan;
    if (!online) warnings.push('套餐实例未确认处于正常服务状态。');
    if (!knownPlan) warnings.push('当前套餐规格未知，已停用缓存提交。');
    if (freePlan) warnings.push('当前为免费套餐，不支持预热。');
    const preloadEntitled = hasEntitlement(entitlement?.quotas, 'preload');
    const purgeEntitled = hasEntitlement(entitlement?.quotas, 'refresh_file');
    const tiered = ['edge_smart', 'edge_regional', 'edge_regional_smart'].includes(architecture?.cacheArchitectureMode);
    if (!tiered) warnings.push('当前多级缓存模式未满足预热条件，仅边缘缓存层模式不能生效。');
    if (!preloadEntitled) warnings.push('当前套餐未确认支持预热。');
    if (!purgeEntitled) warnings.push('当前套餐未确认支持 URL 刷新。');
    if (!quotaUsable(result.quotas.preload)) warnings.push('预热配额不足或配额信息不完整。');
    if (!quotaUsable(result.quotas.purge)) warnings.push('刷新配额不足或配额信息不完整。');
    result.preloadSupported = ready && !freePlan && tiered && preloadEntitled && quotaKnown(result.quotas.preload);
    result.purgeSupported = ready && purgeEntitled && quotaKnown(result.quotas.purge);
    result.preloadAvailable = result.preloadSupported && quotaUsable(result.quotas.preload);
    result.purgeAvailable = result.purgeSupported && quotaUsable(result.quotas.purge);
    cached = { siteId: selectedId, at: now(), result };
    return result;
  }

  async function submit(action, siteId, urls) {
    actionName(action);
    const id = siteNumber(siteId);
    if (!Array.isArray(urls) || urls.length < 1 || urls.length > (action === 'preload' ? 100 : 1000)) throw fail('ESA_BATCH_INVALID', 'ESA 提交批量大小不符合接口限制。');
    const normalized = urls.map(normalizedUrl);
    if (new Set(normalized).size !== normalized.length) throw fail('ESA_URL_DUPLICATE', 'ESA 提交批次中存在重复资源。');
    const hosts = new Set(normalized.map((url) => new URL(url).hostname));
    if (action === 'purge' && hosts.size > 10) throw fail('ESA_BATCH_DOMAINS', 'ESA 刷新每批最多包含 10 个域名。');
    const capability = cached?.siteId === id && now() - cached.at < 60_000 ? cached.result : await discover(id);
    if (normalized.some((url) => !capability.domains.includes(new URL(url).hostname))) throw fail('ESA_DOMAIN_NOT_ALLOWED', '资源不属于当前 ESA 站点已开启代理的精确域名。');
    if (!capability[action === 'preload' ? 'preloadAvailable' : 'purgeAvailable']) throw fail('ESA_FEATURE_UNAVAILABLE', '当前 ESA 套餐、站点状态或配额不允许此操作。');
    if (!quotaUsable(capability.quotas[action], normalized.length)) throw fail('QuotaExceeded', 'ESA 剩余配额不足，当前批次未提交。');
    const request = action === 'preload' ? new ESA.PreloadCachesRequest({ siteId: id, content: normalized }) :
      new ESA.PurgeCachesRequest({ siteId: id, type: 'file', content: new ESA.PurgeCachesRequestContent({ files: normalized }) });
    const method = action === 'preload' ? 'preloadCachesWithOptions' : 'purgeCachesWithOptions';
    try {
      const body = await call(method, request, true);
      if (typeof body.taskId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(body.taskId)) throw fail('ESA_TASK_ID_MISSING', 'ESA 提交结果缺少任务编号，需要核对云端结果。', { uncertain: true });
      return { taskId: body.taskId, requestId: typeof body.requestId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(body.requestId) ? body.requestId : '' };
    } finally { cached = null; }
  }

  async function describe(action, siteId, { taskId, urls, sentAt }) {
    actionName(action);
    const id = siteNumber(siteId);
    if (!Array.isArray(urls) || !urls.length) return [];
    const normalized = [...new Set(urls.map(normalizedUrl))];
    if (typeof taskId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(taskId)) {
      return normalized.map((url) => ({ ...taskResult(url), reasonCode: 'ESA_TASK_ID_MISSING', reasonMessage: '缺少可核对的 ESA 任务编号，需要人工核对云端结果。' }));
    }
    const submittedAt = new Date(sentAt).getTime();
    const current = now();
    if (!Number.isFinite(submittedAt) || submittedAt > current + 60_000) throw fail('ESA_TASK_TIME_INVALID', 'ESA 任务提交时间无效。');
    if (submittedAt < current - THREE_DAYS + 1000) {
      return normalized.map((url) => ({ ...taskResult(url), reasonCode: 'ESA_TASK_HISTORY_EXPIRED', reasonMessage: '任务已超过 ESA 可查询时间范围，需要人工核对。' }));
    }
    const parameters = {
      siteId: id,
      startTime: new Date(Math.max(submittedAt - 60_000, current - THREE_DAYS + 1000)).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      endTime: new Date(Math.max(current, submittedAt + 1000)).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      ...(action === 'purge' ? { type: 'file' } : {}),
    };
    const tasks = await pages(action === 'preload' ? 'describePreloadTasksWithOptions' : 'describePurgeTasksWithOptions',
      action === 'preload' ? ESA.DescribePreloadTasksRequest : ESA.DescribePurgeTasksRequest, parameters, 'tasks', 50);
    return normalized.map((url) => {
      const matching = tasks.filter((task) => task && String(task.taskId) === taskId && taskUrl(task.content) === url);
      const states = new Set(matching.map((task) => task.status));
      if (states.size > 1) return { ...taskResult(url), reasonCode: 'ESA_TASK_STATE_CONFLICT', reasonMessage: 'ESA 返回的对应任务状态不一致，等待再次核对。' };
      return taskResult(url, matching[0]);
    });
  }

  return { discover, submit, describe };
}
