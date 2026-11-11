const { keys, normalize } = require('../../utils/main-link');
const session = require('../../utils/session');
const auth = require('../../utils/auth');
const profile = require('../../services/profile');
const contacts = require('../../utils/contact-details');
Page({
  data: { current: 0, selected: 'home', visited: [false,false,false,false], contentHeight: 600, hostVisible: false, materialOptions: {},profileOptions:{},profileGuide:false, detailOpen: false, transitioning: false },
  onLoad(options = {}) {
    this.guideSession = session.getSession()?.token || '';
    this.unsubscribeIdentity = session.subscribe(() => {
      const next = session.getSession()?.token || '';
      if (next !== this.guideSession) { this.guideSession = next; this.hideProfileGuide(); this.guideIdentity = ''; this.guidePending = null; }
      if (auth.isSignedOut()) { this.closeDetail(); this.selectSection('profile'); } else this.offerProfileGuide();
    });
    this.navigationTimings = []; this.viewInstances = {}; this.windowMetrics();
    this.selectSection(normalize(options.section), options);
    if (['materials','plans'].includes(options.detailType) && session.validId(options.detailId)) this.initialDetail = { type: options.detailType, id: options.detailId };
  },
  onShow() { this.setData({ hostVisible: true }); if (auth.isSignedOut()) this.selectSection('profile'); this.updateBar();this.offerProfileGuide(); },
  onReady() { if (this.initialDetail) { this.openDetail(this.initialDetail); this.initialDetail = null; } Promise.resolve(getApp().identityReady).then(()=>this.offerProfileGuide()); },
  onHide() { this.setData({ hostVisible: false }); const drawer = this.selectComponent('#detail-drawer'); if (drawer) drawer.suspend(); },
  onUnload() { this.guideDisposed=true;clearTimeout(this.motionTimer); if(this.unsubscribeIdentity)this.unsubscribeIdentity(); },
  async offerProfileGuide() {
    const s = session.getSession();
    if (!s?.verified || auth.isSignedOut() || this.guideDisposed || this.guideIdentity === s.token || this.guidePending?.token === s.token) return;
    const pending = { token: s.token, generation: this.guideGeneration || 0 }; this.guidePending = pending;
    try {
      const result = await profile.read();
      if (!this.guideDisposed && session.getSession()?.token === pending.token && pending.generation === (this.guideGeneration || 0)) {
        let skipped=false;try{skipped=wx.getStorageSync('mmj-profile-guide:' + s.user.id)==='skipped';}catch(_){}
        this.guideIdentity = pending.token; this.setData({ profileGuide: !contacts.contactComplete(result) && !skipped });
      }
    } catch (_) { /* 资料请求失败不阻断公开页面，也不清除现有登录态。 */ }
    finally { if (this.guidePending === pending) this.guidePending = null; }
  },
  hideProfileGuide() { this.guideGeneration = (this.guideGeneration || 0) + 1; this.setData({ profileGuide: false }); },
  dismissProfileGuide() {
    const s = session.getSession();
    if (s?.verified) { this.guideIdentity = s.token; try { wx.setStorageSync('mmj-profile-guide:' + s.user.id, 'skipped'); } catch (_) {} }
    this.hideProfileGuide();
  },
  editFromGuide() { this.hideProfileGuide(); this.setData({ profileOptions: { editRequest: Date.now() } }); this.selectSection('profile'); },
  onProfileSaved() { const s = session.getSession(); if (s?.verified) this.guideIdentity = s.token; this.hideProfileGuide(); },
  onResize() { this.windowMetrics(); },
  windowMetrics() { const w = wx.getWindowInfo(), safe = w.safeArea ? Math.max(0,w.screenHeight-w.safeArea.bottom) : 0; this.setData({ contentHeight: Math.max(240,w.windowHeight - 108*w.windowWidth/750 - safe) }); },
  updateBar() { try { const home=this.selectComponent('#view-home'),dark = this.data.selected === 'profile' || (this.data.selected === 'home' && !(home && home.data.navSolid)); wx.setNavigationBarColor({ frontColor: dark && !this.data.detailOpen ? '#ffffff' : '#000000', backgroundColor: dark ? '#443C37' : '#FBFAF8' }); } catch (_) {} },
  onSection(event) { this.selectSection(event.detail.section || event.detail.key, event.detail); },
  selectSection(value, options = {}) {
    const requested=normalize(value), key=auth.isSignedOut()?'profile':requested, index = keys.indexOf(key);
    if(requested!==key)wx.showToast({title:'请先微信登录后继续浏览',icon:'none'});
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
    const index = event.detail.current;
    if (Number.isInteger(index) && index >= 0 && index < 4) this.nativeCurrent = index;
    if (event.detail.source === 'touch' && Number.isInteger(index) && index >= 0 && index < 4) this.selectSection(keys[index], { key: keys[index], fromTouch: true });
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
    if(auth.isSignedOut()){this.selectSection('profile');return;}
    if (!['materials','plans'].includes(target.type) || !session.validId(target.id)) return;
    this.setData({ detailOpen: true }, () => { const drawer=this.selectComponent('#detail-drawer'); if (drawer) drawer.open(target); }); this.updateBar();
  },
  closeDetail() { const drawer=this.selectComponent('#detail-drawer'); if (drawer) drawer.dismiss(); this.setData({ detailOpen: false }); this.updateBar(); },
  onDrawerLeave() { const drawer=this.selectComponent('#detail-drawer'); if (drawer) drawer.dismiss(); if(this.data.detailOpen)this.setData({detailOpen:false}); this.updateBar(); },
  onDrawerAfterLeave() { const drawer=this.selectComponent('#detail-drawer'); if(drawer&&!this.data.detailOpen)drawer.reset(); },
  onDrawerLogin() { this.closeDetail(); this.selectSection('profile'); },
  onShareAppMessage() { const drawer=this.selectComponent('#detail-drawer'), target=this.data.detailOpen && drawer && drawer.publicTarget(); return { title: target && target.title || '美美佳电竞空间', path: '/pages/main/index?section='+this.data.selected+(target ? '&detailType='+target.type+'&detailId='+target.id : '') }; },
  getMainMetrics() { return { route:this.route, pageCount:getCurrentPages().length, instances:{...this.viewInstances}, timings:this.navigationTimings.map(r=>({...r,times:{...r.times}})) }; }
});
