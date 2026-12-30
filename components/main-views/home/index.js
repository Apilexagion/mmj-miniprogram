const cardFavorites=require('../../../utils/card-favorites');
const { createMainView } = require('../../../utils/main-view');
const { loadHome } = require('../../../services/home');
const auth = require('../../../utils/auth');
const session = require('../../../utils/session');
const designAccess = require('../../../utils/design-access');
const { getConfig } = require('../../../config/public');
const materials = require('../../../services/materials');
const numberLabel = n => String(n).padStart(2, '0');
const definition = {
  data: {...cardFavorites.initial,modules:[],hotMaterialCover:'',hotPlanCover:'',hotMaterialVisible:true,hotPlanVisible:true,items:[], loading: true, error: '', requestId: '', banners: [], heroSlides: [], recommendations: [], spaces: [], featuredMaterials: [], categories: [], categoryLoading: true, categoryError: '', heroVideoPlaying:false, heroIndex: 0, heroIndexLabel: '01', heroCountLabel: '00', heroHeight: 404, statusBarHeight: 24, navHeight: 44, safeBottom: 0, navSolid: false, loggedIn: false, userLabel: '', authBusy: false, authError: '', development: false },
  ...cardFavorites.methods,
  onLoad() { this.initCardFavorites('materials');this.sequence = 0; this.destroyed = false; this.updateMetrics(); this.unsubscribe = session.subscribe(() => this.refreshIdentity()); },
  onShow() {
    this.visible = true; this.setData({ authBusy: !!this.authWorking }); this.refreshIdentity();
    try { const config = getConfig(); this.setData({ development: config.environment === 'development' && !config.secure }); } catch (_) {}
    this.updateNavigationColor(this.data.navSolid);
    return this.reload();
  },
  onHide() { this.pauseHeroVideos(); this.hideCardFavorites();this.visible = false; this.sequence++; this.setData({ loggedIn: false, userLabel: '', authError: '' }); },
  onUnload() {this.pauseHeroVideos();this.destroyCardFavorites(); this.visible = false; this.destroyed = true; this.sequence++; if (this.unsubscribe) this.unsubscribe(); },
  updateMetrics() {
    try {
      const info = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const width = info.windowWidth || 375, statusBarHeight = info.statusBarHeight || 0;
      const menu = typeof wx.getMenuButtonBoundingClientRect === 'function' ? wx.getMenuButtonBoundingClientRect() : null;
      const navHeight = menu && menu.height > 0 && menu.top >= statusBarHeight ? Math.max(44, (menu.top - statusBarHeight) * 2 + menu.height) : 44;
      const safeBottom = info.safeArea && info.screenHeight ? Math.max(0, info.screenHeight - info.safeArea.bottom) : 0;
      const v=require('../../../utils/viewport').viewport(info);
      this.setData({safeLeft:v.safeLeft,safeRight:v.safeRight, statusBarHeight, navHeight, safeBottom, heroHeight: Math.max(Math.min(info.windowHeight * .72, width * 1.03), statusBarHeight + navHeight + 230) });
    } catch (_) {} // 保留可用布局，不因设备信息失败阻断真实首页请求。
  },
  onResize() { this.updateMetrics(); },
  updateNavigationColor(solid) { try { wx.setNavigationBarColor({ frontColor: solid ? '#000000' : '#ffffff', backgroundColor: solid ? '#FBFAF8' : '#9D968A' }); } catch (_) {} },
  onPageScroll(event) {
    const solid = event.scrollTop > this.data.heroHeight - this.data.statusBarHeight - this.data.navHeight;
    if (solid !== this.data.navSolid) { this.setData({ navSolid: solid }); this.updateNavigationColor(solid); }
  },
  refreshIdentity() {
    if (!this.visible) { this.setData({ loggedIn: false, userLabel: '', authError: '' }); return; }
    const saved = session.getSession();
    this.setData({ loggedIn: Boolean(saved), userLabel: saved ? (saved.verified ? '已登录' : '会话待校验') + (saved.user.displayName ? ' · ' + saved.user.displayName : '') : '游客可浏览公开内容' });
  },
  async reload() {
    this.pauseHeroVideos();
    this.resetCardFavorites();
    const seq = ++this.sequence;
    const cached=this.data.heroSlides.length||this.data.items.length||this.data.categories.length;this.setData(cached?{loading:false,error:'',categoryLoading:true,categoryError:''}:{ loading: true, error: '', banners: [], heroSlides: [], recommendations: [], spaces: [], featuredMaterials: [], items: [], categories: [], categoryLoading: true, categoryError: '', heroIndex: 0, heroIndexLabel: '01', heroCountLabel: '00', requestId: '' });
    const categoryRequest = materials.catalog().then(directory => {
      if (this.visible && seq === this.sequence) {this.setData({ categories: directory.categories.slice(0, 4).map((row, index) => ({ id: row.id, name: row.name, tone: index % 4,image:'',catalogIndex:index })) });this.applyModuleCovers();}
    }).catch(e => {
      if (this.visible && seq === this.sequence) this.setData({ categoryError: e.message || '分类加载失败' });
    }).finally(() => { if (this.visible && seq === this.sequence) this.setData({ categoryLoading: false }); });
    try {
      const result = await loadHome();
      if (this.visible && seq === this.sequence) {
        const rows = result.data.recommendations.map((row, sourceIndex) => ({ ...row, sourceIndex }));
        const canView = designAccess.canViewDesigns();
        const heroSlides = result.data.banners.map(row => ({...row,lines:[row.title],cta:row.hideButton||row.jumpType==='none'?'':row.jumpType==='materials'?'去选材':row.jumpType==='plans'?'浏览灵感':row.jumpType==='home'?'返回首页':'查看详情'}));
        this.setData({ ...result.data, heroSlides, spaces: rows.filter(row => row.type === 'cases' || canView && row.type === 'plans'), featuredMaterials: rows.filter(row => row.type === 'materials'),items:rows.filter(row=>row.type==='materials').map(row=>({id:row.targetId})), heroCountLabel: numberLabel(heroSlides.length), requestId: result.requestId });this.syncCardFavorites();this.applyModuleCovers();
      }
    } catch (e) { if (this.visible && seq === this.sequence) this.setData({ error: e.message || '首页加载失败', requestId: e.requestId || '' }); }
    finally { await categoryRequest; if (this.visible && seq === this.sequence) { this.setData({ loading: false }); wx.stopPullDownRefresh(); } }
  },
  applyModuleCovers(){const map=Object.fromEntries((this.data.modules||[]).map(m=>[m.moduleKey,m]));this.setData({hotMaterialCover:map.hot_materials?.image||'',hotPlanCover:map.hot_plans?.image||'',hotMaterialVisible:map.hot_materials?.enabled!==false,hotPlanVisible:designAccess.canViewDesigns()&&map.hot_plans?.enabled!==false,categories:this.data.categories.map(c=>({...c,image:map['category:'+c.id]?.image||'',hidden:map['category:'+c.id]?.enabled===false,homeSort:map['category:'+c.id]?.sortOrder??c.catalogIndex*10})).sort((a,b)=>a.homeSort-b.homeSort||a.catalogIndex-b.catalogIndex)});},
  onModuleImageError(event){const key=event.currentTarget.dataset.key;if(key==='hot_materials')this.setData({hotMaterialCover:''});else if(key==='hot_plans')this.setData({hotPlanCover:''});else{const i=this.data.categories.findIndex(c=>c.id===key);if(i>=0)this.setData({['categories['+i+'].image']:''});}},
  onPullDownRefresh() { return this.reload(); },
  onRetry() { return this.reload(); },
  onImageError(event) {
    if (!this.visible) return;
    const { list, index } = event.currentTarget.dataset;
    if (list === 'heroSlides' && Number.isInteger(index) && index >= 0 && index < this.data.heroSlides.length) {
      const update = { ['heroSlides[' + index + '].imageFailed']: true };
      update['banners[' + index + '].imageFailed'] = true;
      this.setData(update); return;
    }
    if (['banners', 'recommendations'].includes(list) && Number.isInteger(index) && index >= 0 && index < this.data[list].length) {
      const update = { [list + '[' + index + '].imageFailed']: true };
      if (list === 'recommendations') for (const name of ['spaces', 'featuredMaterials']) this.data[name].forEach((row, i) => { if (row.sourceIndex === index) update[name + '[' + i + '].imageFailed'] = true; });
      this.setData(update);
    }
  },
  pauseHeroVideos(){for(const row of this.data.heroSlides||[])if(row.mediaKind==='video'){try{wx.createVideoContext('hero-video-'+row.id,this).pause();}catch(_){}}if(this.viewReady)this.setData({heroVideoPlaying:false});},
  onHeroVideoSurfaceTap(){}, // 视频原生控件的触摸不触发整张轮播跳转；跳转使用独立按钮。
  onHeroVideoPlay(){this.setData({heroVideoPlaying:true});},
  onHeroVideoPause(){this.setData({heroVideoPlaying:false});},
  onHeroVideoError(e){const i=Number(e.currentTarget.dataset.index);if(Number.isInteger(i)&&this.data.heroSlides[i])this.setData({['heroSlides['+i+'].mediaFailed']:true,heroVideoPlaying:false});},
  onHeroChange(event) { this.setHeroIndex(event.detail.current); },
  setHeroIndex(index) { this.pauseHeroVideos(); if (Number.isInteger(index) && index >= 0 && index < this.data.heroSlides.length) this.setData({ heroIndex: index, heroIndexLabel: numberLabel(index + 1) }); },
  onHeroStep(event) { const step = Number(event.currentTarget.dataset.step), count = this.data.heroSlides.length; if (count && (step === -1 || step === 1)) this.setHeroIndex((this.data.heroIndex + step + count) % count); },
  onHeroDot(event) { this.setHeroIndex(Number(event.currentTarget.dataset.index)); },
  onHeroOpen(event) {
    const row = this.data.heroSlides[Number(event.currentTarget.dataset.index)];
    if (!row) return;
    const jump=row.jumpType;
    if(jump==='none')return;
    if(['home','materials','plans'].includes(jump)){if(jump==='home')this.scrollToTop();else this.emitSection(jump);return;}
    if (jump === 'plan' && !designAccess.canViewDesigns()) return;
    const type={material:'materials',plan:'plans',case:'cases'}[jump];
    if(type)return this.onOpenRecommendation({currentTarget:{dataset:{type,id:row.targetId}}});
  },
  onCategory(event) { const id = event.currentTarget.dataset.id; if (this.data.categories.some(row => row.id === id)) this.emitSection('materials', { categoryId: id }); },
  onFavorites() { wx.navigateTo({ url: '/pages/favorites/index' }); },
  onHome() { wx.pageScrollTo({ scrollTop: 0, duration: 250 }); },
  async runAuth(action) {
    if (!this.visible || this.authWorking) return;
    this.authWorking = true;
    this.setData({ authBusy: true, authError: '' });
    try { await action(); } catch (e) { if (this.visible) this.setData({ authError: e.message || '登录操作未成功' }); }
    finally { this.authWorking = false; if (this.visible) this.setData({ authBusy: false }); this.refreshIdentity(); }
  },
  onLogin() { return this.runAuth(auth.login); },
  onBrowseMaterials() { this.emitSection('materials'); },
  onBrowsePlans() { if (!designAccess.canViewDesigns()) return; this.emitSection('plans'); },
  onBrowseCases() { wx.navigateTo({ url: '/pages/cases/list' }); },
  onProfile() { this.emitSection('profile'); },
  onOpenRecommendation(event) {
    const { type, id } = event.currentTarget.dataset;
    const pages = { materials: '/pages/materials/detail', plans: '/pages/plans/detail', cases: '/pages/cases/detail' };
    if (['materials','plans'].includes(type)) this.emitDetail(type,id); else if (type === 'cases' && session.validId(id)) wx.navigateTo({ url: pages.cases + '?id=' + encodeURIComponent(id) });
  },
  onLogout() { return this.runAuth(auth.logout); },
  onValidate() { return this.runAuth(auth.validate); }
};

Component(createMainView('home', definition));
