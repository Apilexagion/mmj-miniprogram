const materials = require('../../services/materials');
const designs = require('../../services/designs');
const { designerName } = require('../../utils/designer-name');
const media = require('../../utils/content-media');
const favorites = require('../../services/favorites');
const session = require('../../utils/session');
const designAccess = require('../../utils/design-access');
const historyStore = require('../../utils/browse-history');
const { detailError } = require('../../utils/detail-error');
const { request, createRequestScope, cancelRequestScope } = require('../../utils/request');
const identity = () => session.getSession()?.token || '';
const imageWindow = (index,count) => count ? [...new Set([index,(index+1)%count,(index+count-1)%count])] : [];
const removeTemporary = file => { if (file) { try { wx.getFileSystemManager().unlink({filePath:file,fail(){}}); } catch (_) {} } };
const blank = {
  loading:false, error:'', unavailable:false, errorDiagnostic:'', type:'', targetId:'', title:'正在加载详情', description:'', designerName:'', area:'', address:'',
  labels:[], attributes:[], gallery:[], related:[], relatedError:'', relatedPage:0,relatedTotal:0,relatedHasMore:false,relatedBusy:false, mediaIndex:0, scrollTop:0,
  favoriteKnown:null, favoriteBusy:false, favoriteError:'', loggedIn:false, hasBack:false, imageViewer:null
};

