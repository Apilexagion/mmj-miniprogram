// 只记录主导航的无敏感耗时；有界内存，不写存储、不采集请求或用户资料。
const order = ['home', 'materials', 'plans', 'profile'];
const routes = ['pages/index/index', 'pages/materials/list', 'pages/plans/list', 'pages/profile/index'];
const traces = [], listeners = new Set();
let current = null, running = null, desired = '', preloadUnsupported = false;
function stamp(row, event) { if (row && row.times[event] === undefined) row.times[event] = Date.now() - row.started; }
function mark(key, event) { if (current && current.to === key) stamp(current, event); }
function begin(from, to, event) {
  const distance = Math.abs(order.indexOf(to) - order.indexOf(from));
  current = { from, to, started: Date.now(), source: event && event.type === 'tap' ? 'tap' : 'method', direction: order.indexOf(to) > order.indexOf(from) ? 'right' : 'left', duration: distance > 1 ? Math.min(530, 365 + distance * 50) : 335, times: { click: 0 } };
  traces.push(current); if (traces.length > 16) traces.shift();
  return current;
}
function activeKey() { const pages = getCurrentPages(); return order[routes.indexOf((pages[pages.length - 1] || {}).route)]; }
function notify() { listeners.forEach(fn => fn(running ? desired : '')); }
function subscribe(fn) { listeners.add(fn); fn(running ? desired : ''); return () => listeners.delete(fn); }
function select(to, event) {
  if (!order.includes(to)) return;
  desired = to;
  if (running) { notify(); return; } // 只保留最后一次意图，不并发创建页面。
  const from = activeKey();
  if (!from || from === to) { desired = ''; notify(); return; }
  const row = begin(from, to, event), page = getCurrentPages().slice(-1)[0];
  running = row; notify();
  page.setData({ mainMotion: row.direction === 'right' ? 'out-left' : 'out-right', mainMotionDuration: 180 });
  let finished = false;
  const finish = ok => {
    if (finished) return; finished = true; clearTimeout(timer);
    stamp(row, ok ? 'routeComplete' : 'routeFailed'); running = null;
    if (!ok) {
      desired = ''; const latest = getCurrentPages().slice(-1)[0];
      if (latest) latest.setData({ mainMotion: '' });
      notify(); wx.showToast({ title: '页面暂未打开，请重试', icon: 'none' }); return;
    }
    const next = desired; desired = '';
    if (next && next !== activeKey()) select(next, { type: 'queued' });
    else notify();
  };
  const timer = setTimeout(() => finish(false), 4000); // 只解除失败锁，不在超时后自动重发路由。
  stamp(row, 'routeInvoke');
  try { wx.redirectTo({ url: '/' + routes[order.indexOf(to)], success() { stamp(row, 'routeSuccess'); finish(true); }, fail() { finish(false); } }); }
  catch (_) { finish(false); }
}
function withTiming(key, definition) {
  definition.data = { ...definition.data, mainMotion: '', mainMotionDuration: 335 };
  const motionEnd = definition.onMainMotionEnd;
  definition.onMainMotionEnd = function (event) {
    if (event.target.id !== 'main-motion' || !/^enter-/.test(this.data.mainMotion)) return;
    stamp(this.mainNavigationTrace, 'motionEnd'); this.setData({ mainMotion: '' });
    if (motionEnd) motionEnd.call(this, event);
  };
  for (const name of ['onLoad', 'onShow', 'onReady']) {
    const original = definition[name];
    definition[name] = function (...args) {
      const row = current && current.to === key ? current : null;
      this.mainNavigationTrace = row;
      stamp(row, name);
      if (name === 'onLoad' && row) this.setData({ mainMotion: 'enter-' + row.direction, mainMotionDuration: row.duration });
      const value = original && original.apply(this, args);
      stamp(row, name + 'SyncEnd');
      if (name === 'onShow') {
        if (value && typeof value.then === 'function') value.then(() => stamp(row, 'dataDone'), () => stamp(row, 'dataFailed'));
        wx.nextTick(() => {
          wx.createSelectorQuery().in(this).select(key === 'home' ? '.home-page' : '.main-page').boundingClientRect(rect => {
            if (rect && rect.width > 0) stamp(row, 'layoutMeasured');
          }).exec();
        });
      }
      // 原生 WebView 预热，不创建业务页面、不请求数据；工具不支持时停止重复尝试。
      if (name === 'onReady' && !preloadUnsupported && typeof wx.preloadWebview === 'function') wx.preloadWebview({ fail() { preloadUnsupported = true; } });
      return value;
    };
  }
  return definition;
}
module.exports = { begin, mark, withTiming, select, subscribe, feedback(key) { if (current && desired === key) stamp(current, 'feedbackRendered'); }, getTimings: () => traces.map(row => ({ ...row, times: { ...row.times } })) };
