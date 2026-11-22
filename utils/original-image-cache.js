// 只接管调用方已经通过原生 bindload 确认的完整公开原图。
// 调用方负责校验 URL 的项目来源、媒体编号与 owner；这里按完整 URL 隔离。
// bytes 必须来自实际本地文件 stat，不能使用上传 DTO 或下载进度估计值。
// retain 返回 null 时，文件仍由调用方负责，不接管未完成或未知大小的下载。
const MAX_IMAGES = 3;
const MAX_BYTES = 64 * 1024 * 1024;
const TTL_MS = 5 * 60 * 1000;
const entries = new Map();
const owned = new Set();
const leases = new WeakMap();

function validUrl(url) { return typeof url === 'string' && /^https:\/\//.test(url) && url.length <= 2048; }
function filePrefix() {
  const directory = wx.env?.USER_DATA_PATH;
  return typeof directory === 'string' && directory ? directory.replace(/\/+$/, '') + '/mmj-gallery-original-' : '';
}
function validFile(filePath, prefix = filePrefix()) {
  return !!prefix && typeof filePath === 'string' && filePath.startsWith(prefix) && /^\d+-\d+\.png$/.test(filePath.slice(prefix.length));
}
function missing(error) { return /ENOENT|no such file|not exist|file not found/i.test(error?.errMsg || error?.message || ''); }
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
  if (typeof entry.fs.accessSync !== 'function') return true;
  try { entry.fs.accessSync(entry.filePath); return true; } catch (_) { return false; }
}
function lease(entry) {
  entry.refs++;
  entry.usedAt = Date.now();
  const result = Object.freeze({ filePath: entry.filePath, bytes: entry.bytes });
  leases.set(result, { entry, released: false });
  return result;
}
function acquire(url) {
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
  sweep();
  if (!validUrl(url) || !validFile(filePath) || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_BYTES) return null;
  // 同一文件不能以另一 URL 重复接管；重复 retain 不重置原始五分钟期限。
  const sameFile = [...owned].find(entry => entry.filePath === filePath);
  let fs;
  try { fs = sameFile?.fs || wx.getFileSystemManager(); } catch (_) { return null; }
  if (!fs || typeof fs.unlinkSync !== 'function' && typeof fs.unlink !== 'function') return null;
  if (typeof fs.accessSync === 'function') { try { fs.accessSync(filePath); } catch (_) { return null; } }
  if (typeof fs.statSync === 'function') {
    try {
      const result = fs.statSync(filePath, false), stats = result?.stats || result;
      if (!stats || Array.isArray(stats) || !Number.isSafeInteger(stats.size) || stats.size !== bytes || typeof stats.isFile === 'function' && !stats.isFile()) return null;
    } catch (_) { return null; }
  }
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
  const entry = { url, filePath, bytes, prefix: filePrefix(), fs, expiresAt: now + TTL_MS, usedAt: now,
    refs: 0, valid: true, deleted: false, deleting: false, cleanupAttempts: 0, timer: null, cleanupTimer: null };
  owned.add(entry);
  entries.set(url, entry);
  entry.timer = setTimeout(() => { entry.timer = null; if (entry.valid) retire(entry); }, TTL_MS);
  return lease(entry);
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
function clear() { for (const entry of [...owned]) retire(entry); }

module.exports = { acquire, retain, release, invalidate, clear };
