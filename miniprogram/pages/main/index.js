const { normalize } = require('../../utils/main-link');
const designAccess = require('../../utils/design-access');
const session = require('../../utils/session');
const auth = require('../../utils/auth');
const privateSections = ['home', 'plans'];
const contentRefresh = require('../../utils/content-refresh');
Page({
  data: { current: 0, selected: 'materials', slots: ['materials','profile'], visited: [false,false,false,false], contentHeight: 600, hostVisible: false, materialOptions: {},profileOptions:{},profileGuide:false, detailOpen: false, transitioning: false, inspirationViewer: null, viewerBacking: false, safeBottom: 0 },
  onLoad(options = {}) {
    if (designAccess.loginRequired(options.section)) {
      wx.reLaunch({ url: designAccess.loginUrl(designAccess.redirectToken(options.section, options), session.consumeExpired() ? 'expired' : '') });
      return;
    }
    this.guideSession = session.getSession()?.token || '';
    this.unsubscribeIdentity = session.subscribe(() => {
      const next = session.getSession()?.token || '';
      if (next !== this.guideSession) { this.guideSession = next; this.hideProfileGuide(); this.guideIdentity = ''; this.guidePending = null; }
      if (session.consumeExpired() && privateSections.includes(this.data.selected)) {
        wx.reLaunch({ url: designAccess.loginUrl(designAccess.redirectToken(this.data.selected), 'expired') });
        return;
      }
      this.hideProfileGuide();
      this.applyAccessSlots();
      this.selectSection(designAccess.allowedSection(this.data.selected));
    });
    this.navigationTimings = []; this.viewInstances = {}; this.windowMetrics();
    this.applyAccessSlots();
    this.selectSection(designAccess.allowedSection(normalize(options.section)), options);
    if (options.detailType === 'materials' && session.validId(options.detailId)) this.initialDetail = { type: 'materials', id: options.detailId };
    else if (options.detailType === 'plans' && designAccess.canViewDesigns() && session.validId(options.detailId)) this.initialDetail = { type: 'plans', id: options.detailId };
  },
  onShow() { this.setData({ hostVisible: true }); this.updateBar(); },
  onReady() { if (this.initialDetail) { this.openDetail(this.initialDetail); this.initialDetail = null; } },
  onHide() { this.setData({ hostVisible: false }); if (this.data.inspirationViewer) this.setData({ inspirationViewer: null, viewerBacking: false }); const drawer = this.selectComponent('#detail-drawer'); if (drawer) drawer.suspend(); },
  onUnload() { this.guideDisposed=true;clearTimeout(this.motionTimer); if(this.unsubscribeIdentity)this.unsubscribeIdentity(); },
  applyAccessSlots() {
    const slots = designAccess.slots();
    if (this.slots && this.slots.join(',') === slots.join(',')) return;
    this.slots = slots; this.nativeCurrent = undefined;
    this.setData({ slots, visited: [false,false,false,false], current: 0, detailOpen: false, inspirationViewer: null, viewerBacking: false });
    const drawer = this.selectComponent('#detail-drawer'); if (drawer) drawer.reset();
  },
  async offerProfileGuide() {
    // 联系资料仅在“我的”由用户主动编辑；任何栏目均不自动弹出资料收集。
    this.hideProfileGuide();
  },
  hideProfileGuide() { this.guideGeneration = (this.guideGeneration || 0) + 1; this.setData({ profileGuide: false }); },
  dismissProfileGuide() {
    const s = session.getSession();
    if (s?.verified) { this.guideIdentity = s.token; try { wx.setStorageSync('mmj-profile-guide:' + s.user.id, 'skipped'); } catch (_) {} }
    this.hideProfileGuide();
  },
  editFromGuide() { this.hideProfileGuide(); this.setData({ profileOptions: { editRequest: Date.now() } }); this.selectSection('profile'); },
  onProfileSaved() { const s = session.getSession(); if (s?.verified) this.guideIdentity = s.token; this.hideProfileGuide(); },
  onResize() { this.windowMetrics(); this.selectComponent('#detail-drawer')?.setMetrics(); },
  windowMetrics() { const v = require('../../utils/viewport').viewport(); this.setData({ safeLeft:v.safeLeft,safeRight:v.safeRight,landscape:v.landscape,safeBottom:v.safeBottom,contentHeight:Math.max(160,v.height-54-v.safeBottom) }); },
  updateBar() { try { const home=this.selectComponent('#view-home'),dark = (this.data.selected === 'home' && !(home && home.data.navSolid)); wx.setNavigationBarColor({ frontColor: dark && !this.data.detailOpen ? '#ffffff' : '#000000', backgroundColor: dark ? '#443C37' : '#FBFAF8' }); } catch (_) {} },
  onSection(event) { this.selectSection(event.detail.section || event.detail.key, event.detail); },
  selectSection(value, options = {}) {
    const key = designAccess.allowedSection(normalize(value));
    const slots = this.slots || this.data.slots;
    const index = slots.indexOf(key);
    if (index < 0) return;
    if (index === this.data.current && this.data.visited[index] && !options.categoryId) { const view = this.selectComponent('#view-' + key); if (view && options.key) view.scrollToTop(); return; }
    const record = { from: this.data.selected, to: key, started: Date.now(), source: options.key ? 'navigation' : 'entry', times: {} };
    this.currentTiming = record; this.navigationTimings.push(record); if (this.navigationTimings.length > 20) this.navigationTimings.shift();
    const nativeIndex = Number.isInteger(this.nativeCurrent) ? this.nativeCurrent : this.data.current;
    const changing = options.fromTouch === true || index !== nativeIndex;
    const patch = { current: index, selected: key, ['visited['+index+']']: true, transitioning: changing };
    if (key === 'materials' && session.validId(options.categoryId)) patch.materialOptions = { categoryId: options.categoryId, request: Date.now() };
    this.setData(patch, () => { record.times.feedback = Date.now()-record.started; });
    this.updateBar(); clearTimeout(this.motionTimer);
    if (changing) this.motionTimer = setTimeout(() => { if (this.currentTiming === record && this.data.transitioning) { record.animationTimeout = true; this.setData({ transitioning: false }); } }, 1500);
  },
  onSwiperChange(event) {
    if (event.target.id !== 'main-swiper') return;
    // current受唯一目标控制，旧动画回执不能覆盖快速点击的新目标。
    const index = event.detail.current, slots = this.slots || this.data.slots;
    if (Number.isInteger(index) && index >= 0 && index < slots.length) this.nativeCurrent = index;
    if (event.detail.source === 'touch' && Number.isInteger(index) && index >= 0 && index < slots.length) this.selectSection(slots[index], { key: slots[index], fromTouch: true });
  },
  onBlockMainGesture() {},
  onAnimationFinish(event) {
    if (event.target.id !== 'main-swiper') return;
    if (event.detail.current !== this.data.current) return;
    clearTimeout(this.motionTimer); if (this.currentTiming) this.currentTiming.times.animationEnd = Date.now()-this.currentTiming.started;
    this.setData({ transitioning: false });
  },
  onViewInit(event) { this.viewInstances[event.detail.key] = event.detail.instance; },
  onViewReady(event) { const r=this.currentTiming; if (r && r.to===event.detail.key && r.times.contentReady===undefined) { r.times.contentReady=Date.now()-r.started; r.cached=event.detail.cached; r.error=event.detail.error || false; } },
  onDetail(event) { this.openDetail(event.detail); },
  openDetail(target) {
    if (!['materials','plans'].includes(target.type) || !session.validId(target.id)) return;
    if (target.type === 'plans' && !designAccess.canViewDesigns()) return;
    this.setData({ detailOpen: true }, () => { const drawer=this.selectComponent('#detail-drawer'); if (drawer) drawer.open(target); }); this.updateBar();
  },
  closeDetail() { const drawer=this.selectComponent('#detail-drawer'); if (drawer) drawer.dismiss(); this.setData({ detailOpen: false }); this.updateBar(); },
  onDrawerLeave() { if (this.data.inspirationViewer) { this.setData({ inspirationViewer: null }); return; } const drawer=this.selectComponent('#detail-drawer'); if (drawer) drawer.dismiss(); if(this.data.detailOpen)this.setData({detailOpen:false}); this.updateBar(); },
  onDrawerAfterLeave() { const drawer=this.selectComponent('#detail-drawer'); if(drawer&&!this.data.detailOpen)drawer.reset(); if(this.data.viewerBacking)this.setData({viewerBacking:false}); },
  onDrawerLogin() { this.closeDetail(); this.selectSection('profile'); },
  onRefreshDirectory(event) {
    const {type,id} = event.detail || {}, drawer = this.selectComponent('#detail-drawer'), target = drawer && drawer.publicTarget();
    if (!this.data.detailOpen || !drawer?.data.unavailable || !target || target.type !== type || target.id !== id || !['materials','plans'].includes(type)) return;
    if (type === 'plans' && !designAccess.canViewDesigns()) return;
    contentRefresh.mark(type);
    this.closeDetail();
    this.selectSection(type);
  },
  onInspirationViewerOpen(event) {
    if (!designAccess.canViewDesigns()) return;
    const detail = event.detail || {}, photos = detail.photos;
    if (!Array.isArray(photos) || !photos.length) return;
    const current = Number.isInteger(detail.current) && detail.current >= 0 && detail.current < photos.length ? detail.current : 0;
    this.setData({ inspirationViewer: { photos, current, viewerKey: detail.viewerKey || '' }, viewerBacking: true });
  },
  onInspirationViewerClose(event) {
    const viewer = this.data.inspirationViewer, detail = event && event.detail;
    if (!viewer) return;
    if (detail && detail.viewerKey && detail.viewerKey !== viewer.viewerKey) return;
    this.setData({ inspirationViewer: null });
  },
  onShareAppMessage() { const drawer=this.selectComponent('#detail-drawer'), raw=this.data.detailOpen && drawer && drawer.publicTarget(), target=raw && !(raw.type==='plans'&&!designAccess.canViewDesigns()) ? raw : null; return { title: target && target.title || '美美佳电竞空间', path: '/pages/main/index?section='+designAccess.allowedSection(this.data.selected)+(target ? '&detailType='+target.type+'&detailId='+target.id : '') }; },
  getMainMetrics() { return { route:this.route, pageCount:getCurrentPages().length, slots:this.slots||this.data.slots, instances:{...this.viewInstances}, timings:this.navigationTimings.map(r=>({...r,times:{...r.times}})) }; }
});
