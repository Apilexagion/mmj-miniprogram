const materials = require('../../services/materials');
const media = require('../../utils/content-media');
const favorite = require('../../utils/favorite-actions');
const { detailError } = require('../../utils/detail-error');
const contentRefresh = require('../../utils/content-refresh');
const {createRequestScope,cancelRequestScope} = require('../../utils/request');
Page({
  data: { ...favorite.initial, loading: true, error: '', unavailable: false, errorDiagnostic: '', material: null, images: [], videos: [], attributes: [], labelWarning: '', videoCount: 0, mediaIndex:0, imageViewer:null, safeBottom:0 },
  ...media.methods, ...favorite.methods,
  onLoad(options) { this.sequence = 0; this.initFavorite('materials'); const w=wx.getWindowInfo(); this.setData({safeBottom:w.safeArea?Math.max(0,w.screenHeight-w.safeArea.bottom):0}); try { this.materialId = materials.checkId(options.id); } catch (_) { this.materialId = ''; this.setData({ loading: false, unavailable:true, error: '材料编号无效' }); } },
  onShow() { this.visible = true; if (this.materialId) return this.reload(); },
  onHide() { this.visible = false; this.sequence++; this.cancelDetailRequests(); this.hideFavorite(); this.stopVideos(); this.closeImageViewer(); }, onUnload() { this.visible = false; this.sequence++; this.cancelDetailRequests(); this.destroyFavorite(); this.stopVideos(); },
  cancelDetailRequests() { cancelRequestScope(this.requestScope); this.requestScope=null; },
  async reload() {
    this.cancelDetailRequests();
    const scope=this.requestScope=createRequestScope();
    const seq = ++this.sequence; this.showFavorite(); this.stopVideos(); this.setData({ loading: true, error: '', unavailable: false, errorDiagnostic: '', material: null, images: [], videos: [], attributes: [], labelWarning: '', videoCount: 0, mediaIndex:0, imageViewer:null });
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
        this.setData({loading:false,...detailError(e,'materials',this.materialId)});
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
    this.viewerSequence=(this.viewerSequence||0)+1;
    const viewerKey='material-'+this.viewerSequence;
    this.viewerContext={key:viewerKey,sequence:this.sequence,materialId:this.materialId};
    this.setData({imageViewer:{photos:this.data.images.map(media.viewerPhoto),current,viewerKey}});
  },
  imageViewerSelection(event) {
    const detail=event?.detail,viewer=this.data.imageViewer,context=this.viewerContext;
    if(!this.visible||!viewer||!context||!detail||detail.viewerKey!==context.key||viewer.viewerKey!==context.key||context.sequence!==this.sequence||context.materialId!==this.materialId)return null;
    const position=detail.position;
    if(!Number.isInteger(position)||position<0||position>=viewer.photos.length||viewer.photos[position].id!==detail.id)return null;
    const index=this.data.images.findIndex(row=>row.id===detail.id);
    return index<0?null:index;
  },
  onImageViewerChange(event) { const index=this.imageViewerSelection(event);if(index!==null)this.setData({mediaIndex:index}); },
  closeImageViewer(event) {
    if(!this.data.imageViewer)return;
    const index=event?this.imageViewerSelection(event):null;
    if(event&&index===null)return;
    this.viewerContext=null;
    this.setData({imageViewer:null,...(index===null?{}:{mediaIndex:index})});
  },
  onImageError(event) {
    if (!this.visible) return;
    const i = this.data.images.findIndex(file => file.id === event.currentTarget.dataset.id);
    const image = this.data.images[i];
    if (!image) return;
    this.setData({['images['+i+'].failed']:true,['images['+i+'].usingOriginal']:false});
  },
  onRetryImage(event) {
    const i = this.data.images.findIndex(file => file.id === event.currentTarget.dataset.id);
    if (i >= 0) this.setData({['images['+i+'].failed']:false,['images['+i+'].usingOriginal']:false});
  },
  onShareAppMessage(){return this.data.material&&!this.data.unavailable&&!this.data.error?{title:this.data.material.title,path:'/pages/materials/detail?id='+encodeURIComponent(this.materialId)}:{title:'美美佳装修材料',path:'/pages/main/index?section=materials'};},
  onReturnDirectory() { if (this.visible && this.data.unavailable) contentRefresh.returnToDirectory('materials'); },
  onRetry() { if (this.materialId) return this.reload(); }
});
