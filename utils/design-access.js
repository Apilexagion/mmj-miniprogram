// 加权账号统一门禁：仅已登录、已校验且 canViewDesigns=1 的客户可访问「首页」「灵感」。
// 未登录直达「首页」「灵感」跳转登录页；已登录非加权账号只保留「选材」「我的」，旧路由重定向选材。
const session = require('./session');
const keys = ['home', 'materials', 'plans', 'profile'];
const privateSections = ['home', 'plans'];
function normalize(value) {
  return value === 'designs' ? 'plans' : keys.includes(value) ? value : 'home';
}
function hasSession() {
  const s = session.getSession();
  return !!(s && s.token && s.user);
}
function canViewDesigns() {
  const s = session.getSession();
  return !!(s && s.verified && s.user && s.user.role === 'customer' && s.user.status === 'active' && s.user.canViewDesigns === true);
}
function slots() {
  return canViewDesigns() ? ['home', 'plans', 'materials', 'profile'] : ['materials', 'profile'];
}
function allowedSection(value) {
  const key = normalize(value);
  return privateSections.includes(key) && !canViewDesigns() ? 'materials' : key;
}
function loginRequired(value) {
  return privateSections.includes(normalize(value)) && !canViewDesigns() && !hasSession();
}
function redirectToken(value, options = {}) {
  const key = normalize(value);
  if (options.detailType === 'plans' && session.validId(options.detailId) && privateSections.includes(key)) return 'planDetail:' + options.detailId;
  return key;
}
function loginUrl(redirect, reason) {
  const token = typeof redirect === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(redirect) ? redirect : 'plans';
  return '/pages/login/index?redirect=' + encodeURIComponent(token) + (reason ? '&reason=' + encodeURIComponent(reason) : '');
}
function targetUrl(redirect) {
  const value = typeof redirect === 'string' ? redirect : 'plans';
  if (value.startsWith('planDetail:')) { const id = value.slice(11); return session.validId(id) ? '/pages/plans/detail?id=' + id : '/pages/main/index?section=plans'; }
  if (value.startsWith('materialDetail:')) { const id = value.slice(15); return session.validId(id) ? '/pages/materials/detail?id=' + id : '/pages/main/index?section=materials'; }
  if (value.startsWith('caseDetail:')) { const id = value.slice(11); return session.validId(id) ? '/pages/cases/detail?id=' + id : '/pages/main/index?section=materials'; }
  const [key] = value.split(':');
  if (key === 'favorites') return '/pages/favorites/index';
  if (key === 'plansList') return '/pages/plans/list';
  if (key === 'materialsList') return '/pages/materials/list';
  if (key === 'casesList') return '/pages/cases/list';
  return '/pages/main/index?section=' + (keys.includes(key) ? key : 'plans');
}
module.exports = { keys, normalize, hasSession, canViewDesigns, slots, allowedSection, loginRequired, redirectToken, loginUrl, targetUrl };
