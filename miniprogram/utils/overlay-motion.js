// 离场只保留展示层；调用方立即关闭业务状态，旧请求不能续写草稿。
const EXIT_MS = 220;

function cancel(host, key) {
  const motions = host.overlayMotions || (host.overlayMotions = Object.create(null));
  const pending = motions[key];
  if (pending) clearTimeout(pending.timer);
  delete motions[key];
}

function open(host, key, patch) {
  cancel(host, key);
  host.setData({ ...patch, [key + 'Mounted']: true, [key + 'Closing']: false });
}

function close(host, key, patch, settled) {
  if (host.data[key + 'Closing']) return;
  cancel(host, key);
  if (!host.data[key + 'Mounted']) {
    host.setData({ ...patch, ...settled, [key + 'Closing']: false });
    return;
  }
  const pending = {};
  host.overlayMotions[key] = pending;
  host.setData({ ...patch, [key + 'Closing']: true });
  pending.timer = setTimeout(() => {
    if (host.overlayMotions[key] !== pending) return;
    delete host.overlayMotions[key];
    if (host.viewReady === false) return;
    host.setData({ ...settled, [key + 'Mounted']: false, [key + 'Closing']: false });
  }, EXIT_MS);
}

function reset(host, keys) {
  const patch = {};
  keys.forEach(key => {
    cancel(host, key);
    patch[key + 'Mounted'] = false;
    patch[key + 'Closing'] = false;
  });
  return patch;
}

module.exports = { open, close, reset, EXIT_MS };
