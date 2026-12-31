const designAccess = require('../../utils/design-access');
const session = require('../../utils/session');
const labels = {
  home: { label: '首页', icon: '首页' },
  materials: { label: '选材', icon: '材料' },
  plans: { label: '灵感', icon: '灵感' },
  profile: { label: '我的', icon: '我的' }
};
Component({
  properties: { active: { type: String, value: 'home' } },
  // 默认仅非加权可见项，attached 时按会话加权状态同步，避免首帧泄露首页/灵感入口。
  data: { safeBottom: 0, items: [] },
  lifetimes: {
    attached() { this.updateSafeArea(); this.syncItems(); this.unsubscribe = session.subscribe(() => this.syncItems()); },
    detached() { if (this.unsubscribe) this.unsubscribe(); }
  },
  pageLifetimes: { resize() { this.updateSafeArea(); } },
  methods: {
    updateSafeArea() { const v = require('../../utils/viewport').viewport(); this.setData({ safeBottom: v.safeBottom, safeLeft: v.safeLeft, safeRight: v.safeRight }); },
    syncItems() { this.setData({ items: designAccess.slots().map(key => ({ key, ...labels[key] })) }); },
    onSelect(event) { const key = event.currentTarget.dataset.key; if (this.data.items.some(item => item.key === key)) this.triggerEvent('select', { key, at: Date.now() }); }
  }
});
