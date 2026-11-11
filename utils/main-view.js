const favorites = require('../services/favorites');
let instanceSequence = 0;
// 显式将页面生命周期映射为组件首次初始化、激活、隐藏及宿主前后台。
// 保活不等于一直运行：隐藏时使旧请求失效；恢复时只加载未完成内容/本人状态。
function createMainView(key, definition) {
  const { data, onLoad, onShow, onHide, onUnload, onResize, onPullDownRefresh, onReachBottom, onPageScroll, ...business } = definition;
  return {
    properties: {
      active: { type: Boolean, value: false, observer() { this.updateActivity(); } },
      hostVisible: { type: Boolean, value: false, observer() { this.updateActivity(); } },
      viewportHeight: { type: Number, value: 600, observer() { if (this.viewReady && onResize) onResize.call(this); } },
      entryOptions: { type: Object, value: {}, observer(value) { if (this.viewReady && key === 'materials' && value.categoryId) this.applyCategoryLink(value.categoryId); if(this.viewReady&&this.onEntryOptions)this.onEntryOptions(value); } }
    },
    data: { ...data, refreshing: false, retainedScrollTop: 0 },
    lifetimes: {
      attached() {
        this.viewInstanceId = ++instanceSequence; this.viewReady = true; this.viewLoaded = false; this.viewActive = false; this.favoriteDirty = true;
        if (onLoad) onLoad.call(this, this.data.entryOptions || {});
        if(this.onEntryOptions)this.onEntryOptions(this.data.entryOptions||{});
        this.unsubscribeViewFavorites = favorites.subscribe(() => { this.favoriteDirty = true; if (this.viewActive) this.syncPrivateState(); });
        this.triggerEvent('viewinit', { key, instance: this.viewInstanceId }); this.updateActivity();
      },
      detached() { this.viewReady = false; if (onUnload) onUnload.call(this); if (this.unsubscribeViewFavorites) this.unsubscribeViewFavorites(); }
    },
    methods: {
      ...business,
      updateActivity() {
        if (!this.viewReady) return;
        const active = this.data.active && this.data.hostVisible;
        if (active === this.viewActive) return;
        this.viewActive = active;
        if (!active) { if (onHide) onHide.call(this); this.setData({ refreshing: false }); return; }
        this.visible = true;
        if (!this.viewLoaded || this.data.loading || this.data.categoryLoading || this.data.catalogBusy || key === 'profile') this.loadView(onShow);
        else {
          if (Object.prototype.hasOwnProperty.call(data, 'authBusy')) this.setData({ authBusy: !!this.authWorking });
          if (this.refreshIdentity) this.refreshIdentity();
          if (this.updateNavigationColor) this.updateNavigationColor(this.data.navSolid);
          if (this.loadFeatured && this.data.featuredLoading) this.loadFeatured();
          if (this.favoriteDirty) this.syncPrivateState();
          this.triggerEvent('viewready', { key, cached: true, instance: this.viewInstanceId });
        }
      },
      loadView(handler) {
        const generation = (this.viewGeneration || 0) + 1; this.viewGeneration = generation;
        const finish = () => { if (this.viewReady && this.viewActive && generation === this.viewGeneration) { this.viewLoaded = !this.data.error; this.setData({ refreshing: false }); this.triggerEvent('viewready', { key, cached: false, error: !!this.data.error, instance: this.viewInstanceId }); } };
        try { Promise.resolve(handler && handler.call(this)).then(finish, () => { if (this.viewActive) this.setData({ refreshing: false, error: '内容暂未加载，请重试' }); }); }
        catch (_) { if (this.viewActive) this.setData({ refreshing: false, error: '内容暂未加载，请重试' }); }
      },
      syncPrivateState() { this.favoriteDirty = false; if (this.syncCardFavorites) return this.syncCardFavorites(); if (key === 'profile' && this.refresh) return this.refresh(); },
      applyCategoryLink(id) {
        try { require('../services/materials').checkId(id); } catch (_) { return; }
        this.initialCategoryId = id; this.viewLoaded = false;
        if (this.viewActive) this.loadView(onShow);
      },
      onViewScroll(event) { this.viewScrollTop = event.detail.scrollTop; if (this.viewActive && onPageScroll) onPageScroll.call(this, event.detail); },
      onViewRefresh() { if (!this.viewActive || this.data.refreshing) return; this.setData({ refreshing: true }); this.loadView(onPullDownRefresh || onShow); },
      onViewReachBottom() { if (this.viewActive && onReachBottom) return onReachBottom.call(this); },
      scrollToTop() { this.setData({ retainedScrollTop: (this.viewScrollTop || 0) + 1 }, () => this.setData({ retainedScrollTop: 0 })); },
      emitSection(section, options = {}) { this.triggerEvent('section', { section, ...options }); },
      onRankingOpen(event) { this.emitDetail(key === 'materials' ? 'materials' : 'plans', event.detail.id); },
      emitDetail(type, id, title = '') { if (['materials', 'plans'].includes(type) && require('./session').validId(id)) this.triggerEvent('detail', { type, id, title }); }
    }
  };
}
module.exports = { createMainView };
