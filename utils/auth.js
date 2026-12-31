const { getConfig } = require('../config/public');
const { request } = require('./request');
const session = require('./session');
let pending, initializing, signedOut = false;
function login() {
  if (pending) return pending;
  // code和Token均不得经明文链路发送；开发HTTP仅允许公开读取。
  try { if (!getConfig().secure) throw Object.assign(new Error('微信登录需要 HTTPS API 和真实 AppID，当前仅可调试公开首页'), { code: 'HTTPS_REQUIRED' }); } catch (e) { return Promise.reject(e); }
  session.getSession(); const revision = session.revision();
  const action = new Promise((resolve, reject) => {
    wx.login({ timeout: 10000, success(result) { if (typeof result.code === 'string' && result.code) resolve(result.code); else reject(Object.assign(new Error('微信未返回登录凭证，请重试'), { code: 'WX_LOGIN_FAILED' })); }, fail() { reject(Object.assign(new Error('微信登录失败，请重试'), { code: 'WX_LOGIN_FAILED' })); } });
  }).then(code => request('/auth/wechat', { method: 'POST', data: { code } })).then(result => {
    if (revision !== session.revision()) throw Object.assign(new Error('登录已取消，请重新操作'), { code: 'LOGIN_CANCELLED' });
    const saved=session.save(result.data);
    signedOut = false;
    return saved;
  });
  pending = action.finally(() => { pending = null; }); return pending;
}
function passwordLogin(loginName, password) {
  if (pending) return pending;
  try { if (!getConfig().secure) throw Object.assign(new Error('账号密码登录需要 HTTPS API'), { code: 'HTTPS_REQUIRED' }); } catch (e) { return Promise.reject(e); }
  const name = typeof loginName === 'string' ? loginName.trim() : '';
  if (!/^[A-Za-z0-9_.-]{3,64}$/.test(name)) return Promise.reject(Object.assign(new Error('请输入正确的账号（3-64位字母、数字或 _.-）'), { code: 'INVALID_LOGIN_NAME' }));
  if (typeof password !== 'string' || [...password].length < 6 || [...password].length > 128) return Promise.reject(Object.assign(new Error('请输入密码（6-128位）'), { code: 'INVALID_PASSWORD' }));
  session.getSession(); const revision = session.revision();
  const action = request('/auth/password', { method: 'POST', data: { loginName: name, password } }).catch(e => {
    if (e.code === 'LOGIN_LIMITED') throw Object.assign(new Error('账号或密码错误次数过多，请稍后重试'), { code: e.code, status: e.status });
    throw e;
  }).then(result => {
    if (revision !== session.revision()) throw Object.assign(new Error('登录已取消，请重新操作'), { code: 'LOGIN_CANCELLED' });
    const saved = session.save(result.data);
    signedOut = false;
    return saved;
  });
  pending = action.finally(() => { pending = null; }); return pending;
}
async function validate() {
  const saved = session.getSession();
  const result = await request('/me', { auth: true, skipSessionInit: true });
  if (saved) session.updateUser(result.data, saved.token);
  return result;
}
async function logout() {
  signedOut = true;
  const saved = session.getSession();
  // request同步捕获当前令牌；立即清本地会话，避免退出期间继续发起本人请求。
  const action = saved ? request('/auth/logout', { method: 'POST', auth: true, skipSessionInit: true }) : Promise.resolve();
  session.clear();
  try { await action; } catch (e) { if (e.status !== 401) { e.message = '本机已退出，服务端撤销未确认；请检查网络后处理'; throw e; } }
}

function ensure() {
  if (signedOut) return Promise.reject(Object.assign(new Error('你已退出，可主动登录后继续'), {code:'SIGNED_OUT',status:401}));
  if (initializing) return initializing;
  const saved=session.getSession();
  if (saved && saved.verified) return Promise.resolve(saved);
  initializing=(async()=>{
    if(saved) {
      try {await validate();return session.getSession();}
      catch(e) {if(e.status!==401)throw e;}
    }
    // 真实数据预览默认游客浏览；启动、收藏读取和失效会话均不得自动新建客户或会话。
    if(getConfig().manualLogin)throw Object.assign(new Error('请先点击“微信登录”主动登录后继续'),{code:'LOGIN_REQUIRED',status:401});
    return login();
  })().finally(()=>{initializing=null;});
  return initializing;
}
function initialize() {
  signedOut=false;
  try { if(getConfig().manualLogin&&!session.getSession())return Promise.resolve(null); }
  catch(e) { return Promise.reject(e); }
  return ensure();
}
module.exports = { login, passwordLogin, validate, logout, ensure, initialize, isSignedOut: () => signedOut };

