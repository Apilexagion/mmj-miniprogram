// 仅兼容入口/辅助页返回使用；主容器内栏目切换不调用任何路由API。
// 所有旧路由经统一加权门禁，非加权账号不得进入「首页」「灵感」及方案详情。
const { keys, normalize, allowedSection, canViewDesigns, loginRequired, redirectToken, loginUrl } = require('./design-access');
const { validId, consumeExpired } = require('./session');
function openMain(section, options = {}, replace = false) {
  if (loginRequired(section)) { wx.reLaunch({ url: loginUrl(redirectToken(section, options), consumeExpired() ? 'expired' : '') }); return; }
  section = allowedSection(section);
  const detailType = options.detailType === section && (section === 'materials' || section === 'plans' && canViewDesigns()) && validId(options.detailId) ? section : '';
  const detailId = detailType ? options.detailId : '';
  const pages = getCurrentPages(), index = pages.findIndex(page => page.route === 'pages/main/index');
  if (index >= 0) {
    pages[index].selectSection(section, options);
    if (detailType) pages[index].openDetail({ type: detailType, id: detailId });
    const delta = pages.length - index - 1;
    if (delta) wx.navigateBack({ delta });
    return;
  }
  let url = '/pages/main/index?section=' + section;
  if (typeof options.categoryId === 'string' && /^[1-9]\d{0,19}$/.test(options.categoryId)) url += '&categoryId=' + encodeURIComponent(options.categoryId);
  if (detailType) url += '&detailType=' + detailType + '&detailId=' + encodeURIComponent(detailId);
  wx[replace ? 'redirectTo' : 'navigateTo']({ url });
}
function legacy(section) { return { onLoad(options) { openMain(section, options, true); } }; }
module.exports = { keys, normalize, openMain, legacy };
