function updateMainLayout(page) {
  try {
    const w = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : wx.getSystemInfoSync(), top = w.statusBarHeight || 0;
    const m = wx.getMenuButtonBoundingClientRect(), nav = m && m.height > 0 ? Math.max(44, (m.top - top) * 2 + m.height) : 44;
    page.setData({ mainTop: top + nav, safeBottom: w.safeArea ? Math.max(0, w.screenHeight - w.safeArea.bottom) : 0 });
  } catch (_) { page.setData({ mainTop: 88, safeBottom: 0 }); }
}
module.exports = { updateMainLayout };
