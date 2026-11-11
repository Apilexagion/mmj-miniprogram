const favorites = require('../services/favorites');
const session = require('./session');
const token = () => session.getSession()?.token || '';
const initial = { favoriteMap: {}, favoriteBusyId: '', favoriteError: '' };
const methods = {
  initCardFavorites(type) {
    this.cardFavoriteType = type; this.favoriteReadSequence = 0; this.favoriteIdentity = token();
    this.unsubscribeCardFavorites = session.subscribe(() => {
      const identity = token(); if (identity === this.favoriteIdentity) return;
      this.favoriteIdentity = identity; this.favoriteReadSequence++;
      this.setData({ favoriteMap: {}, favoriteBusyId: '', favoriteError: '' });
      if (this.visible && identity) this.syncCardFavorites();
    });
  },
  hideCardFavorites() { this.favoriteReadSequence++; this.setData({ favoriteBusyId: '' }); },
  destroyCardFavorites() { this.favoriteReadSequence++; if (this.unsubscribeCardFavorites) this.unsubscribeCardFavorites(); },
  async syncCardFavorites() {
    if (this.data.favoriteBusyId) return;
    const identity = token(), seq = ++this.favoriteReadSequence, rows = this.data.items || [], wanted = new Set(rows.map(row => row.id));
    this.favoriteIdentity = identity;
    if (!identity || !rows.length) { this.setData({ favoriteMap: {} }); return; }
    const current = () => this.visible && seq === this.favoriteReadSequence && token() === identity;
    const found = new Set(); let complete = false;
    try {
      // 只读本人收藏用于卡片状态，绝不作为公开排行。未查全的状态保持未知。
      for (let page = 1; page <= 3; page++) {
        const result = await favorites.list({ type: this.cardFavoriteType, page }); if (!current()) return;
        for (const row of result.items) if (row.available && wanted.has(row.id)) found.add(row.id);
        complete = page * result.pageSize >= result.total;
        if (complete || found.size === wanted.size) break;
      }
      if (current()) { const map = {}; for (const row of rows) { if (found.has(row.id)) map[row.id] = true; else if (complete) map[row.id] = false; } this.setData({ favoriteMap: map }); }
    } catch (_) { if (current()) this.setData({ favoriteError: '收藏状态暂未加载，可稍后重试' }); }
  },
  async onCardFavorite(event) {
    const id = event.currentTarget.dataset.id, row = (this.data.items || []).find(item => item.id === id);
    if (!row || this.data.favoriteBusyId) return;
    const identity = token(); if (!identity) { if (this.emitSection) this.emitSection('profile'); else require('./main-link').openMain('profile'); return; }
    const desired = this.data.favoriteMap[id] !== true, seq = ++this.favoriteReadSequence;
    this.setData({ favoriteBusyId: id, favoriteError: '' });
    try {
      await favorites.set(this.cardFavoriteType, id, desired);
      if (this.visible && token() === identity && seq === this.favoriteReadSequence) this.setData({ favoriteMap: { ...this.data.favoriteMap, [id]: desired } });
    } catch (e) { if (this.visible && token() === identity && seq === this.favoriteReadSequence) this.setData({ favoriteError: e.message || '收藏操作未完成，请重试' }); }
    finally { if (this.visible && token() === identity && seq === this.favoriteReadSequence) this.setData({ favoriteBusyId: '' }); }
  }
};
module.exports = { initial, methods };
