const { request } = require('../utils/request');
const auth = require('../utils/auth');
const { validId, getSession } = require('../utils/session');
const { gallery } = require('../utils/content-media');
const { designerName } = require('../utils/designer-name');
const names = { materials: '装修材料', plans: '设计方案', cases: '装修案例' };
const PAGE_SIZE = 20;
const listeners = new Set();
const bad = () => new Error('收藏数据或参数无效');
function target(type, id) { if (!Object.prototype.hasOwnProperty.call(names, type) || !validId(id)) throw bad(); return '/me/favorites/' + type + '/' + id; }
function item(row) {
  target(row?.type, row?.id);
  const base = { key: row.type + ':' + row.id, type: row.type, typeName: names[row.type], id: row.id, available: row.available === true, coverFailed: false };
  // 不可用记录始终重建占位，不合并旧卡片或原始content字段。
  if (row.available === false) return { ...base, title: '已下架或不可用', description: '', designerName: '', coverUrl: '' };
  const c = row.content;
  if (row.available !== true || !c || c.id !== row.id || c.type !== row.type || c.state !== 'normal' || typeof c.title !== 'string') throw bad();
  const images = gallery(c, row.type).images;
  return { ...base, title: c.title, description: typeof c.description === 'string' ? c.description.slice(0, 120) : '', designerName: row.type === 'plans' ? designerName(c.designerName) : '', coverUrl: images[0] ? (images[0].previewUrl || images[0].url.replace(/&size=original$/, '') + '&size=screen') : '' };
}
async function list(input = {}, scope) {
  if (Object.keys(input).some(key => !['type', 'page'].includes(key))) throw bad();
  const query = { page: input.page ?? 1, pageSize: PAGE_SIZE };
  if (!Number.isSafeInteger(query.page) || query.page < 1 || query.page > 1000000) throw bad();
  if (input.type) { target(input.type, '1'); query.type = input.type; }
  const response = await request('/me/favorites', { query, auth: true, scope }), data = response.data;
  if (!data || !Array.isArray(data.items) || data.items.length > PAGE_SIZE || data.page !== query.page || data.pageSize !== PAGE_SIZE || !Number.isSafeInteger(data.total) || data.total < 0) throw bad();
  return { items: data.items.map(item), page: data.page, pageSize: PAGE_SIZE, total: data.total, requestId: response.requestId };
}
async function status(type, id, scope) {
  target(type, id);
  const response = await request('/me/favorites/status', { query: { type, id }, auth: true, scope });
  if (typeof response.data?.favorited !== 'boolean') throw bad();
  return response.data.favorited;
}
async function statuses(type, ids, scope) {
  if(!Array.isArray(ids)||!ids.length||ids.length>100||new Set(ids).size!==ids.length)throw bad();ids.forEach(id=>target(type,id));
  const response=await request('/me/favorites/status',{query:{type,ids:ids.join(',')},auth:true,scope});const values=response.data?.statuses;
  if(!values||Object.keys(values).length!==ids.length||ids.some(id=>typeof values[id]!=='boolean'))throw bad();return values;
}
async function set(type, id, desired) {
  if (typeof desired !== 'boolean') throw bad();
  const saved = getSession()?.token;
  const response = await request(target(type, id), { method: desired ? 'PUT' : 'DELETE', auth: true });
  if (desired && (response.data?.type !== type || response.data.id !== id || response.data.favorited !== true)) throw bad();
  if (!desired && response.status !== 204) throw bad();
  if (saved && saved === getSession()?.token) {
    listeners.forEach(fn => { try { fn({ type, id, favorited: desired }); } catch (_) {} });
  }
  return response;
}
async function me() {
  const response = await auth.validate(), user = response.data, counts = user?.favorites;
  if (!user || !validId(user.id) || user.role !== 'customer' || user.status !== 'active' || !counts || !Object.keys(names).every(key => Number.isSafeInteger(counts[key]) && counts[key] >= 0)) throw bad();
  const total = counts.materials + counts.plans + counts.cases; if (!Number.isSafeInteger(total)) throw bad();
  return { userId: user.id, accountCode:typeof user.accountCode==='string'&&/^\d{6}$/.test(user.accountCode)?user.accountCode:'', userLabel: typeof user.displayName === 'string' && user.displayName ? user.displayName : '微信用户', counts: { materials: counts.materials, plans: counts.plans, cases: counts.cases }, total, requestId: response.requestId };
}
module.exports = { list, status, statuses, set, me, PAGE_SIZE, target, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); } };
