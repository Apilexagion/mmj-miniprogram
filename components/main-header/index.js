Component({
  properties: { dark: { type: Boolean, value: false } },
  data: { top: 24, height: 44 },
  lifetimes: { attached() { this.measure(); } },
  pageLifetimes: { resize() { this.measure(); } },
  methods: { measure() { try { const w = wx.getWindowInfo(), menu = wx.getMenuButtonBoundingClientRect(), top = w.statusBarHeight || 0; this.setData({ top, height: menu && menu.height > 0 ? Math.max(44, (menu.top - top) * 2 + menu.height) : 44 }); } catch (_) {} } }
});
