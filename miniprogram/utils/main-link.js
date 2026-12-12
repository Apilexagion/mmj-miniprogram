// 仅兼容入口/辅助页返回使用；主容器内四栏目切换不调用任何路由API。
const keys = ['home', 'materials', 'plans', 'profile'];
function normalize(value) { return value === 'designs' ? 'plans' : keys.includes(value) ? value : 'home'; }
function openMain(section, options = {}, replace = false) {
  section = normalize(section);
  const pages = getCurrentPages(), index = pages.findIndex(page => page.route === 'pages/main/index');
  if (index >= 0) {
    pages[index].selectSection(section, options);
    if(['plans','materials'].includes(options.detailType)&&require('./session').validId(options.detailId))pages[index].openDetail({type:options.detailType,id:options.detailId});
    const delta = pages.length - index - 1;
    if (delta) wx.navigateBack({ delta });
    return;
  }
  let url = '/pages/main/index?section=' + section;
  if (typeof options.categoryId === 'string' && /^[1-9]\d{0,19}$/.test(options.categoryId)) url += '&categoryId=' + encodeURIComponent(options.categoryId);
  if(['plans','materials'].includes(options.detailType)&&require('./session').validId(options.detailId))url+='&detailType='+options.detailType+'&detailId='+encodeURIComponent(options.detailId);
  wx[replace ? 'redirectTo' : 'navigateTo']({ url });
}
function legacy(section) { return { onLoad(options) { openMain(section, options, true); } }; }
module.exports = { keys, normalize, openMain, legacy };
