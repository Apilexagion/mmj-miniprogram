const { validId } = require('./session');
const safeCode = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : 'UNKNOWN';
const safeRequestId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(value) ? value : '无';
function detailError(error, type, id) {
  const status = Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599 ? error.status : null;
  const unavailable = status === 404 && error?.contentUnavailable === true;
  const message = unavailable ? '内容不存在或已下架' : status === 404 ? '服务接口异常，请稍后重试' : error?.message || '详情暂未加载，请重试';
  const contentType = ['materials', 'plans', 'cases'].includes(type) ? type : '未知';
  const contentId = validId(id) ? id : '无效';
  return {
    error: message,
    unavailable,
    errorDiagnostic: '类型：' + contentType + ' · 编号：' + contentId + '\n状态：' + (status || '未收到响应') + ' · 代码：' + safeCode(error?.code) + '\n请求编号：' + safeRequestId(error?.requestId) + '\n诊断版本：D404-20261122'
  };
}
module.exports = { detailError };
