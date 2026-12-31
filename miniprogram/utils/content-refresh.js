const revisions = { home: 0, materials: 0, plans: 0, cases: 0 };
const supported = type => Object.prototype.hasOwnProperty.call(revisions, type);
function version(type) { return supported(type) ? revisions[type] : 0; }
function mark(type) { if (supported(type)) revisions[type]++; }
function returnToDirectory(type) {
  if (!supported(type)) return;
  mark(type);
  if (type === 'plans' && !require('./design-access').canViewDesigns()) { wx.reLaunch({ url: '/pages/main/index?section=materials' }); return; }
  const fallback = () => wx.reLaunch({ url: type === 'cases' ? '/pages/cases/list' : '/pages/main/index?section=' + type });
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
  const previous = pages[pages.length - 2];
  if (previous?.route === 'pages/' + type + '/list') wx.navigateBack({ delta: 1, fail: fallback });
  else if (type !== 'cases' && previous?.route === 'pages/main/index' && typeof previous.selectSection === 'function') {
    previous.selectSection(type);
    wx.navigateBack({ delta: 1, fail: fallback });
  } else fallback();
}
module.exports = { version, mark, returnToDirectory };
