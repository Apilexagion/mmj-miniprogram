const materials = require('../../services/materials');
const media = require('../../utils/content-media');
const favorite = require('../../utils/favorite-actions');
Page({
  data: { ...favorite.initial, loading: true, error: '', unavailable: false, material: null, images: [], videos: [], attributes: [], labelWarning: '', videoCount: 0 },
  ...media.methods, ...favorite.methods,
  onLoad(options) { this.sequence = 0; this.initFavorite('materials'); try { this.materialId = materials.checkId(options.id); } catch (_) { this.materialId = ''; this.setData({ loading: false, error: '材料编号无效' }); } },
  onShow() { this.visible = true; this.showFavorite(); if (this.materialId) return this.reload(); },
  onHide() { this.visible = false; this.sequence++; this.hideFavorite(); this.stopVideos(); }, onUnload() { this.visible = false; this.sequence++; this.destroyFavorite(); this.stopVideos(); },
  async reload() {
    const seq = ++this.sequence; this.stopVideos(); this.setData({ loading: true, error: '', unavailable: false, material: null, images: [], videos: [], attributes: [], labelWarning: '', videoCount: 0 });
    try {
      const [material, directory] = await Promise.all([materials.detail(this.materialId), materials.catalog().catch(() => null)]);
      if (!this.visible || seq !== this.sequence) return;
      const display = media.gallery(material, 'materials');
      const attributes = materials.attributes(material, directory);
      this.setData({ material, ...display, attributes, labelWarning: attributes.some(row => row.labelUnavailable) ? '当前分类标签暂不可用，下列行业属性按原槽位显示，未重新解释其含义' : '' });
    } catch (e) { if (this.visible && seq === this.sequence) this.setData({ error: e.status === 404 ? '材料不存在或已下架' : e.message || '材料加载失败', unavailable: e.status === 404 }); }
    finally { if (this.visible && seq === this.sequence) this.setData({ loading: false }); }
  },
  onRetry() { if (this.materialId) return this.reload(); }
});
