const { createMainView } = require('../../../utils/main-view');
const { listPage } = require('../../../utils/design-pages');
const { updateMainLayout } = require('../../../utils/main-layout');
const cardFavorites = require('../../../utils/card-favorites');
const base = listPage('plans');
const definition = {
  ...base,
  onOpenContent(event) {
    if (this.data.staleResults || this.data.loading) return;
    const { id, key } = event.currentTarget.dataset;
    const row = this.data.items.find(item => item.key === key) || this.data.items.find(item => item.id === id) || {};
    // 区域筛选后的逐图卡片：点击直接进入这张图的预览，不再进入整个方案详情；普通方案卡片仍进入方案详情。
    if (row.mediaId) return this.openInspirationImage(row);
    this.emitDetail('plans', id, row.title || '');
  },
  openInspirationImage(row) {
    const now = Date.now();
    if (!row.coverUrl || !row.mediaId || now - (this.viewerOpenedAt || 0) < 300) return;
    // 按当前筛选结果（项目列表顺序）收集已加载的全部逐图，支持在预览内左右滑动切换，无需回到列表或打开详情。
    const source = this.flow && typeof this.flow.loadedRows === 'function' ? this.flow.loadedRows() : (this.data.items || []);
    const photos = [];
    let current = -1;
    for (const item of source) {
      if (!item.mediaId || !item.coverUrl) continue;
      if (item.key === row.key) current = photos.length;
      photos.push({ id: item.mediaId, src: item.coverUrl, ...(item.detailSrc ? { detailSrc: item.detailSrc, ownerId: item.ownerId || item.planId } : {}) });
    }
    if (current < 0 || !photos.length) return;
    this.viewerOpenedAt = now;
    this.imageViewerSequence = (this.imageViewerSequence || 0) + 1;
    const viewerKey = 'inspiration-' + this.imageViewerSequence;
    this.triggerEvent('openphotos', { photos, current, viewerKey });
  },
  data: { ...base.data, ...cardFavorites.initial, mainTop: 88, safeBottom: 0, coverGeneration: 0 },
  ...cardFavorites.methods,
  onLoad() { base.onLoad.call(this); this.setData({ sceneId: '', styleId: '', areaId: '', sceneIndex: 0, styleIndex: 0, areaIndex: 0, areaOpen: false, areaName: '全部区域' }); this.coverRetries = new Map(); updateMainLayout(this); this.initCardFavorites('plans'); },
  onShow() { return this.resumeList(); },
  onHide() { base.onHide.call(this); this.clearCoverRetries(); this.hideCardFavorites(); },
  onUnload() { base.onUnload.call(this); this.clearCoverRetries(false); this.destroyCardFavorites(); },
  onResize() { updateMainLayout(this); this.resizeFlow(); },
  async reload() { const seq = this.sequence + 1; this.clearCoverRetries(); this.resetCardFavorites(); await base.reload.call(this); if (this.visible && seq === this.sequence) this.syncCardFavorites(); },
  async loadMore() { await base.loadMore.call(this); if (this.visible) this.syncCardFavorites(); },
  onSaved() { wx.navigateTo({url:'/pages/favorites/index?type=plans'}); },
  onBrowseCases() { wx.navigateTo({ url: '/pages/cases/list' }); },

  clearCoverRetries(update = true) {
    for (const timer of (this.coverRetries || new Map()).values()) clearTimeout(timer);
    this.coverRetries?.clear();
    if (!update) return;
    const patch = { coverGeneration: this.data.coverGeneration + 1 };
    this.data.items.forEach((row, i) => { if (row.coverRetrying) patch['items[' + i + '].coverRetrying'] = false; });
    this.setData(patch);
  },
  coverFromEvent(event) {
    if (!this.visible) return null;
    const { key, url, generation, attempt } = event.currentTarget.dataset;
    const index = this.data.items.findIndex(row => row.key === key), row = this.data.items[index];
    return row?.coverUrl && row.coverUrl === url && Number(generation) === this.data.coverGeneration && Number(attempt || 0) === (row.coverAttempt || 0) ? { index, row } : null;
  },
  onCoverError(event) {
    const entry = this.coverFromEvent(event);
    if (!entry || entry.row.coverFailed) return;
    const { index, row } = entry, attempt = row.coverAttempt || 0;
    const retry = attempt < 1, generation = this.data.coverGeneration;
    this.setData({ ['items[' + index + '].coverFailed']: true, ['items[' + index + '].coverRetrying']: retry });
    if (!retry) return;
    // 一次瞬时网络失败只自动重试一次，不把有地址的封面当作不存在。
    const timer = setTimeout(() => {
      if (this.coverRetries.get(row.key) !== timer) return;
      this.coverRetries.delete(row.key);
      if (!this.visible || generation !== this.data.coverGeneration) return;
      const i = this.data.items.findIndex(item => item.key === row.key), current = this.data.items[i];
      if (!current || current.coverUrl !== row.coverUrl || (current.coverAttempt || 0) !== attempt || !current.coverFailed) return;
      this.setData({ ['items[' + i + '].coverAttempt']: attempt + 1, ['items[' + i + '].coverFailed']: false, ['items[' + i + '].coverRetrying']: true });
    }, 700);
    this.coverRetries.set(row.key, timer);
  },
  onCoverLoad(event) {
    const entry = this.coverFromEvent(event);
    if (entry && !entry.row.coverFailed && entry.row.coverRetrying) this.setData({ ['items[' + entry.index + '].coverRetrying']: false });
  },
  onRetryCover(event) {
    if (!this.visible) return;
    const key = event.currentTarget.dataset.key, i = this.data.items.findIndex(row => row.key === key), row = this.data.items[i];
    if (!row?.coverUrl || !row.coverFailed) return;
    clearTimeout(this.coverRetries.get(key)); this.coverRetries.delete(key);
    this.setData({ ['items[' + i + '].coverAttempt']: (row.coverAttempt || 0) + 1, ['items[' + i + '].coverFailed']: false, ['items[' + i + '].coverRetrying']: true });
  },

};

Component(createMainView('plans', definition));