Component({
  properties: { hostVisible:{type:Boolean,value:false,observer(value) {
    if (!this.drawerReady) return;
    if (!value) this.suspend();
    else if (this.opened) this.resume();
  }} },
  data: { ...blank, sheetHeight:420, bodyHeight:300, safeBottom:0, windowHeight:0, landscape:false },
  lifetimes: {
    attached() {
      this.drawerReady = true;
      this.sequence = 0;
      this.favoriteSequence = 0;
      this.history = [];
      this.imageFiles = new Map();
      this.drawerIdentity = identity();
      this.setMetrics();
      this.unsubscribe = session.subscribe(() => {
        const next = identity();
        if (next === this.drawerIdentity) return;
        this.drawerIdentity = next;
        this.favoriteSequence++;
        this.setData({loggedIn:!!next,favoriteKnown:null,favoriteBusy:false,favoriteError:''});
        if (this.opened && this.data.hostVisible) this.loadFavorite();
      });
      this.unsubscribeFavorites = favorites.subscribe(({type,id,favorited}) => {
        if (this.opened && this.data.hostVisible && type === this.data.type && id === this.data.targetId) {
          this.favoriteSequence++;
          this.setData({favoriteKnown:favorited,favoriteBusy:false,favoriteError:''});
        }
      });
    },
    detached() {
      this.suspend();
      this.drawerReady = false;
      this.unsubscribe?.();
      this.unsubscribeFavorites?.();
    }
  },
  pageLifetimes: { resize() { this.setMetrics(); } },
  methods: {
    setMetrics() {
      const w = wx.getWindowInfo(), v = require('../../utils/viewport').viewport(w);
      this.maximumHeight = w.windowHeight;
      const sheetHeight = w.windowHeight;
      const capsule = wx.getMenuButtonBoundingClientRect?.();
      const topInset = Math.max(w.statusBarHeight || 0, capsule?.bottom || 0) + 4;
      this.setData({safeLeft:v.safeLeft,safeRight:v.safeRight,landscape:v.landscape,sheetHeight,topInset,tablet:w.windowWidth>=700,bodyHeight:Math.max(100,sheetHeight-topInset-(v.landscape?48:120)),safeBottom:w.safeArea?Math.max(0,w.screenHeight-w.safeArea.bottom):0,windowHeight:w.windowHeight},()=>this.measure());
    },
    readingState() { return {scrollTop:this.readingTop||0,mediaIndex:this.data.mediaIndex,relatedPage:this.data.relatedPage,descriptionOpen:!!this.data.descriptionOpen}; },
    onDescriptionToggle() { this.setData({descriptionOpen:!this.data.descriptionOpen}); },
    publicTarget() { return this.data.targetId ? {type:this.data.type,id:this.data.targetId,title:this.data.title} : null; },
    open(target, nested = false) {
      if (!['materials','plans'].includes(target.type) || !session.validId(target.id)) return;
      if (target.type === 'plans' && !designAccess.canViewDesigns()) return;
      this.pendingRestore = target.reading || null;
      if (nested && this.publicTarget()) { this.history.push({...this.publicTarget(),reading:this.readingState()}); if (this.history.length > 10) this.history.shift(); }
      else if (!nested) this.history = [];
      this.stopVideos();
      this.opened = true;
      this.favoriteSequence++;
      this.setData({...blank,descriptionOpen:false,type:target.type,targetId:target.id,title:target.title||blank.title,loading:true,loggedIn:!!identity(),hasBack:!!this.history.length});
      this.started=Date.now();this.imageTimings=[];this.mediaSwitches=[];this.mediaFrames=[];
      this.measure();
      return this.load();
    },
    async load() {
      const {type,targetId:id} = this.data;
      const seq = ++this.sequence;
      this.relatedJob=null;this.setData({relatedBusy:false});this.clearImageFiles();
      cancelRequestScope(this.requestScope);
      const scope = this.requestScope = createRequestScope();
      const current = () => this.opened && seq === this.sequence && this.data.hostVisible;
      this.stopVideos();
      this.favoriteSequence++;
      this.setData({loading:true,error:'',unavailable:false,errorDiagnostic:'',designerName:'',area:'',address:'',relatedError:'',mediaIndex:0,imageViewer:null,favoriteBusy:false});
      try {
        const detail = type === 'plans' ? await designs.detail('plans', id, scope) : await materials.detail(id, scope);
        if (!current()) return;
        const display = type === 'plans' ? detail : media.gallery(detail, type);
        const labels = type === 'plans' ? detail.tags.map(row => row.name) : [detail.categoryName,detail.brandName,...detail.tags.map(row => row.name)];
        const gallery = [
          ...display.images.map(row => ({...(type==='materials'?media.materialPreview(row):row),kind:'image',src:''})),
          ...display.videos.map(row => ({...row,kind:'video',playing:false}))
        ];
        const related = type === 'plans' ? detail.materials.map(row => ({...row,type:'materials'})) : [];
        const restore = this.pendingRestore; this.pendingRestore = null;
        const mediaIndex = Math.max(0,Math.min(restore?.mediaIndex||0,gallery.length-1));
        this.readingTop=restore?.scrollTop||0;
        this.setData({mediaIndex,scrollTop:this.readingTop,descriptionOpen:!!restore?.descriptionOpen,title:detail.title,description:detail.description,designerName:type === 'plans' ? designerName(detail.designerName) : '',area:type === 'plans' ? (detail.area || '') : '',address:type === 'plans' ? (detail.address || '') : '',labels:[...new Set(labels.filter(Boolean))],attributes:[],related,gallery,loading:false}, () => {
          if (!current()) return;
          this.detailReadyMs = Date.now() - this.started;
          this.prepareImages();
          this.measure();
        });
        historyStore.record({type,id,title:detail.title});
        this.loadFavorite();
        if (type === 'materials') this.loadMaterialExtras(detail, scope, current, restore?.relatedPage || 1);
      } catch (e) {
        if (!current() || e.code === 'CANCELLED') return;
        this.setData({loading:false,...detailError(e,type,id),gallery:[],related:[]});
        this.measure();
      }
    },
    loadMaterialExtras(detail, scope, current, page = 1) {
      materials.catalog('', scope).catch(() => null).then(directory => {
        if (current()) this.setData({attributes:materials.attributes(detail,directory)},()=>this.measure());
      });
      this.loadRelatedPlans(detail.id, scope, current, page);
    },
    async loadRelatedPlans(id, scope, current, page = 1) {
      if (!designAccess.canViewDesigns()) { this.setData({related:[],relatedError:'',relatedPage:0,relatedTotal:0,relatedHasMore:false,relatedBusy:false}); return; }
      if(this.relatedJob)return;
      const job={id,page};this.relatedJob=job;this.setData({relatedBusy:true,relatedError:''});
      try {
        const {data} = await request('/contents/materials/'+id+'/plans',{scope,query:{page,pageSize:20}});
        if(!data||!Array.isArray(data.items)||data.items.length>20||data.page!==page||data.pageSize!==20||!Number.isSafeInteger(data.total)||data.total<0)throw Error('关联响应无效');
        const related = data.items.map(row => {
          if (!session.validId(row.id) || row.type !== 'plans' || row.state !== 'normal' || typeof row.title !== 'string') throw Error('关联响应无效');
          const {images} = media.gallery(row,'plans');
          return {id:row.id,title:row.title,type:'plans',coverUrl:images[0]?.previewUrl||images[0]?.url||'',coverFailed:false};
        });
        if (current()&&this.relatedJob===job) this.setData({related,relatedPage:page,relatedTotal:data.total,relatedHasMore:page*20<data.total,relatedError:''},()=>this.measure());
      } catch(e) {
        if (current() && this.relatedJob===job && e.code!=='CANCELLED') {this.failedRelatedPage=page;this.setData({relatedError:'关联方案暂未加载，点击重试'},()=>this.measure());}
      } finally {if(this.relatedJob===job){this.relatedJob=null;this.setData({relatedBusy:false});}}
    },
    readRelatedPage(page) {
      const {targetId:id,type} = this.data, scope=this.requestScope, seq=this.sequence;
      if (type !== 'materials' || !scope || !Number.isSafeInteger(page)||page<1) return;
      return this.loadRelatedPlans(id,scope,()=>this.opened && this.data.hostVisible && this.sequence===seq,page);
    },
    onRetryRelated(){return this.readRelatedPage(this.failedRelatedPage||1);},
    onNextRelated(){if(this.data.relatedHasMore)return this.readRelatedPage(this.data.relatedPage+1);},
    onPreviousRelated(){if(this.data.relatedPage>1)return this.readRelatedPage(this.data.relatedPage-1);},
    async loadFavorite() {
      if(!this.opened||!this.data.hostVisible||this.data.favoriteBusy||this.data.loading||this.data.error)return;
      const saved=identity(),seq=++this.favoriteSequence,type=this.data.type,id=this.data.targetId;
      this.setData({loggedIn:!!saved,favoriteKnown:null,favoriteError:''});
      if(!saved||!id)return;
      this.setData({favoriteBusy:true});
      const current=()=>this.opened&&this.data.hostVisible&&seq===this.favoriteSequence&&saved===identity()&&id===this.data.targetId&&type===this.data.type;
      try {
        const favorited=await favorites.status(type,id);
        if(current())this.setData({favoriteKnown:favorited});
      }catch(e){if(current())this.setData({favoriteError:e.message||'收藏状态暂未确认'});}
      finally{if(current())this.setData({favoriteBusy:false});}
    },
    async onFavorite() {
      if(!this.opened||this.data.favoriteBusy||this.data.loading||this.data.error)return;
      if(!identity()){this.triggerEvent('login');return;}
      if(this.data.favoriteKnown===null)return this.loadFavorite();
      const desired=!this.data.favoriteKnown,saved=identity(),seq=++this.favoriteSequence,type=this.data.type,id=this.data.targetId;
      this.setData({favoriteBusy:true,favoriteError:''});
      const current=()=>this.opened&&this.data.hostVisible&&seq===this.favoriteSequence&&saved===identity()&&id===this.data.targetId;
      try {await favorites.set(type,id,desired);if(current())this.setData({favoriteKnown:desired});}
      catch(e){if(current())this.setData({favoriteKnown:null,favoriteError:e.message||'收藏操作未确认，请重试'});}
      finally {if(current())this.setData({favoriteBusy:false});}
    },
    measure() {
      wx.nextTick(()=>{if(!this.opened)return;wx.createSelectorQuery().in(this).select('.drawer-content').boundingClientRect().select('.drawer-header').boundingClientRect().select('.drawer-actions').boundingClientRect().exec(rows=>{
        if(!this.opened||!rows[0]||!rows[1]||(!this.data.landscape&&!rows[2]))return;const fixed=rows[1].height+(this.data.landscape?0:rows[2].height);const height=this.maximumHeight;this.setData({sheetHeight:height,bodyHeight:Math.max(100,height-fixed)});
      });});
    },
    onRelated(event) {const row=this.data.related.find(row=>row.id===event.currentTarget.dataset.id);if(row)this.open({type:row.type||'materials',id:row.id,title:row.title},true);},
    onRelatedImageError(event) {
      const i = Number(event.currentTarget.dataset.index);
      if (this.data.related[i]) this.setData({['related['+i+'].coverFailed']:true});
    },
    onBack() {
      const previous = this.history.pop();
      if (!previous) return this.onClose();
      const saved = this.history.slice();
      this.open(previous);
      this.history = saved;
      this.setData({hasBack:!!saved.length});
    },
    onClose() { this.dismiss(); this.triggerEvent('close'); },
    onContactError() { wx.showToast({title:'暂时无法打开客服',icon:'none'}); },
    onRetry() { return this.load(); },
    onRefreshDirectory() {
      if (!this.opened || !this.data.hostVisible || !this.data.unavailable) return;
      this.triggerEvent('refreshdirectory', {type:this.data.type,id:this.data.targetId});
    },
    selectMedia(i) {
      if (!Number.isInteger(i) || !this.data.gallery[i] || i === this.data.mediaIndex) return;
      this.stopVideos();
      this.mediaSwitches.push({index:i,at:Date.now()});
      this.setData({mediaIndex:i},()=>this.prepareImages());
    },
    onMediaStep(event) {
      const n = this.data.gallery.length;
      if (n > 1) this.selectMedia((this.data.mediaIndex + Number(event.currentTarget.dataset.step) + n) % n);
    },
    onMediaDot(event) { this.selectMedia(Number(event.currentTarget.dataset.index)); },
    onMediaChange(event) {
      if (event.target.id === 'detail-media' && event.detail.source === 'touch') this.selectMedia(event.detail.current);
    },
    onMediaSettled(event) {
      if (event.target.id === 'detail-media') this.mediaFrames.push({index:event.detail.current,at:Date.now()});
    },
    onBodyScroll(event) { this.readingTop=event.detail.scrollTop||0; if (event.detail.scrollTop >= 220) this.stopVideos(); },
    prepareImages() {
      if (!this.opened || !this.data.hostVisible || !this.requestScope || this.data.loading || this.data.imageViewer) return;
      const {gallery,mediaIndex} = this.data;
      const nearby=imageWindow(mediaIndex,gallery.length), selected=gallery[mediaIndex];
      const needsCurrent=selected?.kind==='image'&&!selected.src&&!selected.failed;
      if (this.imageJob && (!nearby.includes(this.imageJob.index) || needsCurrent && this.imageJob.index!==mediaIndex)) this.cancelImageJob();
      if (this.imageJob) return;
      const i=nearby.find(pos=>gallery[pos].kind==='image'&&!gallery[pos].src&&!gallery[pos].failed);
      if (i===undefined) return;
      const row=gallery[i], url=row.previewUrl||row.url;
      const seq=this.sequence, job={task:null,index:i};
      this.imageJob=job;
      const current=()=>this.opened&&this.sequence===seq&&this.imageJob===job;
      const useRemote=()=>{ if (current()) this.setData({['gallery['+i+'].src']:url,['gallery['+i+'].usingOriginal']:false}); };
      job.task=wx.downloadFile({url,timeout:15000,
        success:res=>{
          if (!current()) { removeTemporary(res.tempFilePath); return; }
          if (res.statusCode!==200||!res.tempFilePath) { removeTemporary(res.tempFilePath); useRemote(); return; }
          this.imageFiles.set(i,res.tempFilePath);
          const patch={['gallery['+i+'].src']:res.tempFilePath};
          if (this.imageFiles.size>6) {
            const protectedIndices=imageWindow(this.data.mediaIndex,this.data.gallery.length);
            const expired=[...this.imageFiles.keys()].find(pos=>!protectedIndices.includes(pos));
            if (expired!==undefined) {
              removeTemporary(this.imageFiles.get(expired));
              this.imageFiles.delete(expired);
              patch['gallery['+expired+'].src']='';
            }
          }
          this.setData(patch);
        },
        fail:useRemote,
        complete:()=>{ if (this.imageJob===job) { this.imageJob=null; this.prepareImages(); } }
      });
    },
    cancelImageJob() {
      const job=this.imageJob;
      this.imageJob=null;
      job?.task?.abort();
    },
    clearImageFiles() {
      this.cancelImageJob();
      for (const file of this.imageFiles.values()) removeTemporary(file);
      this.imageFiles.clear();
    },
    onPlayVideo(event) {
      const i = Number(event.currentTarget.dataset.index), row = this.data.gallery[i];
      if (!this.opened || !this.data.hostVisible || i !== this.data.mediaIndex || row?.kind !== 'video' || row.playing) return;
      this.setData({['gallery['+i+'].failed']:false,['gallery['+i+'].playing']:true});
    },
    mediaFromEvent(event) {
      const {index,id} = event.currentTarget.dataset;
      const i=Number(index), row=this.data.gallery[i];
      return this.opened && row?.id === id ? {i,row} : null;
    },
    onImageLoad(event) {
      const entry=this.mediaFromEvent(event);
      if (!entry) return;
      const {i,row}=entry;
      this.imageTimings.push({id:row.id,index:i,sinceOpen:Date.now()-this.started,width:event.detail.width,height:event.detail.height});
    },
    onMediaError(event) {
      const entry=this.mediaFromEvent(event);
      if (!entry) return;
      const {i,row}=entry;
      if (row.kind==='image'&&this.imageFiles.has(i)) {
        removeTemporary(this.imageFiles.get(i));
        this.imageFiles.delete(i);
        this.setData({['gallery['+i+'].src']:row.previewUrl||row.url,['gallery['+i+'].usingOriginal']:false});
        return;
      }
      this.setData({['gallery['+i+'].failed']:true,['gallery['+i+'].playing']:false});
    },
    onRetryMedia(event) {
      const entry=this.mediaFromEvent(event);
      if (!entry) return;
      if (entry.row.kind === 'video') this.onPlayVideo(event);
      else this.setData({['gallery['+entry.i+'].failed']:false,['gallery['+entry.i+'].src']:'',['gallery['+entry.i+'].usingOriginal']:false},()=>this.prepareImages());
    },
    onVideoPlay(event) {
      const entry=this.mediaFromEvent(event);
      if (!entry || !this.data.hostVisible || entry.i !== this.data.mediaIndex || this.data.imageViewer) this.stopVideos();
    },
    stopVideos() {
      const patch = {};
      this.data.gallery.forEach((row,i) => {
        if (row.kind !== 'video' || !row.playing) return;
        try { wx.createVideoContext('drawer-video-'+row.id,this).stop(); } catch (_) {}
        patch['gallery['+i+'].playing']=false;
      });
      if (Object.keys(patch).length) this.setData(patch);
    },
    onPreview(event) {
      const i=Number(event.currentTarget.dataset.index);
      if (!this.opened || !this.data.hostVisible || this.data.imageViewer || this.data.gallery[i]?.kind !== 'image') return;
      this.cancelImageJob();
      const pictures = this.data.gallery.filter(row => row.kind === 'image');
      const current = pictures.indexOf(this.data.gallery[i]);
      this.stopVideos();
      this.viewerSequence=(this.viewerSequence||0)+1;
      const viewerKey='drawer-'+this.viewerSequence;
      this.viewerContext={key:viewerKey,sequence:this.sequence,type:this.data.type,targetId:this.data.targetId};
      this.setData({imageViewer:{photos:pictures.map(media.viewerPhoto),current,viewerKey}});
    },
    imageViewerSelection(event) {
      const detail=event?.detail,viewer=this.data.imageViewer,context=this.viewerContext;
      if(!this.opened||!this.data.hostVisible||!viewer||!context||!detail||detail.viewerKey!==context.key||viewer.viewerKey!==context.key||context.sequence!==this.sequence||context.type!==this.data.type||context.targetId!==this.data.targetId)return null;
      const position=detail.position;
      if(!Number.isInteger(position)||position<0||position>=viewer.photos.length||viewer.photos[position].id!==detail.id)return null;
      const index=this.data.gallery.findIndex(row=>row.kind==='image'&&row.id===detail.id);
      return index<0?null:index;
    },
    onImageViewerChange(event) {
      const index=this.imageViewerSelection(event);
      if(index!==null)this.setData({mediaIndex:index});
    },
    closeImageViewer(event) {
      if(!this.data.imageViewer)return;
      const index=event?this.imageViewerSelection(event):null;
      if(event&&index===null)return;
      this.viewerContext=null;
      this.setData({imageViewer:null,...(index===null?{}:{mediaIndex:index})},()=>this.prepareImages());
    },
    suspend() {
      this.relatedJob=null;this.setData({relatedBusy:false});
      this.sequence++;
      this.favoriteSequence++;
      cancelRequestScope(this.requestScope);
      this.requestScope=null;
      this.closeImageViewer();
      this.clearImageFiles();
      this.stopVideos();
      if (this.data.favoriteBusy) this.setData({favoriteBusy:false});
    },
    dismiss() { this.opened=false;this.suspend(); },
    resume() { if (this.opened) { this.pendingRestore=this.readingState();this.load(); } },
    reset() { this.dismiss();this.history=[];this.setData({...blank}); }
  }
});
