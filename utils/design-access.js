// 加权账号统一门禁：仅已登录、已校验且 can_view_designs=1 的客户可访问「首页」「灵感」。
// 未登录或非加权账号只保留「选材」「我的」，且所有直达/旧路由均重定向到选材。
const session = require('./session');
const keys = ['home', 'materials', 'plans', 'profile'];
const privateSections = ['home', 'plans'];
function normalize(value) {
  return value === 'designs' ? 'plans' : keys.includes(value) ? value : 'home';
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
module.exports = { keys, normalize, canViewDesigns, slots, allowedSection };
