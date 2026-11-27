const designs = require('../services/designs');
const media = require('./content-media');
const favorite = require('./favorite-actions');
const { detailError } = require('./detail-error');
const contentRefresh = require('./content-refresh');
const all = name => ({ id: '', name });
// 仅方案和案例两组原生页面复用加载与筛选逻辑，不动态生成路由或页面布局。
function listPage(type) {
  if (!['plans', 'cases'].includes(type)) throw new Error('内容类型无效');
  return {
    data: { keywordInput: '', q: '', sceneId: '', styleId: '', tagId: '', scenes: [all('全部场景')], styles: [all('全部风格')], tags: [all('全部标签')], sceneIndex: 0, styleIndex: 0, tagIndex: 0, items: [], windowFull:false, loading: false, loadingMore: false, catalogBusy: false, page: 0, total: 0, hasMore: false, error: '', requestId: '' },
    onLoad() { this.sequence = 0; },
    onShow() { this.visible = true; return this.reload(); },
    onHide() { this.visible = false; this.sequence++; }, onUnload() { this.visible = false; this.sequence++; },
    query(page) { const q = { page }; for (const key of ['q', 'sceneId', 'styleId']) if (this.data[key]) q[key] = this.data[key]; if (this.data.tagId) q.tagIds = [this.data.tagId]; return q; },
    async reload() {
      this.nextWindow=false;const seq = ++this.sequence;
      this.setData({ loading: true, loadingMore: false, catalogBusy: true, page: 0, total: 0, hasMore: false, items: [], windowFull:false, error: '', requestId: '' });
      try {
        const directory = await designs.catalog(type);
        if (!this.visible || seq !== this.sequence) return;
        const update = { catalogBusy: false, scenes: [all('全部场景'), ...directory.scenes], styles: [all('全部风格'), ...directory.styles], tags: [all('全部标签'), ...directory.tags] };
        for (const [key, options] of [['scene', update.scenes], ['style', update.styles], ['tag', update.tags]]) { const index = Math.max(0, options.findIndex(row => row.id === this.data[key + 'Id'])); update[key + 'Index'] = index; update[key + 'Id'] = options[index].id; }
        this.setData(update);
        const result = await designs.list(type, this.query(1));
        if (!this.visible || seq !== this.sequence) return;
        if (!result.items.length && result.total > 0) throw new Error('内容列表发生变化，请刷新后重试');
        const seen = new Set(); this.setData({ items: result.items.filter(row => !seen.has(row.id) && seen.add(row.id)), page: 1, total: result.total, hasMore: result.pageSize < result.total, requestId: result.requestId });
      } catch (e) { if (this.visible && seq === this.sequence) this.setData({ error: e.message || '内容加载失败', requestId: e.requestId || '' }); }
      finally { if (this.visible && seq === this.sequence) { this.setData({ loading: false, catalogBusy: false }); wx.stopPullDownRefresh(); } }
    },
    async loadMore() {
      if (!this.visible || this.data.loading || this.data.loadingMore || !this.data.hasMore || this.data.windowFull&&!this.nextWindow) return;
      const seq = this.sequence, page = this.data.page + 1; this.setData({ loadingMore: true, error: '' });
      try {
        const result = await designs.list(type, this.query(page)); if (!this.visible || seq !== this.sequence) return;
        if (!result.items.length && (page - 1) * result.pageSize < result.total) throw new Error('内容列表发生变化，请刷新后重试');
        const seen = new Set(this.nextWindow?[]:this.data.items.map(row => row.id)), update = { page, total: result.total, hasMore: page * result.pageSize < result.total, requestId: result.requestId };
        const rows = result.items.filter(row => !seen.has(row.id) && seen.add(row.id));update.windowFull=!this.nextWindow&&this.data.items.length+rows.length>=200; if(this.nextWindow){update.items=rows;if(this.resetCardFavorites)this.resetCardFavorites();if(this.scrollToTop)this.scrollToTop();this.nextWindow=false;}else rows.forEach((row, index) => { update['items[' + (this.data.items.length + index) + ']'] = row; }); this.setData(update);
      } catch (e) { if (this.visible && seq === this.sequence) this.setData({ error: e.message || '加载失败', requestId: e.requestId || '' }); }
      finally { if (this.visible && seq === this.sequence) this.setData({ loadingMore: false }); }
    },
    async onNextWindow(){if(this.data.loadingMore||!this.data.windowFull)return;this.nextWindow=true;return this.loadMore();},
    onFilterChange(event) {
      const key = event.currentTarget.dataset.kind, raw = event.detail.value;
      if (!['scene', 'style', 'tag'].includes(key) || this.data.catalogBusy || !/^\d+$/.test(String(raw))) return;
      const options = this.data[{ scene: 'scenes', style: 'styles', tag: 'tags' }[key]], row = options[Number(raw)]; if (!row) return;
      this.setData({ [key + 'Id']: row.id }); return this.reload();
    },
    onKeywordInput(event) { this.setData({ keywordInput: event.detail.value }); },
    onSearch() { const q = this.data.keywordInput.trim(); if ([...q].length > 100) { this.setData({ error: '关键词最多100个字符' }); return; } this.setData({ q }); return this.reload(); },
    onClear() { this.setData({ keywordInput: '', q: '', sceneId: '', styleId: '', tagId: '' }); return this.reload(); },
    onPullDownRefresh() { return this.reload(); }, onReachBottom() { return this.loadMore(); }, onRetry() { return this.data.page && this.data.hasMore ? this.loadMore() : this.reload(); },
    onOpenContent(event) { const id = event.currentTarget.dataset.id; try { designs.checkId(id); wx.navigateTo({ url: '/pages/' + type + '/detail?id=' + encodeURIComponent(id) }); } catch (_) {} },
    onCoverError(event) { if (!this.visible) return; const index = this.data.items.findIndex(row => row.id === event.currentTarget.dataset.id); if (index >= 0) this.setData({ ['items[' + index + '].coverFailed']: true }); }
  };
}
function detailPage(type) {
  if (!['plans', 'cases'].includes(type)) throw new Error('内容类型无效');
  return {
    data: { ...favorite.initial, loading: true, error: '', unavailable: false, errorDiagnostic: '', content: null, images: [], videos: [], materials: [], labels: [], scenes: [], styles: [] },
    ...media.methods, ...favorite.methods,
    onLoad(options) { this.sequence = 0; this.initFavorite(type); try { this.contentId = designs.checkId(options.id); } catch (_) { this.contentId = ''; this.setData({ loading: false, error: '内容编号无效' }); } },
    onShow() { this.visible = true; if (this.contentId) return this.reload(); },
    onHide() { this.visible = false; this.sequence++; this.hideFavorite(); this.stopVideos(); }, onUnload() { this.visible = false; this.sequence++; this.destroyFavorite(); this.stopVideos(); },
    async reload() {
      this.nextWindow=false;const seq = ++this.sequence; this.showFavorite(); this.stopVideos(); this.setData({ loading: true, error: '', unavailable: false, errorDiagnostic: '', content: null, images: [], videos: [], materials: [], labels: [], scenes: [], styles: [] });
      try {
        const content = await designs.detail(type, this.contentId); if (!this.visible || seq !== this.sequence) return;
        this.setData({ content: { id: content.id, title: content.title, description: content.description }, images: content.images, videos: content.videos, materials: type === 'plans' ? content.materials : [], labels: content.tags.filter(row => row.kind === 'label'), scenes: content.tags.filter(row => row.kind === 'scene'), styles: content.tags.filter(row => row.kind === 'style') });
        this.loadFavorite();
      } catch (e) { if (this.visible && seq === this.sequence) this.setData(detailError(e,type,this.contentId)); }
      finally { if (this.visible && seq === this.sequence) { this.setData({ loading: false }); wx.stopPullDownRefresh(); } }
    },
    onReturnDirectory() { if (this.visible && this.data.unavailable) contentRefresh.returnToDirectory(type); },
    onRetry() { if (this.contentId) return this.reload(); }, onPullDownRefresh() { if (this.contentId) return this.reload(); wx.stopPullDownRefresh(); },
    onOpenMaterial(event) { const id = event.currentTarget.dataset.id; if (type !== 'plans' || !this.data.materials.some(row => row.materialId === id)) return; try { designs.checkId(id); wx.navigateTo({ url: '/pages/materials/detail?id=' + encodeURIComponent(id) }); } catch (_) {} },
    onMaterialCoverError(event) { if (!this.visible) return; const index = this.data.materials.findIndex(row => row.materialId === event.currentTarget.dataset.id); if (index >= 0) this.setData({ ['materials[' + index + '].coverFailed']: true }); }
  };
}
module.exports = { listPage, detailPage };
