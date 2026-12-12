const { createMainView } = require('../../../utils/main-view');
const { listPage } = require('../../../utils/design-pages');
const { updateMainLayout } = require('../../../utils/main-layout');
const cardFavorites = require('../../../utils/card-favorites');
const base = listPage('plans');
const definition = {
  ...base,
  onOpenContent(event) { if(this.data.staleResults || this.data.loading)return; const id = event.currentTarget.dataset.id; this.emitDetail('plans', id, (this.data.items.find(row => row.id === id) || {}).title || ''); },
  data: { ...base.data, ...cardFavorites.initial, mainTop: 88, safeBottom: 0, coverGeneration: 0 },
  ...cardFavorites.methods,
  onLoad() { base.onLoad.call(this); this.coverRetries = new Map(); updateMainLayout(this); this.initCardFavorites('plans'); },
  onShow() { return this.resumeList(); },
  onHide() { base.onHide.call(this); this.clearCoverRetries(); this.hideCardFavorites(); },
  onUnload() { base.onUnload.call(this); this.clearCoverRetries(false); this.destroyCardFavorites(); },
  onResize() { updateMainLayout(this); this.resizeFlow(); },
  async reload() { const seq = this.sequence + 1; this.clearCoverRetries(); this.resetCardFavorites(); await base.reload.call(this); if (this.visible && seq === this.sequence) this.syncCardFavorites(); },
  async loadMore() { await base.loadMore.call(this); if (this.visible) this.syncCardFavorites(); },
  onSceneTap(event) { const id = event.currentTarget.dataset.id; const index = this.data.scenes.findIndex(row => row.id === id); if (index < 0) return; this.setData({ sceneId: id, sceneIndex: index }); return this.reload(); },
  onStyleTap(event) { const id = event.currentTarget.dataset.id; const index = this.data.styles.findIndex(row => row.id === id); if (index < 0) return; this.setData({ styleId: id, styleIndex: index }); return this.reload(); },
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
    const { id, url, generation, attempt } = event.currentTarget.dataset;
    const index = this.data.items.findIndex(row => row.id === id), row = this.data.items[index];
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
      if (this.coverRetries.get(row.id) !== timer) return;
      this.coverRetries.delete(row.id);
      if (!this.visible || generation !== this.data.coverGeneration) return;
      const i = this.data.items.findIndex(item => item.id === row.id), current = this.data.items[i];
      if (!current || current.coverUrl !== row.coverUrl || (current.coverAttempt || 0) !== attempt || !current.coverFailed) return;
      this.setData({ ['items[' + i + '].coverAttempt']: attempt + 1, ['items[' + i + '].coverFailed']: false, ['items[' + i + '].coverRetrying']: true });
    }, 700);
    this.coverRetries.set(row.id, timer);
  },
  onCoverLoad(event) {
    const entry = this.coverFromEvent(event);
    if (entry && !entry.row.coverFailed && entry.row.coverRetrying) this.setData({ ['items[' + entry.index + '].coverRetrying']: false });
  },
  onRetryCover(event) {
    if (!this.visible) return;
    const id = event.currentTarget.dataset.id, i = this.data.items.findIndex(row => row.id === id), row = this.data.items[i];
    if (!row?.coverUrl || !row.coverFailed) return;
    clearTimeout(this.coverRetries.get(id)); this.coverRetries.delete(id);
    this.setData({ ['items[' + i + '].coverAttempt']: (row.coverAttempt || 0) + 1, ['items[' + i + '].coverFailed']: false, ['items[' + i + '].coverRetrying']: true });
  },

};

Component(createMainView('plans', definition));
