const materials = require('../../services/materials');
const media = require('../../utils/content-media');
const favorite = require('../../utils/favorite-actions');
const {createRequestScope,cancelRequestScope} = require('../../utils/request');
Page({
  data: { ...favorite.initial, loading: true, error: '', unavailable: false, material: null, images: [], videos: [], attributes: [], labelWarning: '', videoCount: 0, mediaIndex:0, imageViewer:null, safeBottom:0 },
  ...media.methods, ...favorite.methods,
  onLoad(options) { this.sequence = 0; this.initFavorite('materials'); const w=wx.getWindowInfo(); this.setData({safeBottom:w.safeArea?Math.max(0,w.screenHeight-w.safeArea.bottom):0}); try { this.materialId = materials.checkId(options.id); } catch (_) { this.materialId = ''; this.setData({ loading: false, error: '材料编号无效' }); } },
  onShow() { this.visible = true; if (this.materialId) return this.reload(); },
  onHide() { this.visible = false; this.sequence++; this.cancelDetailRequests(); this.hideFavorite(); this.stopVideos(); this.closeImageViewer(); }, onUnload() { this.visible = false; this.sequence++; this.cancelDetailRequests(); this.destroyFavorite(); this.stopVideos(); },
  cancelDetailRequests() { cancelRequestScope(this.requestScope); this.requestScope=null; },
  async reload() {
    this.cancelDetailRequests();
    const scope=this.requestScope=createRequestScope();
    const seq = ++this.sequence; this.showFavorite(); this.stopVideos(); this.setData({ loading: true, error: '', unavailable: false, material: null, images: [], videos: [], attributes: [], labelWarning: '', videoCount: 0, mediaIndex:0, imageViewer:null });
    const current=()=>this.visible&&seq===this.sequence&&!scope.cancelled;
    try {
      const directory=materials.catalog('',scope).catch(()=>null);
      const material=await materials.detail(this.materialId,scope);
      if (!current()) return;
      const display = media.gallery(material, 'materials');
      display.images = display.images.map(media.materialPreview);
      this.setData({material,...display,loading:false});
      directory.then(value=>{
        if (!current()) return;
        const attributes=materials.attributes(material,value);
        this.setData({attributes,labelWarning:attributes.some(row=>row.labelUnavailable)?'当前分类标签暂不可用，下列行业属性按原槽位显示，未重新解释其含义':''});
      });
      this.loadFavorite();
    } catch (e) {
      if (current()) {
        this.setData({loading:false,error:e.status===404?'材料不存在或已下架':e.message||'材料加载失败',unavailable:e.status===404});
        this.cancelDetailRequests();
      }
    }
  },
  onMediaChange(event) {
    const i = event.detail.current;
    if (event.detail.source === 'touch' && this.data.images[i]) this.setData({mediaIndex:i});
  },
  onMediaStep(event) {
    const n = this.data.images.length;
    if (n > 1) this.setData({mediaIndex:(this.data.mediaIndex+Number(event.currentTarget.dataset.step)+n)%n});
  },
  onPreview(event) {
    if (!this.visible) return;
    const current = this.data.images.findIndex(file => file.id === event.currentTarget.dataset.id);
    if (current < 0) return;
    this.stopVideos();
    this.setData({imageViewer:{photos:this.data.images.map(media.viewerPhoto),current}});
  },
  closeImageViewer() { if(this.data.imageViewer)this.setData({imageViewer:null}); },
  onImageError(event) {
    if (!this.visible) return;
    const i = this.data.images.findIndex(file => file.id === event.currentTarget.dataset.id);
    const image = this.data.images[i];
    if (!image) return;
    if (image.previewUrl && !image.usingOriginal) this.setData({['images['+i+'].usingOriginal']:true});
    else this.setData({['images['+i+'].failed']:true});
  },
  onRetryImage(event) {
    const i = this.data.images.findIndex(file => file.id === event.currentTarget.dataset.id);
    if (i >= 0) this.setData({['images['+i+'].failed']:false,['images['+i+'].usingOriginal']:false});
  },
  onRetry() { if (this.materialId) return this.reload(); }
});
