const session = require('./session');
const favorites = require('../services/favorites');
const initial = { favoriteLoggedIn: false, favoriteBusy: false, favoriteKnown: null, favoriteLabel: '登录后收藏', favoriteMessage: '', favoriteError: '', favoriteRequestId: '' };
const token = () => session.getSession()?.token || '';
const methods = {
  initFavorite(type) {
    this.favoriteType = type; this.favoriteSequence = 0; this.favoriteToken = token(); this.favoriteRetry = null;
    this.favoriteUnsubscribe = session.subscribe(() => { const next = token(); if (next === this.favoriteToken) return; this.favoriteToken = next; this.favoriteSequence++; this.favoriteRetry = null; if (this.visible) this.resetFavorite(); });
  },
  resetFavorite() {
    this.favoriteToken = token(); this.favoriteRetry = null;
    this.setData({ ...initial, favoriteLoggedIn: !!this.favoriteToken, favoriteLabel: this.favoriteToken ? '加入收藏' : '登录后收藏', favoriteMessage: this.favoriteToken ? '收藏状态尚未确认；重复加入不会产生重复记录' : '请先登录后管理自己的收藏' });
  },
  showFavorite() { this.favoriteSequence++; this.resetFavorite(); },
  hideFavorite() { this.favoriteSequence++; },
  destroyFavorite() { this.favoriteSequence++; if (this.favoriteUnsubscribe) this.favoriteUnsubscribe(); },
  async onFavorite() {
    if (!this.visible || this.data.favoriteBusy) return;
    const saved = token();
    if (!saved) { this.setData({ favoriteError: '请先登录后收藏' }); wx.navigateTo({ url: '/pages/profile/index' }); return; }
    const id = (this.data.material || this.data.content)?.id;
    if (!id) return;
    const desired = this.favoriteRetry !== null ? this.favoriteRetry : this.data.favoriteKnown !== true;
    const seq = ++this.favoriteSequence;
    this.setData({ favoriteBusy: true, favoriteError: '', favoriteRequestId: '', favoriteMessage: '' });
    const current = () => this.visible && seq === this.favoriteSequence && token() === saved;
    try {
      await favorites.set(this.favoriteType, id, desired); if (!current()) return;
      this.favoriteRetry = null;
      this.setData({ favoriteKnown: desired, favoriteLabel: desired ? '取消收藏' : '加入收藏', favoriteMessage: desired ? '已收藏，可在“我的收藏”查看' : '已取消收藏' });
    } catch (e) {
      if (!current()) return;
      this.favoriteRetry = desired;
      this.setData({ favoriteKnown: null, favoriteLabel: desired ? '重试加入收藏' : '重试取消收藏', favoriteError: (e.kind === 'network' || e.code === 'INVALID_RESPONSE' ? '操作结果未确认，可明确点击重试。' : '') + (e.message || '收藏操作未成功'), favoriteRequestId: e.requestId || '' });
    } finally { if (current()) this.setData({ favoriteBusy: false }); }
  }
};
module.exports = { initial, methods };
