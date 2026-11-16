const { getConfig } = require('../config/public');
const session = require('./session');
const messages = { 400: '请求参数有误', 401: '登录已失效，请重新登录', 403: '没有访问权限', 404: '内容不存在或已下架', 409: '操作冲突，请刷新后重试', 412: '内容已更新，请刷新后重试', 413: '上传内容超出大小限制', 415: '文件格式不支持', 429: '操作过于频繁，请稍后重试', 503: '服务暂不可用，请稍后重试' };
function failure(code, message, extra) { return Object.assign(new Error(message), { code, ...extra }); }
function queryString(query) {
  return Object.keys(query || {}).map(key => {
    const value = query[key];
    if (value === undefined || value === null) return '';
    const scalar = x => typeof x === 'string' || typeof x === 'boolean' || (typeof x === 'number' && Number.isSafeInteger(x));
    if (!(Array.isArray(value) ? value.every(scalar) : scalar(value))) throw failure('INVALID_QUERY', '查询参数无效');
    return encodeURIComponent(key) + '=' + encodeURIComponent(Array.isArray(value) ? value.join(',') : String(value));
  }).filter(Boolean).join('&');
}
function execute(path, options = {}) {
  return new Promise((resolve, reject) => {
    try {
      const config = getConfig(), method = options.method || 'GET';
      if(options.scope?.cancelled)throw failure('CANCELLED','读取已取消');
      if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(method) || !/^\/[a-zA-Z0-9_/-]*$/.test(path) || path.includes('..') || path.startsWith('//')) throw failure('INVALID_REQUEST', '请求地址或方法无效');
      if (/^\/admin(?:\/|$)/.test(path)) throw failure('INVALID_REQUEST', '客户请求层不能访问后台');
      const auth = options.auth === true, saved = auth ? session.getSession() : null;
      if (auth && !saved) throw failure('UNAUTHORIZED', messages[401], { status: 401 });
      if (auth && !config.secure) throw failure('HTTPS_REQUIRED', '客户登录和会话请求必须使用 HTTPS');
      const query = queryString(options.query), header = { 'Accept': 'application/json', 'Content-Type': 'application/json' };
      if (saved) header.Authorization = 'Bearer ' + saved.token;
      if (options.ifMatch !== undefined) { if (typeof options.ifMatch !== 'string' || /[\r\n]/.test(options.ifMatch)) throw failure('INVALID_REQUEST', '版本参数无效'); header['If-Match'] = options.ifMatch; }
      const task=wx.request({ url: config.apiBase + path + (query ? '?' + query : ''), method, header, data: options.data, timeout: config.timeout, dataType: 'json', responseType: 'text',
        success(response) {
          try {
            const status = response.statusCode, headers = response.header || {};
            const headerValue = name => { const k = Object.keys(headers).find(x => x.toLowerCase() === name); return k ? headers[k] : ''; };
            const headerId = headerValue('x-request-id');
            if (status === 204) return resolve({ data: null, requestId: headerId, status, etag: headerValue('etag') });
            let body = response.data;
            if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
            const requestId = body && typeof body.requestId === 'string' ? body.requestId : headerId;
            if (status >= 200 && status < 300) {
              if (!body || !Object.prototype.hasOwnProperty.call(body, 'data') || typeof body.requestId !== 'string') throw failure('INVALID_RESPONSE', '服务响应格式无效', { status, requestId });
              return resolve({ data: body.data, requestId, status, etag: headerValue('etag') });
            }
            if (status === 401 && saved) session.clear(saved.token);
            const error = body && body.error;
            reject(failure(error && typeof error.code === 'string' ? error.code : 'HTTP_' + status, error && typeof error.message === 'string' ? error.message : messages[status] || '请求未成功，请稍后重试', { status, requestId, kind: 'http' }));
          } catch (e) { reject(e); }
        },
        fail(error) {
          if(options.scope?.cancelled)return reject(failure('CANCELLED','读取已取消'));
          const reason = error.errMsg || '';
          const code = /timeout/i.test(reason) ? 'TIMEOUT' : /url not in domain list|不在.*合法域名/i.test(reason) ? 'DOMAIN_NOT_ALLOWED' : /ssl|certificate|cert authority/i.test(reason) ? 'TLS_ERROR' : 'NETWORK_ERROR';
          const message = { TIMEOUT: '请求超时，请检查网络后重试', DOMAIN_NOT_ALLOWED: '当前 API 未通过微信合法域名校验，请配置可用的 HTTPS 合法域名', TLS_ERROR: 'API 安全连接失败，请检查 HTTPS 证书', NETWORK_ERROR: '网络连接失败，请检查网络' }[code];
          reject(failure(code, message, { kind: 'network', requestId: '' }));
        },complete(){options.scope?.tasks.delete(task);}
      });
      options.scope?.tasks.add(task);
    } catch (e) { reject(e); }
  });
}
function request(path, options = {}) {
  if(options.auth && !options.skipSessionInit) return require('./auth').ensure().then(()=>execute(path,options));
  return execute(path,options);
}
module.exports = { request };

