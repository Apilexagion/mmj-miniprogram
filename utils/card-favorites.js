const favorites = require('../services/favorites');
const session = require('./session');
const { createRequestScope, cancelRequestScope } = require('./request');
const token = () => session.getSession()?.token || '';
const initial = { favoriteMap: {}, favoriteBusyId: '', favoriteError: '', favoriteLoggedIn: false };
const methods = {
  initCardFavorites(type) {
    this.cardFavoriteType = type;
    this.favoriteIdentity = token();
    this.unsubscribeCardFavorites = session.subscribe(() => {
      const identity = token(); if (identity === this.favoriteIdentity) return;
      this.favoriteIdentity = identity;
      this.cardFavoriteAction = null;
      this.resetCardFavorites();
      this.setData({ favoriteBusyId: '', favoriteLoggedIn: !!identity });
      if (this.visible && identity) this.syncCardFavorites();
    });
    this.unsubscribeCardChanges = favorites.subscribe(({ type: changedType, id, favorited }) => {
      if (this.visible && changedType === type && this.data.items.some(row => row.id === id)) {
        this.setData({ favoriteMap: { ...this.data.favoriteMap, [id]: favorited } });
      }
    });
  },
  resetCardFavorites() {
    cancelRequestScope(this.cardFavoriteScope);
    this.cardFavoriteScope = null;
    this.setData({ favoriteMap: {}, favoriteError: '' });
  },
  hideCardFavorites() {
    this.cardFavoriteAction = null;
    this.resetCardFavorites();
    this.setData({ favoriteBusyId: '', favoriteLoggedIn: false });
  },
  destroyCardFavorites() {
    cancelRequestScope(this.cardFavoriteScope);
    this.cardFavoriteAction = null;
    this.unsubscribeCardFavorites?.();
    this.unsubscribeCardChanges?.();
  },
  async syncCardFavorites() {
    if (this.data.favoriteBusyId) return;
    cancelRequestScope(this.cardFavoriteScope);
    const identity = token();
    if (!identity || !this.visible) return;
    this.setData({ favoriteLoggedIn: true });
    const ids = [...new Set((this.data.items || []).map(row => row.id))]
      .filter(id => session.validId(id) && this.data.favoriteMap[id] === undefined);
    if (!ids.length) return;
    const scope = createRequestScope();
    this.cardFavoriteScope = scope;
    const current = () => this.visible && !scope.cancelled && token() === identity;
    let next = 0;
    let failed = false;
    this.setData({ favoriteError: '' });
    const readNext = async () => {
      while (current() && next < ids.length) {
        const id = ids[next++];
        try {
          const favorited = await favorites.status(this.cardFavoriteType, id, scope);
          if (current() && this.data.favoriteMap[id] === undefined) {
            this.setData({ favoriteMap: { ...this.data.favoriteMap, [id]: favorited } });
          }
        } catch (_) { failed = true; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, ids.length) }, readNext));
    if (current() && failed) this.setData({ favoriteError: '部分收藏状态暂未加载，点击收藏图标重试' });
    if (this.cardFavoriteScope === scope) this.cardFavoriteScope = null;
  },
  async onCardFavorite(event) {
    const id = event.currentTarget.dataset.id, row = (this.data.items || []).find(item => item.id === id);
    if (!row || this.data.favoriteBusyId) return;
    const identity = token(); if (!identity) { if (this.emitSection) this.emitSection('profile'); else require('./main-link').openMain('profile'); return; }
    const known = this.data.favoriteMap[id];
    const action = {};
    this.cardFavoriteAction = action;
    const current = () => this.visible && token() === identity && this.cardFavoriteAction === action;
    this.setData({ favoriteBusyId: id, favoriteError: '' });
    try {
      if (known === undefined) {
        const favorited = await favorites.status(this.cardFavoriteType, id);
        if (current() && this.data.favoriteMap[id] === undefined && this.data.items.some(item => item.id === id)) {
          this.setData({ favoriteMap: { ...this.data.favoriteMap, [id]: favorited } });
        }
      } else {
        await favorites.set(this.cardFavoriteType, id, !known);
      }
    } catch (e) {
      if (current()) {
        const favoriteMap = { ...this.data.favoriteMap };
        delete favoriteMap[id];
        this.setData({ favoriteMap, favoriteError: e.message || '收藏操作未完成，请重试' });
      }
    }
    finally {
      if (current()) {
        this.cardFavoriteAction = null;
        this.setData({ favoriteBusyId: '' });
        if (!this.cardFavoriteScope && !this.data.favoriteError) this.syncCardFavorites();
      }
    }
  }
};
module.exports = { initial, methods };
