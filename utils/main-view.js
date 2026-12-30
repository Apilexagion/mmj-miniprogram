const favorites = require('../services/favorites');
const contentRefresh = require('./content-refresh');
const designAccess = require('./design-access');
let instanceSequence = 0;
const PUBLIC_CONTENT_TTL_MS = 5 * 60 * 1000;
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
    pageLifetimes: { resize() { if (onResize) onResize.call(this); } },
    lifetimes: {
      attached() {
        this.viewInstanceId = ++instanceSequence; this.viewReady = true; this.viewLoaded = false; this.viewActive = false; this.favoriteDirty = true; this.contentRevision = contentRefresh.version(key);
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
        const now=Date.now(),day=Math.floor((now+8*3600000)/86400000);const expired = ['home','materials','plans'].includes(key) && (now - (this.contentLoadedAt || 0) >= PUBLIC_CONTENT_TTL_MS || key==='home'&&this.contentDay!==day);
        if (!this.viewLoaded || this.data.error || expired || this.contentRevision !== contentRefresh.version(key) || this.data.loading || this.data.categoryLoading || this.data.catalogBusy || this.interruptedRead || key === 'profile') {
          const refreshPublic = this.flow && (expired || this.contentRevision !== contentRefresh.version(key));
          this.loadView(refreshPublic ? this.reload : onShow);
        }
        else {
          if (Object.prototype.hasOwnProperty.call(data, 'authBusy')) this.setData({ authBusy: !!this.authWorking });
          if (this.renderFlow) this.renderFlow();
          if (this.refreshIdentity) this.refreshIdentity();
          if (this.updateNavigationColor) this.updateNavigationColor(this.data.navSolid);
          if (this.loadFeatured && this.data.featuredLoading) this.loadFeatured();
          this.syncPrivateState();
          this.triggerEvent('viewready', { key, cached: true, instance: this.viewInstanceId });
        }
      },
      loadView(handler) {
        const revision = contentRefresh.version(key);
        const generation = (this.viewGeneration || 0) + 1; this.viewGeneration = generation;
        let sequence;
        const current = () => this.viewReady && this.viewActive && generation === this.viewGeneration && (sequence === undefined || sequence === this.sequence);
        const finish = () => {
          if (!current()) return;
          this.viewLoaded = !this.data.error && !this.data.loading && !this.data.categoryLoading && !this.data.catalogBusy;
          if(this.viewLoaded){this.contentRevision = revision;this.contentLoadedAt = Date.now();this.contentDay=Math.floor((this.contentLoadedAt+8*3600000)/86400000);}
          this.setData({ refreshing: false });
          this.triggerEvent('viewready', { key, cached: false, error: !!this.data.error, instance: this.viewInstanceId });
        };
        const failed = () => { if(current()){this.viewLoaded=false;this.setData({ refreshing: false, error: '内容暂未加载，请重试' });} };
        try {
          const pending = handler && handler.call(this);
          // reload 在同步入口递增业务序列；后续搜索/筛选不能被旧包装回执记成成功。
          sequence = this.sequence;
          Promise.resolve(pending).then(finish, failed);
        } catch (_) { sequence=this.sequence;failed(); }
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
      emitSection(section, options = {}) { const allowed = designAccess.allowedSection(section); if (allowed !== section) return; this.triggerEvent('section', { section: allowed, ...options }); },
      onRankingOpen(event) { this.emitDetail(key === 'materials' ? 'materials' : 'plans', event.detail.id); },
      emitDetail(type, id, title = '') { if(this.data.staleResults || this.data.loading)return; if (type === 'plans' && !designAccess.canViewDesigns()) return; if (['materials', 'plans'].includes(type) && require('./session').validId(id)) this.triggerEvent('detail', { type, id, title }); }
    }
  };
}
module.exports = { createMainView };
