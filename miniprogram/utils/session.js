const { getConfig, getEnvironment } = require('../config/public');
function storageKey() {
  const environment = getEnvironment();
  return 'mmj_customer_session_v1' + (environment === 'production' ? '' : '_' + environment);
}
let current, loaded = false, revision = 0, expired = false;
const listeners = new Set();
const validId = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value) && (value.length < 20 || value <= '18446744073709551615');
function publicUser(user) {
  if (!user || !validId(user.id) || user.role !== 'customer' || user.status !== 'active' || (user.displayName !== null && typeof user.displayName !== 'string')) throw new Error('客户会话响应无效');
  if(user.accountCode!=null&&(typeof user.accountCode!=='string'||!/^\d{6}$/.test(user.accountCode)))throw new Error('客户编号响应无效');
  if(user.canViewDesigns!==undefined&&typeof user.canViewDesigns!=='boolean')throw new Error('方案查看权限响应无效');
  return { id: user.id, accountCode:user.accountCode||null, role: 'customer', status: 'active', displayName: user.displayName, canViewDesigns: user.canViewDesigns === true };
}
function valid(value) {
  try {
    return value && /^[a-f0-9]{64}$/.test(value.token) && typeof value.expiresAt === 'string' && Number.isFinite(Date.parse(value.expiresAt)) && Date.parse(value.expiresAt) > Date.now() && value.apiBase === getConfig().apiBase && publicUser(value.user);
  } catch (_) { return false; }
}
function notify() { listeners.forEach(fn => { try { fn(); } catch (_) {} }); }
function clear(expectedToken) {
  if (expectedToken !== undefined && (!current || current.token !== expectedToken)) return false;
  current = null; loaded = true; revision++;
  try { wx.removeStorageSync(storageKey()); } catch (_) {} // 内存立即失效；下次启动仍会按期限和/me校验。
  notify(); return true;
}
function getSession() {
  if (!loaded) {
    loaded = true;
    try { const saved = wx.getStorageSync(storageKey()); current = valid(saved) ? { ...saved, user: publicUser(saved.user), verified: false } : null; } catch (_) { current = null; }
    if (!current) clear();
  }
  if (current && !valid(current)) clear();
  return current ? { ...current, user: { ...current.user } } : null;
}
function save(data) {
  const value = { token: data.token, expiresAt: data.expiresAt, user: publicUser(data.user), apiBase: getConfig().apiBase };
  if (!valid(value)) throw new Error('客户会话响应无效');
  try { wx.setStorageSync(storageKey(), value); } catch (_) { const e = new Error('无法安全保存登录状态，请重试'); e.code = 'SESSION_STORAGE_FAILED'; throw e; }
  expired = false;
  current = { ...value, verified: true }; loaded = true; revision++; notify();
  return getSession();
}
function markExpired() { expired = true; }
function consumeExpired() { const value = expired; expired = false; return value; }
function updateUser(user, expectedToken) {
  if (!current || current.token !== expectedToken) return;
  save({ ...current, user });
}
module.exports = { getSession, save, clear, updateUser, validId, markExpired, consumeExpired, revision: () => revision,
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); } };
