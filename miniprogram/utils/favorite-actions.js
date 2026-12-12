const session = require('./session');
const favorites = require('../services/favorites');
const initial = { favoriteLoggedIn: false, favoriteBusy: false, favoriteKnown: null, favoriteLabel: '登录后收藏', favoriteMessage: '', favoriteError: '', favoriteRequestId: '' };
const token = () => session.getSession()?.token || '';
const methods = {
  initFavorite(type) {
    this.favoriteType = type; this.favoriteSequence = 0; this.favoriteToken = token();
    this.favoriteUnsubscribe = session.subscribe(() => {
      const next = token();
      if (next === this.favoriteToken) return;
      this.favoriteToken = next;
      this.favoriteSequence++;
      if (this.visible) {
        this.resetFavorite();
        this.loadFavorite();
      }
    });
  },
  resetFavorite() {
    this.favoriteToken = token();
    this.setData({ ...initial, favoriteLoggedIn: !!this.favoriteToken, favoriteLabel: this.favoriteToken ? '确认收藏状态' : '登录后收藏' });
  },
  showFavorite() { this.favoriteSequence++; this.resetFavorite(); },
  hideFavorite() { this.favoriteSequence++; },
  destroyFavorite() { this.favoriteSequence++; if (this.favoriteUnsubscribe) this.favoriteUnsubscribe(); },
  favoriteId() { return (this.data.material || this.data.content)?.id; },
  async loadFavorite() {
    const id = this.favoriteId(), saved = token();
    if (!this.visible || !saved || !id || this.data.favoriteBusy) return;
    const seq = ++this.favoriteSequence;
    const current = () => this.visible && seq === this.favoriteSequence && token() === saved && this.favoriteId() === id;
    this.setData({ favoriteBusy: true, favoriteLabel: '正在确认收藏状态…', favoriteError: '', favoriteRequestId: '', favoriteMessage: '' });
    try {
      const known = await favorites.status(this.favoriteType, id);
      if (current()) this.setData({ favoriteKnown: known, favoriteLabel: known ? '取消收藏' : '加入收藏' });
    } catch (e) {
      if (current()) this.setData({ favoriteKnown: null, favoriteLabel: '重试确认收藏状态', favoriteError: e.message || '收藏状态暂未确认', favoriteRequestId: e.requestId || '' });
    } finally { if (current()) this.setData({ favoriteBusy: false }); }
  },
  async onFavorite() {
    if (!this.visible || this.data.favoriteBusy) return;
    const saved = token();
    if (!saved) { this.setData({ favoriteError: '请先登录后收藏' }); wx.navigateTo({ url: '/pages/profile/index' }); return; }
    const id = this.favoriteId();
    if (!id) return;
    if (this.data.favoriteKnown === null) return this.loadFavorite();
    const desired = !this.data.favoriteKnown;
    const seq = ++this.favoriteSequence;
    this.setData({ favoriteBusy: true, favoriteError: '', favoriteRequestId: '', favoriteMessage: '' });
    const current = () => this.visible && seq === this.favoriteSequence && token() === saved && this.favoriteId() === id;
    try {
      await favorites.set(this.favoriteType, id, desired); if (!current()) return;
      this.setData({ favoriteKnown: desired, favoriteLabel: desired ? '取消收藏' : '加入收藏', favoriteMessage: desired ? '已收藏，可在“我的收藏”查看' : '已取消收藏' });
    } catch (e) {
      if (!current()) return;
      this.setData({ favoriteKnown: null, favoriteLabel: '重新确认收藏状态', favoriteError: e.message || '收藏操作未成功', favoriteRequestId: e.requestId || '' });
    } finally { if (current()) this.setData({ favoriteBusy: false }); }
  }
};
module.exports = { initial, methods };
