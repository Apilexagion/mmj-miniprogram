const { createMainView } = require('../../../utils/main-view');
const { listPage } = require('../../../utils/design-pages');
const { updateMainLayout } = require('../../../utils/main-layout');
const cardFavorites = require('../../../utils/card-favorites');
const base = listPage('plans');
const definition = {
  ...base,
  onOpenContent(event) { const id = event.currentTarget.dataset.id; this.emitDetail('plans', id, (this.data.items.find(row => row.id === id) || {}).title || ''); },
  data: { ...base.data, ...cardFavorites.initial, mainTop: 88, safeBottom: 0,  },
  ...cardFavorites.methods,
  onLoad() { base.onLoad.call(this); updateMainLayout(this); this.initCardFavorites('plans'); },
  onShow() { this.visible = true; return this.reload(); },
  onHide() { base.onHide.call(this); this.hideCardFavorites(); },
  onUnload() { base.onUnload.call(this); this.destroyCardFavorites(); },
  onResize() { updateMainLayout(this); },
  async reload() { const seq = this.sequence + 1; this.favoriteReadSequence++; this.setData({ favoriteMap: {}, favoriteBusyId: '', favoriteError: '' }); await base.reload.call(this); if (this.visible && seq === this.sequence) this.syncCardFavorites(); },
  async loadMore() { await base.loadMore.call(this); if (this.visible) this.syncCardFavorites(); },
  onSceneTap(event) { const id = event.currentTarget.dataset.id; if (this.data.catalogBusy) return; const index = this.data.scenes.findIndex(row => row.id === id); if (index < 0) return; this.setData({ sceneId: id, sceneIndex: index }); return this.reload(); },
  onStyleTap(event) { const id = event.currentTarget.dataset.id; if (this.data.catalogBusy) return; const index = this.data.styles.findIndex(row => row.id === id); if (index < 0) return; this.setData({ styleId: id, styleIndex: index }); return this.reload(); },
  onBrowseCases() { wx.navigateTo({ url: '/pages/cases/list' }); },

};

Component(createMainView('plans', definition));
