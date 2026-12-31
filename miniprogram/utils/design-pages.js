const designs = require('../services/designs');
const media = require('./content-media');
const favorite = require('./favorite-actions');
const { detailError } = require('./detail-error');
const contentRefresh = require('./content-refresh');
const designAccess = require('./design-access');
const all = name => ({ id: '', name });
// 仅方案和案例两组原生页面复用加载与筛选逻辑，不动态生成路由或页面布局。
function listPage(type) {
  if (!['plans', 'cases'].includes(type)) throw new Error('内容类型无效');
  return {
    data: { keywordInput: '', q: '', sceneId: '', styleId: '', tagId: '', areaId: '', areaOpen: false, areaName: '全部区域', scenes: [all('全部场景')], styles: [all('全部风格')], tags: [all('全部标签')], areas: [all('全部区域')], sceneIndex: 0, styleIndex: 0, tagIndex: 0, areaIndex: 0, items: [], loading: false, loadingMore: false, catalogBusy: false, page: 0, total: 0, hasMore: false, error: '', requestId: '' },
    onLoad() {
      if (type === 'plans') {
        if (designAccess.loginRequired('plans')) { wx.reLaunch({ url: designAccess.loginUrl('plansList', require('./session').consumeExpired() ? 'expired' : '') }); return; }
        if (!designAccess.canViewDesigns()) { wx.reLaunch({ url: '/pages/main/index?section=materials' }); return; }
      }
      this.sequence = 0; require('./main-layout').updateMainLayout(this);
    },
    onResize() { require('./main-layout').updateMainLayout(this); this.resizeFlow(); },
    onShow() { this.visible = true; if (this.interruptedRead) return this.resumeList(); if(this.data.page && Date.now() - (this.listLoadedAt || 0) < 300000 && this.listRevision === contentRefresh.version(type)) return; this.listRevision = contentRefresh.version(type); return this.reload(); },
    onHide() { this.visible = false; this.cancelListRead(); this.sequence++; }, onUnload() { this.visible = false; this.cancelListRead(); this.sequence++; },
    query(page, data = this.data) { const q = { page }; for (const key of ['q', 'sceneId', 'styleId', 'areaId']) if (data[key]) q[key] = data[key]; if (data.tagId) q.tagIds = [data.tagId]; return q; },
    ...require('./catalog-list').catalogList({
      async catalog(snapshot, scope) {
        const directory = await designs.catalog(type, scope);
        const patch = { scenes: [all('全部场景'), ...directory.scenes], styles: [all('全部风格'), ...directory.styles], tags: [all('全部标签'), ...directory.tags], areas: [all('全部区域'), ...(directory.areas || [])] };
        for (const [key, options] of [['scene', patch.scenes], ['style', patch.styles], ['tag', patch.tags], ['area', patch.areas]]) { const index = Math.max(0, options.findIndex(row => row.id === snapshot[key + 'Id'])); patch[key + 'Index'] = index; patch[key + 'Id'] = options[index].id; }
        patch.areaName = (patch.areas[patch.areaIndex] || patch.areas[0]).name;
        return { directory, patch };
      },
      list: (query, scope) => designs.list(type, query, scope), card: row => row
    }),
    onFilterChange(event) {
      const key = event.currentTarget.dataset.kind, raw = event.detail.value;
      if (!['scene', 'style', 'tag'].includes(key) || !/^\d+$/.test(String(raw))) return;
      const options = this.data[{ scene: 'scenes', style: 'styles', tag: 'tags' }[key]], row = options[Number(raw)]; if (!row) return;
      this.setData({ [key + 'Id']: row.id }); return this.reload();
    },
    onAreaToggle() { this.setData({ areaOpen: !this.data.areaOpen }); },
    onAreaTap(event) {
      const id = String(event.currentTarget.dataset.id || '');
      if (id === this.data.areaId) { this.setData({ areaOpen: false }); return; }
      const row = (this.data.areas || []).find(item => item.id === id);
      this.setData({ areaId: id, areaName: row ? row.name : '全部区域', areaOpen: false });
      return this.reload();
    },
    onKeywordInput(event) { this.setData({ keywordInput: event.detail.value }); },
    onSearch() { const q = this.data.keywordInput.trim(); if ([...q].length > 100) { this.setData({ error: '关键词最多100个字符' }); return; } this.setData({ q }); return this.reload(); },
    onClear() { this.setData({ keywordInput: '', q: '', sceneId: '', styleId: '', tagId: '', areaId: '', areaName: '全部区域', areaOpen: false }); return this.reload(); },
    onPullDownRefresh() { return this.reload(); }, onReachBottom() { return this.loadMore(); },
    onOpenContent(event) { if(this.data.staleResults || this.data.loading)return; const id = event.currentTarget.dataset.id; if (type === 'plans') { if (designAccess.loginRequired('plans')) { wx.reLaunch({ url: designAccess.loginUrl('planDetail:' + String(id || '')) }); return; } if (!designAccess.canViewDesigns()) return; } try { designs.checkId(id); wx.navigateTo({ url: '/pages/' + type + '/detail?id=' + encodeURIComponent(id) }); } catch (_) {} },
    onCoverError(event) { if (!this.visible) return; const index = this.data.items.findIndex(row => row.id === event.currentTarget.dataset.id); if (index >= 0) this.setData({ ['items[' + index + '].coverFailed']: true }); }
  };
}
function detailPage(type) {
  if (!['plans', 'cases'].includes(type)) throw new Error('内容类型无效');
  return {
    data: { ...favorite.initial, loading: true, error: '', unavailable: false, errorDiagnostic: '', content: null, images: [], videos: [], materials: [], labels: [], scenes: [], styles: [], area: '', address: '' },
    ...media.methods, ...favorite.methods,
    onLoad(options) {
      if (type === 'plans') {
        if (designAccess.loginRequired('plans')) { wx.reLaunch({ url: designAccess.loginUrl('planDetail:' + String(options.id || ''), require('./session').consumeExpired() ? 'expired' : '') }); return; }
        if (!designAccess.canViewDesigns()) { wx.reLaunch({ url: '/pages/main/index?section=materials' }); return; }
      }
      this.sequence = 0; this.initFavorite(type); try { this.contentId = designs.checkId(options.id); } catch (_) { this.contentId = ''; this.setData({ loading: false, unavailable:true, error: '内容编号无效' }); }
    },
    onShow() { this.visible = true; if (this.contentId) return this.reload(); },
    onHide() { this.visible = false; this.sequence++; this.hideFavorite(); this.stopVideos(); }, onUnload() { this.visible = false; this.sequence++; this.destroyFavorite(); this.stopVideos(); },
    async reload() {
      this.nextWindow=false;const seq = ++this.sequence; this.showFavorite(); this.stopVideos(); this.setData({ loading: true, error: '', unavailable: false, errorDiagnostic: '', content: null, images: [], videos: [], materials: [], labels: [], scenes: [], styles: [], area: '', address: '' });
      try {
        const content = await designs.detail(type, this.contentId); if (!this.visible || seq !== this.sequence) return;
        this.setData({ content: { id: content.id, title: content.title, description: content.description, area: content.area, address: content.address }, images: content.images, videos: content.videos, materials: type === 'plans' ? content.materials : [], labels: content.tags.filter(row => row.kind === 'label'), scenes: content.tags.filter(row => row.kind === 'scene'), styles: content.tags.filter(row => row.kind === 'style'), area: content.area, address: content.address });
        this.loadFavorite();
      } catch (e) {
        if (this.visible && seq === this.sequence) {
          if (require('./session').consumeExpired()) { wx.reLaunch({ url: designAccess.loginUrl(type === 'plans' ? 'planDetail:' + this.contentId : 'caseDetail:' + this.contentId, 'expired') }); return; }
          this.setData(detailError(e,type,this.contentId));
        }
      }
      finally { if (this.visible && seq === this.sequence) { this.setData({ loading: false }); wx.stopPullDownRefresh(); } }
    },
    onShareAppMessage(){return this.data.content&&!this.data.unavailable&&!this.data.error&&(type!=='plans'||designAccess.canViewDesigns())?{title:this.data.content.title,path:'/pages/'+type+'/detail?id='+encodeURIComponent(this.contentId)}:{title:'美美佳电竞空间',path:'/pages/main/index?section='+designAccess.allowedSection('plans')};},
    onReturnDirectory() { if (this.visible && this.data.unavailable) contentRefresh.returnToDirectory(type); },
    onRetry() { if (this.contentId) return this.reload(); }, onPullDownRefresh() { if (this.contentId) return this.reload(); wx.stopPullDownRefresh(); },
    onOpenMaterial(event) { const id = event.currentTarget.dataset.id; if (type !== 'plans' || !this.data.materials.some(row => row.materialId === id)) return; try { designs.checkId(id); wx.navigateTo({ url: '/pages/materials/detail?id=' + encodeURIComponent(id) }); } catch (_) {} },
    onMaterialCoverError(event) { if (!this.visible) return; const index = this.data.materials.findIndex(row => row.materialId === event.currentTarget.dataset.id); if (index >= 0) this.setData({ ['materials[' + index + '].coverFailed']: true }); }
  };
}
module.exports = { listPage, detailPage };
