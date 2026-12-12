// 用户授权真机开发版与体验版读取真实数据，统一使用现有微信合法 HTTPS 域名。
const previewApiBase = 'https://esa-api-test.media.mmjai.cn/api/v1';
const endpoints = Object.freeze({
  development: previewApiBase,
  trial: previewApiBase,
  production: previewApiBase
});
const productionHosts = new Set(['esa-api-test.media.mmjai.cn', 'api-test.mmjai.cn', 'xcx.mmjai.cn']);
const environmentNames = { development: '开发版', trial: '体验版', production: '正式版' };

function getEnvironment() {
  let version;
  try { version = wx.getAccountInfoSync().miniProgram.envVersion; } catch (_) {}
  if (version === 'develop') return 'development';
  if (version === 'trial') return 'trial';
  if (version === 'release') return 'production';
  throw Object.assign(new Error('无法识别微信小程序运行环境'), { code: 'API_NOT_CONFIGURED' });
}

function getConfig() {
  const environment = getEnvironment();
  let platform;
  try { platform = wx.getDeviceInfo().platform; } catch (_) {}
  const apiBase = endpoints[environment];
  // 仅精确允许本项目的预览地址；开发和体验会话仍按各自环境隔离。
  const productionPreview = environment !== 'production' && apiBase === previewApiBase;
  const fail = () => { throw Object.assign(new Error(environmentNames[environment] + '暂未配置可用的 API 域名'), { code: 'API_NOT_CONFIGURED' }); };
  const m = /^(https?):\/\/([a-zA-Z0-9.-]+)(?::([0-9]{1,5}))?\/api\/v1$/.exec(apiBase);
  const port = m?.[3] ? Number(m[3]) : 0;
  if (!m || (m[3] && (port < 1 || port > 65535))) return fail();
  const host = m[2].toLowerCase().replace(/\.$/, '');
  const secure = m[1] === 'https';
  const loopback = ['localhost', '127.0.0.1'].includes(host);
  if (environment !== 'production' && productionHosts.has(host) && !productionPreview) return fail();
  if (secure) {
    if (!host.includes('.') || /^[0-9.]+$/.test(host)) return fail();
  } else {
    // 本机 13102 也接生产。仅开发者工具可用其他环回端口读取公开内容。
    if (environment !== 'development' || platform !== 'devtools' || !loopback || !port || port === 13102) return fail();
  }
  return { apiBase, environment, timeout: 10000, secure, origin: apiBase.slice(0, -7), productionPreview, manualLogin: productionPreview };
}

const mediaPath = /^\/api\/v1\/media\/[1-9][0-9]{0,19}\/content\?ownerType=(material|plan|case|home)&ownerId=[1-9][0-9]{0,19}$/;
const mediaScreenPath = /^\/api\/v1\/media\/[1-9][0-9]{0,19}\/content\?ownerType=(material|plan)&ownerId=[1-9][0-9]{0,19}&size=screen$/;
const mediaOriginalPath = /^\/api\/v1\/media\/([1-9][0-9]{0,19})\/content\?ownerType=plan&ownerId=([1-9][0-9]{0,19})&size=original(?:&public=1&v=([1-9][0-9]{0,9})(?:&wmv=([1-9][0-9]{0,9}))?)?$/;
function validVersion(value) { return /^[1-9][0-9]{0,9}$/.test(value || '') && Number(value) <= 4294967295; }
function validVersionedOriginal(value) {
  const match = mediaOriginalPath.exec(value);
  return !!match && (!match[3] || validVersion(match[3])) && (!match[4] || validVersion(match[4]));
}
function mediaUrl(media, value = media?.url) {
  if (!media) return '';
  // 仅接受后端精确 owner 鉴权入口，不接受任意外链或静态文件路径。
  if (typeof value !== 'string' || (!mediaPath.test(value) && !mediaScreenPath.test(value) && !validVersionedOriginal(value))) {
    const e = new Error('媒体地址无效'); e.code = 'INVALID_MEDIA_URL'; throw e;
  }
  // 新版公开水印原图必须仍指向 DTO 声明的同一媒体和 plan owner。
  const original = mediaOriginalPath.exec(value);
  if (original?.[4]) {
    const base = mediaPath.exec(media.url || '');
    const baseId = /^\/api\/v1\/media\/([1-9][0-9]{0,19})\/content\?ownerType=plan&ownerId=([1-9][0-9]{0,19})$/.exec(media.url || '');
    if (!base || !baseId || baseId[1] !== original[1] || baseId[2] !== original[2] || String(media.id) !== original[1] || !validVersion(media.watermarkVersion) || String(media.watermarkVersion) !== original[4]) {
      const e = new Error('媒体地址与水印原图不匹配'); e.code = 'INVALID_MEDIA_URL'; throw e;
    }
  }
  return getConfig().origin + value;
}

module.exports = { getConfig, getEnvironment, mediaUrl };
