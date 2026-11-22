// 只接管调用方已经通过原生 bindload 确认的完整公开原图。
// 调用方负责校验当前页面仍可见的媒体；这里再次限定项目公开 URL，按完整 URL 隔离。
// bytes 必须来自实际本地文件 stat，不能使用上传 DTO 或下载进度估计值。
// retain 返回 null 时，文件仍由调用方负责，不接管未完成或未知大小的下载。
const MAX_IMAGES = 3;
const MAX_BYTES = 64 * 1024 * 1024;
const TTL_MS = 24 * 60 * 60 * 1000;
const STORAGE_KEY = 'mmj_gallery_original_cache_v1';
const entries = new Map();
const owned = new Set();
const leases = new WeakMap();
let initialized = false, restoring = false, storageEnabled = false;

function validUrl(url) {
  return typeof url === 'string' && /^https:\/\/(esa-api-test\.media\.mmjai\.cn|api-test\.mmjai\.cn|xcx\.mmjai\.cn)\/api\/v1\/media\/[1-9][0-9]{0,19}\/content\?ownerType=(material|plan|case|home)&ownerId=[1-9][0-9]{0,19}(?:&size=original)?$/.test(url);
}
function filePrefix() {
  const directory = wx.env?.USER_DATA_PATH;
  return typeof directory === 'string' && directory ? directory.replace(/\/+$/, '') + '/mmj-gallery-original-' : '';
}
function validFile(filePath, prefix = filePrefix()) {
  return !!prefix && typeof filePath === 'string' && filePath.startsWith(prefix) && /^\d+-\d+\.png$/.test(filePath.slice(prefix.length));
}
function missing(error) { return /ENOENT|no such file|not exist|file not found/i.test(error?.errMsg || error?.message || ''); }
function fileSize(fs, filePath) {
  if (typeof fs?.statSync !== 'function') return null;
  try {
    const result = fs.statSync(filePath, false), stats = result?.stats || result;
    return stats && !Array.isArray(stats) && Number.isSafeInteger(stats.size) && stats.size > 0 &&
      (typeof stats.isFile !== 'function' || stats.isFile()) ? stats.size : null;
  } catch (_) { return null; }
}
function persist() {
  if (!storageEnabled || restoring) return;
  // 只存公开媒体定位与本地文件摘要；不持久化页面、身份、请求头或下载半成品。
  const rows = [...entries.values()].filter(entry => entry.valid && entry.prefix === filePrefix())
    .map(entry => ({ url: entry.url, filePath: entry.filePath, bytes: entry.bytes,
      expiresAt: entry.expiresAt, usedAt: entry.usedAt }));
  try { wx.setStorageSync(STORAGE_KEY, { version: 1, entries: rows }); } catch (_) {}
}
function initialize() {
  if (initialized) return;
  initialized = true;
  if (typeof wx.getStorageSync !== 'function' || typeof wx.setStorageSync !== 'function') return;
  let saved, fs;
  try { saved = wx.getStorageSync(STORAGE_KEY); fs = wx.getFileSystemManager(); } catch (_) { return; }
  // 冷启动必须核验实际文件，缺少同步文件 API 时不冒认持久缓存。
  if (!fs || typeof fs.statSync !== 'function' || typeof fs.unlinkSync !== 'function' && typeof fs.unlink !== 'function') return;
  storageEnabled = true;
  const now = Date.now(), rows = saved?.version === 1 && Array.isArray(saved.entries) && saved.entries.length <= MAX_IMAGES ? saved.entries : [];
  restoring = true;
  try {
    for (const row of rows) {
      if (!row || !validUrl(row.url) || !validFile(row.filePath) || !Number.isSafeInteger(row.bytes) || row.bytes <= 0 || row.bytes > MAX_BYTES ||
        !Number.isSafeInteger(row.expiresAt) || row.expiresAt < TTL_MS || row.expiresAt > now + TTL_MS ||
        !Number.isSafeInteger(row.usedAt) || row.usedAt < 0 || row.usedAt > now || entries.has(row.url) ||
        [...owned].some(entry => entry.filePath === row.filePath) || fileSize(fs, row.filePath) !== row.bytes || !fits(row.bytes)) continue;
      const entry = createEntry(row.url, row.filePath, row.bytes, fs, row.expiresAt, row.usedAt);
      if (entry.expiresAt <= now) retire(entry);
    }
  } finally { restoring = false; persist(); }
}
function createEntry(url, filePath, bytes, fs, expiresAt, usedAt) {
  const entry = { url, filePath, bytes, prefix: filePrefix(), fs, expiresAt, usedAt,
    refs: 0, valid: true, deleted: false, deleting: false, cleanupAttempts: 0, timer: null, cleanupTimer: null };
  owned.add(entry);
  entries.set(url, entry);
  entry.timer = setTimeout(() => { entry.timer = null; if (entry.valid) retire(entry); }, Math.max(0, expiresAt - Date.now()));
  return entry;
}
function stopTimer(entry, key) { if (entry[key] !== null) clearTimeout(entry[key]); entry[key] = null; }
function removeOwned(entry) {
  stopTimer(entry, 'timer');
  stopTimer(entry, 'cleanupTimer');
  entry.deleted = true;
  entry.deleting = false;
  owned.delete(entry);
}
function cleanup(entry) {
  if (entry.valid || entry.refs || entry.deleted || entry.deleting) return;
  // 仅删除本模块已经接管的精确文件，保留活动显示和淡出中的 lease。
  if (!validFile(entry.filePath, entry.prefix) || entry.prefix !== filePrefix()) return;
  stopTimer(entry, 'cleanupTimer');
  const success = () => removeOwned(entry);
  const fail = error => {
    entry.deleting = false;
    if (missing(error)) { success(); return; }
    if (entry.cleanupAttempts < 3 && entry.cleanupTimer === null) {
      entry.cleanupTimer = setTimeout(() => { entry.cleanupTimer = null; cleanup(entry); }, 500 * entry.cleanupAttempts);
    }
  };
  entry.cleanupAttempts++;
  entry.deleting = true;
  try {
    if (typeof entry.fs.unlinkSync === 'function') { entry.fs.unlinkSync(entry.filePath); success(); }
    else entry.fs.unlink({ filePath: entry.filePath, success, fail });
  } catch (error) { fail(error); }
}
function retire(entry) {
  entry.valid = false;
  stopTimer(entry, 'timer');
  if (entries.get(entry.url) === entry) entries.delete(entry.url);
  persist();
  cleanup(entry);
}
function sweep() {
  const now = Date.now();
  for (const entry of [...owned]) {
    if (entry.valid && entry.expiresAt <= now) retire(entry);
    else if (!entry.valid && !entry.refs && !entry.deleting && entry.cleanupTimer === null) cleanup(entry);
  }
}
function exists(entry) {
  if (typeof entry.fs.statSync === 'function' && fileSize(entry.fs, entry.filePath) !== entry.bytes) return false;
  if (typeof entry.fs.accessSync !== 'function') return true;
  try { entry.fs.accessSync(entry.filePath); return true; } catch (_) { return false; }
}
function lease(entry) {
  entry.refs++;
  entry.usedAt = Date.now();
  const result = Object.freeze({ filePath: entry.filePath, bytes: entry.bytes });
  leases.set(result, { entry, released: false });
  persist();
  return result;
}
function acquire(url) {
  initialize();
  sweep();
  if (!validUrl(url)) return null;
  const entry = entries.get(url);
  if (!entry || !entry.valid) return null;
  if (!exists(entry)) { retire(entry); return null; }
  return lease(entry);
}
function fits(bytes) {
  let total = bytes;
  for (const entry of owned) total += entry.bytes;
  return owned.size < MAX_IMAGES && total <= MAX_BYTES;
}
function retain(url, filePath, bytes) {
  initialize();
  sweep();
  if (!validUrl(url) || !validFile(filePath) || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_BYTES) return null;
  // 同一文件不能以另一 URL 重复接管；重复 retain 不重置原始固定期限。
  const sameFile = [...owned].find(entry => entry.filePath === filePath);
  let fs;
  try { fs = sameFile?.fs || wx.getFileSystemManager(); } catch (_) { return null; }
  if (!fs || typeof fs.unlinkSync !== 'function' && typeof fs.unlink !== 'function') return null;
  if (typeof fs.accessSync === 'function') { try { fs.accessSync(filePath); } catch (_) { return null; } }
  if (typeof fs.statSync === 'function' && fileSize(fs, filePath) !== bytes) return null;
  if (sameFile) return sameFile.valid && sameFile.url === url && sameFile.bytes === bytes ? lease(sameFile) : null;
  const existing = entries.get(url);
  if (existing) retire(existing);
  // 有引用的文件不能为腾容量而删除；异步清理尚未确认也计入容量。
  const removable = [...owned].filter(entry => entry.valid && !entry.refs).sort((a, b) => a.usedAt - b.usedAt);
  while (!fits(bytes) && removable.length) {
    const expired = removable.shift();
    retire(expired);
    // 先等这次清理确认，不因异步回调尚未到达而连带驱逐其余缓存。
    if (!expired.deleted) break;
  }
  if (!fits(bytes)) return null;
  const now = Date.now();
  return lease(createEntry(url, filePath, bytes, fs, now + TTL_MS, now));
}
function remember(url, filePath) {
  if (!validUrl(url) || !validFile(filePath)) return null;
  let fs;
  try { fs = wx.getFileSystemManager(); } catch (_) { return null; }
  const bytes = fileSize(fs, filePath);
  return bytes === null ? null : retain(url, filePath, bytes);
}
function release(value) {
  if (!value || typeof value !== 'object') return;
  const record = leases.get(value);
  if (!record || record.released) return;
  record.released = true;
  record.entry.refs--;
  sweep();
  if (!record.entry.valid) cleanup(record.entry);
}
function invalidate(value) {
  if (!value || typeof value !== 'object') return;
  const record = leases.get(value);
  if (!record || record.released) return;
  retire(record.entry);
}
function clear() { initialize(); for (const entry of [...owned]) retire(entry); persist(); }

module.exports = { acquire, retain, remember, release, invalidate, clear };
