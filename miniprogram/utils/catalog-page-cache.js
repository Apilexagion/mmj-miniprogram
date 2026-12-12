const { getEnvironment } = require('../config/public');

const VERSION = 1;
const MAX_AGE = 30 * 24 * 60 * 60 * 1000;
const INDEX_KEY = 'mmj_catalog_page_cache_v' + VERSION;
const MAX_KEYS = 24;
const MAX_PAGES_PER_KEY = 40;
const MAX_ROWS_PER_PAGE = 100;

function enabled() {
  return typeof wx === 'object' && typeof wx.getStorageSync === 'function' && typeof wx.setStorageSync === 'function' && typeof wx.removeStorageSync === 'function';
}
function env() {
  try { return getEnvironment(); } catch (_) { return 'unknown'; }
}
function normalizedQuery(query) {
  const source = query && typeof query === 'object' && !Array.isArray(query) ? query : {};
  const result = {};
  for (const key of Object.keys(source).sort()) if (key !== 'page' && source[key] !== undefined) result[key] = source[key];
  return result;
}
function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
  return JSON.stringify(value) === undefined ? 'null' : JSON.stringify(value);
}
function keyFor(scope, query) {
  const source = stable({ environment: env(), scope: scope || 'default', query: normalizedQuery(query) });
  let hash = 2166136261;
  for (let i = 0; i < source.length; i++) { hash ^= source.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return 'mmj_catalog_pages_' + VERSION + '_' + env() + '_' + (hash >>> 0).toString(16);
}
function readIndex() {
  if (!enabled()) return { keys: [] };
  try {
    const value = wx.getStorageSync(INDEX_KEY);
    return value && value.version === VERSION && Array.isArray(value.keys) ? value : { keys: [] };
  } catch (_) { return { keys: [] }; }
}
function writeIndex(index) {
  if (!enabled()) return;
  try { wx.setStorageSync(INDEX_KEY, { version: VERSION, keys: index.keys.slice(0, MAX_KEYS) }); } catch (_) {}
}
function normalizeRows(rows) {
  if (!Array.isArray(rows) || rows.length > MAX_ROWS_PER_PAGE) return null;
  const clean = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
    const id = row.key || row.id;
    if (typeof id !== 'string' && typeof id !== 'number') return null;
    if (typeof row.title !== 'string') return null;
    clean.push({
      ...row,
      id: String(id),
      key: String(id),
      coverFailed: false,
      coverAttempt: 0,
      coverRetrying: false,
      flowPending: false,
      flowUnavailable: false
    });
  }
  return clean;
}
function load(scope, query) {
  if (!enabled()) return null;
  try {
    const saved = wx.getStorageSync(keyFor(scope, query));
    if (!saved || saved.version !== VERSION || !saved.pages || typeof saved.pages !== 'object' || !Number.isFinite(saved.savedAt)) return null;
    if (Date.now() - saved.savedAt > MAX_AGE) { remove(scope, query); return null; }
    return saved;
  } catch (_) { return null; }
}
function save(scope, query, saved) {
  if (!enabled()) return false;
  const key = keyFor(scope, query), now = Date.now();
  saved.version = VERSION;
  saved.savedAt = now;
  try {
    wx.setStorageSync(key, saved);
    const index = readIndex();
    const keys = (index.keys || []).filter(row => row?.key !== key);
    keys.unshift({ key, savedAt: now, pages: Object.keys(saved.pages).length });
    writeIndex({ keys: keys.slice(0, MAX_KEYS) });
    return true;
  } catch (_) { return false; }
}
function get(scope, query, page) {
  const saved = load(scope, query);
  return saved ? normalizeRows(saved.pages[String(page)]) : null;
}
function getMeta(scope, query) {
  const saved = load(scope, query);
  return saved?.meta && Number.isSafeInteger(saved.meta.total) ? saved.meta : null;
}
function put(scope, query, page, rows, meta) {
  const clean = normalizeRows(rows);
  if (!clean || !enabled()) return false;
  const saved = load(scope, query) || { pages: {} };
  saved.pages[String(page)] = clean;
  const pageKeys = Object.keys(saved.pages);
  for (const stale of pageKeys.slice(0, Math.max(0, pageKeys.length - MAX_PAGES_PER_KEY))) delete saved.pages[stale];
  if (meta && Number.isSafeInteger(meta.total)) saved.meta = { total: meta.total, pageSize: meta.pageSize || clean.length };
  return save(scope, query, saved);
}
function remove(scope, query, page) {
  if (!enabled()) return;
  const key = keyFor(scope, query);
  try {
    if (page === undefined) {
      wx.removeStorageSync(key);
      writeIndex({ keys: (readIndex().keys || []).filter(row => row?.key !== key) });
      return;
    }
    const saved = wx.getStorageSync(key);
    if (!saved || saved.version !== VERSION || !saved.pages || typeof saved.pages !== 'object') return;
    delete saved.pages[String(page)];
    if (!Object.keys(saved.pages).length) {
      wx.removeStorageSync(key);
      writeIndex({ keys: (readIndex().keys || []).filter(row => row?.key !== key) });
    } else wx.setStorageSync(key, saved);
  } catch (_) {}
}
function prune() {
  if (!enabled()) return 0;
  const index = readIndex(), now = Date.now(), kept = [];
  for (const row of index.keys || []) {
    if (!row?.key) continue;
    let savedAt = row.savedAt;
    try {
      const saved = wx.getStorageSync(row.key);
      if (saved && Number.isFinite(saved.savedAt)) savedAt = saved.savedAt;
    } catch (_) {}
    if (Number.isFinite(savedAt) && now - savedAt <= MAX_AGE) { kept.push(row); continue; }
    try { wx.removeStorageSync(row.key); } catch (_) {}
  }
  writeIndex({ keys: kept });
  return (index.keys || []).length - kept.length;
}
function clear() {
  if (!enabled()) return;
  const index = readIndex();
  for (const row of index.keys || []) if (row?.key) { try { wx.removeStorageSync(row.key); } catch (_) {} }
  try { wx.removeStorageSync(INDEX_KEY); } catch (_) {}
}
module.exports = { get, getMeta, put, remove, prune, clear, keyFor, MAX_AGE, VERSION };
