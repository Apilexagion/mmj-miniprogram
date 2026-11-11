// 唯一公开地址配置；不得填入服务端秘密。
const endpoints = Object.freeze({
  development: 'http://127.0.0.1:13102/api/v1',
  production: 'https://esa-api-test.media.mmjai.cn/api/v1'
});
// 6.5开发者工具和真机统一联调公网；仅显式改为true时使用保留的本地地址。
const useLocalDevelopmentApi = false;

function getConfig() {
  let platform = '', version = '';
  try { platform = wx.getDeviceInfo().platform; } catch (_) {}
  try { version = wx.getAccountInfoSync().miniProgram.envVersion; } catch (_) {}
  // 未知运行环境安全失败；体验版和正式版绝不回退本地调试地址。
  const development = platform === 'devtools' && version === 'develop';
  const environment = development ? 'development' : 'production';
  const apiBase = endpoints[development && useLocalDevelopmentApi ? 'development' : 'production'];
  const fail = () => { const e = new Error('请先配置本环境可用的 HTTPS API 合法域名'); e.code = 'API_NOT_CONFIGURED'; throw e; };
  if (typeof apiBase !== 'string') return fail();
  const m = /^(https?):\/\/([a-zA-Z0-9.-]+)(?::([0-9]{1,5}))?\/api\/v1$/.exec(apiBase);
  if (!m || (m[3] && (Number(m[3]) < 1 || Number(m[3]) > 65535))) return fail();
  if (m[1] !== 'https' && !(development && ['127.0.0.1', 'localhost'].includes(m[2]))) return fail();
  if (!development && (m[1] !== 'https' || m[2] === 'localhost' || /^[0-9.]+$/.test(m[2]))) return fail();
  return { apiBase, environment, timeout: 10000, secure: m[1] === 'https', origin: apiBase.slice(0, -7) };
}

function mediaUrl(media) {
  if (!media) return '';
  // 仅接受后端精确 owner 鉴权入口，不接受任意外链或静态文件路径。
  if (typeof media.url !== 'string' || !/^\/api\/v1\/media\/[1-9][0-9]{0,19}\/content\?ownerType=(material|plan|case|home)&ownerId=[1-9][0-9]{0,19}$/.test(media.url)) {
    const e = new Error('媒体地址无效'); e.code = 'INVALID_MEDIA_URL'; throw e;
  }
  return getConfig().origin + media.url;
}

module.exports = { getConfig, mediaUrl };
