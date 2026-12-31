const { getConfig } = require('../../config/public');
const originalCache = require('../../utils/original-image-cache');
const MIN_SCALE = 1;
const MAX_SCALE = 4;
const SWIPE_SLOP = 8;
const TAP_MAX_MS = 240;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_DISTANCE = 28;
const DOUBLE_TAP_SCALE = 2.5;
const SLIDE_MS = 260;
const RETURN_MS = 220;
const ROTATE_MS = 300;
const ZOOM_MS = 260;
const CLOSE_MS = 180;
const MOTION_GRACE_MS = 80;
const wrap = (value, length) => (value + length) % length;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const point = touch => ({x:touch.pageX??touch.clientX,y:touch.pageY??touch.clientY});
const distance = (a,b) => Math.hypot(b.x-a.x,b.y-a.y);
const midpoint = (a,b) => ({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const initialFrame = {x:0,y:0,scale:MIN_SCALE,pinchCarryScale:1,angle:0,renderAngle:0,drag:0,dragSide:1};
const emptyDismiss = {dismissX:0,dismissY:0,dismissProgress:0};
const emptyDetail = {detailState:'',detailFile:'',detailProgress:null,detailBytes:0,detailTotal:0,detailBytesLabel:'',detailQueued:false,detailWaiting:false,detailError:''};
const direction = angle => ({vertical:angle%180!==0,axisSign:angle===180||angle===270?-1:1});
const byteLabel = value => value>=1024*1024?(value/(1024*1024)).toFixed(1)+' MB':value>=1024?(value/1024).toFixed(1)+' KB':value+' 字节';
let originalFileSequence = 0;

Component({
  properties: {
    photos:{type:Array,value:[]},
    current:{type:Number,value:0},
    standalone:{type:Boolean,value:false},
    viewerKey:{type:String,value:''},
    reverseSwipe:{type:Boolean,value:false},
    thumbnails:{type:Boolean,value:false},
    safeBottom:{type:Number,value:0}
  },
  data: {...initialFrame,...emptyDismiss,...emptyDetail,...direction(0),entered:false,closing:false,motion:'',motionMs:0,thumbVisible:false,thumbAnchor:'',detailGeneration:0,position:0,previous:-1,next:-1,prevOffset:-1,nextOffset:1,stageWidth:0,stageHeight:0,topInset:0,states:[]},
  lifetimes: {
    attached() {
      this.photoSizes = new Map();
      this.originalSequence = 0;
      this.original = null;
      this.closingOriginal = null;
      this.disposed = false;
      this.closed = false;
      this.thumbTimer = null;
      this.motionSequence = 0;
      const w = wx.getWindowInfo(), capsule = wx.getMenuButtonBoundingClientRect?.();
      this.setData({topInset:Math.max(w.statusBarHeight||0,capsule?.bottom||0)+6});
      this.resizeListener=event=>this.onViewportResize(event);
      wx.onWindowResize?.(this.resizeListener);
      const v={safeLeft:w.safeArea?.left||0,safeRight:w.safeArea?Math.max(0,(w.screenWidth||w.windowWidth)-(w.safeArea.right??w.windowWidth)):0};this.setData({safeLeft:v.safeLeft,safeRight:v.safeRight});
      this.select(this.data.current);
    },
    ready() {
      if(this.disposed||this.closed)return;
      this.setData({entered:true});
      this.armThumbs();
      const stage = this.createSelectorQuery().select('.viewer-stage');
      stage.boundingClientRect(rect => {
        if (this.disposed || this.closed || !rect || !rect.width || !rect.height) return;
        this.stage = rect;
        this.setData({stageWidth:rect.width,stageHeight:rect.height});
      }).exec();
    },
    detached() { this.clearThumbs(); wx.offWindowResize?.(this.resizeListener); this.clearGestureFrame();this.disposed=true; this.gesture=null; this.cancelTap(); this.cancelClose(); this.clearMotion(false,false); this.cancelDetail(false); }
  },
  pageLifetimes: { hide() { this.clearThumbs(); this.flushGestureFrame();this.gesture=null; this.cancelTap(); this.cancelClose(true); this.clearMotion(true); this.cancelDetail(); } },
  methods: {
    armThumbs() {
      if(!this.data.thumbnails||this.closed||this.disposed)return;
      if(!this.data.thumbVisible)this.setData({thumbVisible:true});
      if(this.thumbTimer)clearTimeout(this.thumbTimer);
      this.thumbTimer=setTimeout(()=>{this.thumbTimer=null;if(!this.disposed&&!this.closed&&this.data.thumbVisible)this.setData({thumbVisible:false});},2000);
    },
    clearThumbs() {
      if(this.thumbTimer)clearTimeout(this.thumbTimer);
      this.thumbTimer=null;
    },
    onThumbTap(event) {
      if(this.closed||this.disposed||this.activeMotion)return;
      const index=Number(event.currentTarget.dataset.index);
      if(!Number.isInteger(index)||index<0||index>=this.data.photos.length)return;
      this.onControlTouch();
      if(index===this.data.position){this.armThumbs();return;}
      this.select(index,true);
      this.armThumbs();
    },
    onViewportResize() {
      if (this.closed || this.disposed) return;
      this.flushGestureFrame();this.gesture=null;this.cancelTap();this.clearMotion(true);
      const w=wx.getWindowInfo(),capsule=wx.getMenuButtonBoundingClientRect?.(),v={safeLeft:w.safeArea?.left||0,safeRight:w.safeArea?Math.max(0,(w.screenWidth||w.windowWidth)-(w.safeArea.right??w.windowWidth)):0};
      this.setData({safeLeft:v.safeLeft,safeRight:v.safeRight,...initialFrame,...emptyDismiss,...direction(0),topInset:Math.max(w.statusBarHeight||0,capsule?.bottom||0)+6,safeBottom:w.safeArea?Math.max(0,w.screenHeight-w.safeArea.bottom):0});
      wx.nextTick(()=>this.createSelectorQuery().select('.viewer-stage').boundingClientRect(rect=>{if(!this.closed&&!this.disposed&&rect?.width&&rect?.height){this.stage=rect;this.setData({stageWidth:rect.width,stageHeight:rect.height});}}).exec());
    },
    queueGestureFrame(patch){
      this.gestureBridgeMoves=(this.gestureBridgeMoves||0)+1;
      this.gesturePatch={...this.gesturePatch,...patch};
      if(this.gestureFrameTimer)return;
      this.gestureFrameTimer=setTimeout(()=>{this.gestureFrameTimer=null;this.flushGestureFrame();},16);
    },
    clearGestureFrame(){if(this.gestureFrameTimer)clearTimeout(this.gestureFrameTimer);this.gestureFrameTimer=null;this.gesturePatch=null;},
    flushGestureFrame(){
      if(this.gestureFrameTimer)clearTimeout(this.gestureFrameTimer);this.gestureFrameTimer=null;
      const patch=this.gesturePatch;this.gesturePatch=null;
      if(!patch||this.closed||this.disposed)return;
      this.gestureBridgeWrites=(this.gestureBridgeWrites||0)+1;this.setData(patch);
    },
    getGestureBridgeMetrics(){return {moves:this.gestureBridgeMoves||0,writes:this.gestureBridgeWrites||0};},
    cancelClose(reset=false) {
      if(this.closeTimer)clearTimeout(this.closeTimer);
      this.closeTimer=null;
      if(reset&&!this.disposed&&this.data.closing){this.closed=false;this.setData({closing:false});}
    },
    cancelTap() {
      if (this.tapTimer) clearTimeout(this.tapTimer);
      this.tapTimer=null;
      this.lastTap=null;
    },
    startMotion(kind,patch,duration,commitPosition) {
      this.flushGestureFrame();
      if (this.activeMotion || this.disposed || this.closed) return false;
      const id=this.motionSequence=(this.motionSequence||0)+1;
      this.activeMotion={id,kind,duration,started:Date.now(),commitPosition};
      this.setData({...patch,motion:kind,motionMs:duration});
      this.motionTimer=setTimeout(()=>this.finishMotion(id),duration+MOTION_GRACE_MS);
      return true;
    },
    finishMotion(id) {
      const motion=this.activeMotion;
      if (!motion || (id!==undefined&&id!==motion.id) || this.disposed) return;
      const queued=this.queuedDetail;
      this.activeMotion=null;
      if (this.motionTimer) clearTimeout(this.motionTimer);
      this.motionTimer=null;
      if (Number.isInteger(motion.commitPosition)) this.select(motion.commitPosition,true);
      else this.setData({motion:'',motionMs:0,renderAngle:this.data.angle});
      if(queued&&!this.closed&&!this.disposed){
        this.queuedDetail=null;
        this.setData({detailQueued:false});
        const photo=this.data.photos[this.data.position];
        if(photo?.id===queued.id&&photo.detailSrc===queued.url)this.onDetail();
      }
    },
    clearMotion(settle=true,write=true) {
      const motion=this.activeMotion;
      this.activeMotion=null;
      this.pinchHandoff=false;
      this.pinchMinimum=1;
      this.motionSequence=(this.motionSequence||0)+1;
      if (this.motionTimer) clearTimeout(this.motionTimer);
      this.motionTimer=null;
      if (!write || this.disposed) return;
      if (settle&&Number.isInteger(motion?.commitPosition)) this.select(motion.commitPosition,true);
      else {
        const carry=this.data.pinchCarryScale;
        const translation=this.constrain(this.data.x*carry,this.data.y*carry,this.data.scale);
        this.setData({...emptyDismiss,...translation,pinchCarryScale:1,motion:'',motionMs:0,renderAngle:this.data.angle,drag:0});
      }
    },
    onMotionEnd(event) {
      const motion=this.activeMotion, target=event.target?.dataset?.motionTarget;
      if (!motion || (event.detail?.propertyName&&event.detail.propertyName!=='transform')) return;
      if(Number(event.target?.dataset?.motionIndex)!==this.data.position)return;
      const expected=motion.kind==='dismiss-return'?'canvas':motion.kind==='slide'||motion.kind==='return'?'slide':'frame';
      if(target!==expected&&!(motion.kind==='pinch-settle'&&target==='canvas'))return;
      if (Date.now()-motion.started<motion.duration-40) return;
      this.finishMotion(motion.id);
    },
    returnToRest() {
      this.flushGestureFrame();
      if(this.activeMotion)return;
      if(this.pinchHandoff||this.data.pinchCarryScale!==1)this.settlePinch();
      else if(this.data.dismissX||this.data.dismissY)this.startMotion('dismiss-return',{...emptyDismiss},RETURN_MS);
      else if(this.data.drag)this.startMotion('return',{drag:0},RETURN_MS);
    },
    positionDetail() {
      const {position,photos,viewerKey}=this.data;
      return {position,id:photos[position]?.id,viewerKey};
    },
    select(position,notify=false) {
      const {photos} = this.data, count = photos.length;
      if (!Number.isInteger(position) || !photos[position]) return;
      this.gesture = null;
      this.cancelTap();
      this.clearMotion(false,false);
      this.touchTapUntil=0;
      this.cancelDetail();
      const angle=this.data.angle, reverse=this.data.reverseSwipe;
      this.setData({...initialFrame,...emptyDismiss,angle,renderAngle:angle,...direction(angle),motion:'',motionMs:0,position,thumbAnchor:'viewer-thumb-'+position,previous:count>1?wrap(position-1,count):-1,next:count>1?wrap(position+1,count):-1,prevOffset:reverse?1:-1,nextOffset:reverse?-1:1});
      this.restoreOriginalCache();
      if(notify){this.armThumbs();if(!this.disposed)this.triggerEvent('change',this.positionDetail());}
    },
    stepFromDrag(drag) {
      const delta = drag > 0 ? -1 : 1;
      return this.data.reverseSwipe ? -delta : delta;
    },
    step(delta) {
      const {photos,position} = this.data;
      if (this.closed||this.disposed||this.activeMotion||this.gesture?.kind==='pinch'||this.pinchHandoff||photos.length<2||(delta!==-1&&delta!==1)) return;
      this.gesture=null;
      this.cancelTap();
      this.touchTapUntil=Date.now()+DOUBLE_TAP_MS;
      const span=(this.data.vertical?this.data.stageHeight:this.data.stageWidth)||360;
      const reverse=this.data.reverseSwipe;
      this.startMotion('slide',{...emptyDismiss,drag:(reverse?delta:-delta)*span,dragSide:reverse?-delta:delta},SLIDE_MS,wrap(position+delta,photos.length));
    },
    onStep(event) { this.step(Number(event.currentTarget.dataset.step)); },
    onRotate(event) {
      const delta = Number(event.currentTarget.dataset.step);
      if (this.closed||this.disposed||this.activeMotion||this.gesture?.kind==='pinch'||this.pinchHandoff||(delta !== 90 && delta !== -90)) return;
      this.gesture = null;
      this.cancelTap();
      this.touchTapUntil=Date.now()+DOUBLE_TAP_MS;
      const angle=(this.data.angle+delta+360)%360;
      this.startMotion('rotate',{...initialFrame,...emptyDismiss,angle,renderAngle:this.data.angle+delta,...direction(angle)},ROTATE_MS);
    },
    onClose() {this.closePreview(false);},
    closePreview(dismiss=false,dismissVertical=!this.data.vertical) {
      this.clearThumbs();
      if(this.data.thumbVisible)this.setData({thumbVisible:false});
      this.flushGestureFrame();
      if(this.closed||this.disposed)return;
      const preserveFrame=this.pinchHandoff||this.data.pinchCarryScale!==1;
      this.gesture=null;
      this.cancelTap();
      this.clearMotion(true,!dismiss&&!preserveFrame);
      this.cancelDetail(false,true);
      this.closed=true;
      const detail=this.positionDetail();
      const patch={closing:true};
      if(dismiss){
        const {dismissX,dismissY,stageWidth,stageHeight}=this.data;
        const offset=dismissVertical?dismissY:dismissX,span=(dismissVertical?stageHeight:stageWidth)||600;
        Object.assign(patch,{dismissX:dismissVertical?0:(offset<0?-span:span),dismissY:dismissVertical?(offset<0?-span:span):0,dismissProgress:1,motion:'dismiss-exit',motionMs:CLOSE_MS});
      }
      this.setData(patch);
      this.closeTimer=setTimeout(()=>{
        this.closeTimer=null;
        this.releaseClosingOriginal();
        if(!this.disposed&&this.closed&&this.data.viewerKey===detail.viewerKey)this.triggerEvent('close',detail);
      },CLOSE_MS);
    },
    photoFromEvent(event) {
      const {index,id} = event.currentTarget.dataset;
      const i = Number(index), photo = this.data.photos[i];
      return photo?.id === id ? i : -1;
    },
    onPhotoLoad(event) {
      if(this.closed||this.disposed)return;
      const i = this.photoFromEvent(event);
      if (i < 0) return;
      const {width,height} = event.detail;
      if (width > 0 && height > 0) this.photoSizes.set(i,{width,height});
      this.setData({['states['+i+']']:'ready'});
    },
    onPhotoError(event) {
      if(this.closed||this.disposed)return;
      const i = this.photoFromEvent(event);
      if (i >= 0) this.setData({['states['+i+']']:'error'});
    },
    onPhotoRetry() { if(this.closed||this.disposed)return; this.cancelTap(); this.setData({['states['+this.data.position+']']:''}); },
    originalUrlAllowed(url, photo) {
      const origin=getConfig().origin;
      if(typeof url!=='string'||!url.startsWith(origin))return false;
      const relative=url.slice(origin.length);
      const legacy=/^\/api\/v1\/media\/([1-9][0-9]{0,19})\/content\?ownerType=(material|plan|case|home)&ownerId=([1-9][0-9]{0,19})(?:&size=original)?$/.exec(relative);
      const match=/^\/api\/v1\/media\/([1-9][0-9]{0,19})\/content\?ownerType=plan&ownerId=([1-9][0-9]{0,19})&size=original&public=1&v=([1-9][0-9]{0,9})(?:&wmv=([1-9][0-9]{0,9}))?$/.exec(relative);
      const version=value=>{
        if(Number.isSafeInteger(value)&&value>0&&value<=4294967295)return String(value);
        return typeof value==='string'&&/^[1-9][0-9]{0,9}$/.test(value)&&Number(value)<=4294967295?value:'';
      };
      if(legacy){return !photo||(legacy[1]===String(photo.id)&&(photo.ownerId===undefined||legacy[3]===String(photo.ownerId)));}
      if(!match||Number(match[3])>4294967295||match[4]&&Number(match[4])>4294967295)return false;
      if(!photo)return true;
      if(match[1]!==String(photo.id)||match[2]!==String(photo.ownerId))return false;
      if(match[4])return version(photo.planVersion)===match[3]&&version(photo.watermarkVersion)===match[4];
      // 旧 public/v 地址继续兼容，但仅校验已有的方案版本，不推断其水印版本。
      if(photo.planVersion!==undefined)return version(photo.planVersion)===match[3];
      return true;
    },
    restoreOriginalCache() {
      if(this.closed||this.disposed)return;
      const {photos,position}=this.data,photo=photos[position];
      try{
        if(!this.originalUrlAllowed(photo?.detailSrc,photo))return;
        const lease=originalCache.acquire(photo.detailSrc);
        if(!lease)return;
        const generation=this.originalSequence=(this.originalSequence||0)+1;
        const request={generation,position,id:photo.id,url:photo.detailSrc,task:null,filePath:lease.filePath,finished:true,total:lease.bytes,lastBytes:lease.bytes,cacheLease:lease,cacheManaged:true,restored:true};
        this.original=request;
        this.setData({...emptyDetail,detailGeneration:generation});
        this.showOriginal(request,lease.bytes);
      }catch(_){}
    },
    onDetail() {
      this.cancelTap();
      if(this.closed||this.disposed)return;
      const {detailState,photos,position} = this.data;
      if(['loading','decoding','ready'].includes(detailState)||this.queuedDetail)return;
      this.gesture=null;
      this.touchTapUntil=Date.now()+DOUBLE_TAP_MS;
      this.returnToRest();
      const target=Number.isInteger(this.activeMotion?.commitPosition)?this.activeMotion.commitPosition:position;
      const photo=photos[target];
      if (!photo?.detailSrc) return;
      if(this.activeMotion){
        this.queuedDetail={id:photo.id,url:photo.detailSrc};
        this.setData({detailQueued:true,detailError:''});
        return;
      }
      this.cancelDetail();
      const generation=this.originalSequence=(this.originalSequence||0)+1;
      const total=Number.isSafeInteger(photo.sizeBytes)&&photo.sizeBytes>0?photo.sizeBytes:0;
      const request={generation,position,id:photo.id,url:photo.detailSrc,task:null,filePath:'',finished:false,total,lastBytes:0};
      this.original=request;
      this.setData({...emptyDetail,detailState:'loading',detailProgress:0,detailTotal:total,detailGeneration:generation});
      this.armOriginalWait(request);
      try {
        if (!this.originalUrlAllowed(request.url,photo)) throw new Error('原图地址无效');
        const lease=originalCache.acquire(request.url);
        if(lease){
          request.cacheLease=lease;
          request.cacheManaged=true;
          request.filePath=lease.filePath;
          request.finished=true;
          this.showOriginal(request,lease.bytes);
          return;
        }
        const directory=wx.env?.USER_DATA_PATH;
        if (typeof directory!=='string'||!directory) throw new Error('原图存储目录不可用');
        request.filePath=directory.replace(/\/$/,'')+'/mmj-gallery-original-'+Date.now()+'-'+(++originalFileSequence)+'.png';
        request.downloadTicket=originalCache.beginDownload(request.filePath);
        if(!request.downloadTicket)throw Error('原图任务登记失败');
        request.task=wx.downloadFile({url:request.url,filePath:request.filePath,timeout:120000,
          success:result=>{
            request.finished=true;
            if (!this.originalCurrent(request)) { this.releaseOriginalFile(request); return; }
            if (result.statusCode!==200||result.filePath!==request.filePath) { this.failOriginal(request,result.statusCode===200?'原图保存失败，请重试':'原图下载失败，请重试'); return; }
            this.showOriginal(request);
          },
          fail:error=>{ request.finished=true; if(this.originalCurrent(request))this.failOriginal(request,/timeout/i.test(error?.errMsg||'')?'原图下载超时，请检查网络后重试':'原图下载失败，请重试');else this.releaseOriginalFile(request); },
          complete:()=>{ if(!this.originalCurrent(request))this.releaseOriginalFile(request); }
        });
        request.task?.onProgressUpdate?.(progress=>{
          if (!this.originalCurrent(request)||this.data.detailState!=='loading') return;
          const bytes=Number(progress.totalBytesWritten),total=Number(progress.totalBytesExpectedToWrite);
          if (!Number.isSafeInteger(bytes)||bytes<0||bytes<request.lastBytes) return;
          const received=bytes>request.lastBytes;
          if(received){request.lastBytes=bytes;this.armOriginalWait(request);}
          if(Number.isSafeInteger(total)&&total>0)request.total=total;
          const expected=request.total,known=expected>0;
          const percent=known?clamp(Math.floor(bytes/expected*100),0,100):null,now=Date.now();
          if (bytes===this.data.detailBytes&&percent===this.data.detailProgress&&(!known||expected===this.data.detailTotal)) return;
          if (percent===this.data.detailProgress&&expected===this.data.detailTotal&&request.progressAt!==undefined&&now-request.progressAt<100&&!this.data.detailWaiting) return;
          request.progressAt=now;
          this.setData({detailBytes:bytes,detailTotal:known?expected:0,detailBytesLabel:byteLabel(bytes),detailProgress:percent,detailWaiting:received?false:this.data.detailWaiting});
        });
      } catch (_) { this.failOriginal(request,'原图无法开始下载，请重试'); }
    },
    showOriginal(request,bytes) {
      if(!this.originalCurrent(request)||this.closed||this.disposed)return;
      this.clearOriginalWait();
      const size=Number.isSafeInteger(bytes)&&bytes>0?{detailBytes:bytes,detailTotal:bytes,detailBytesLabel:byteLabel(bytes)}:{};
      this.setData({...size,detailState:'decoding',detailFile:request.filePath,detailProgress:100,detailWaiting:false});
      this.originalWaitTimer=setTimeout(()=>{
        this.originalWaitTimer=null;
        if(this.originalCurrent(request)&&this.data.detailState==='decoding')this.failOriginal(request,'原图显示超时，请重试');
      },20000);
    },
    cacheOriginal(request) {
      if(request.cacheManaged||!this.originalCurrent(request)||this.closed||this.disposed)return;
      try{
        const remembered=originalCache.remember(request.url,request.filePath);
        if(remembered){request.cacheLease=remembered;request.cacheManaged=true;return;}
        const fs=wx.getFileSystemManager();
        if(typeof fs.stat!=='function')return;
        fs.stat({path:request.filePath,recursive:false,success:result=>{
          if(!this.originalCurrent(request)||this.closed||this.disposed||this.data.detailState!=='ready'||request.cacheManaged)return;
          const bytes=result.stats?.size;
          const lease=originalCache.retain(request.url,request.filePath,bytes);
          if(lease){request.cacheLease=lease;request.cacheManaged=true;}
        },fail(){}});
      }catch(_){}
    },
    clearOriginalWait() {
      if(this.originalWaitTimer)clearTimeout(this.originalWaitTimer);
      this.originalWaitTimer=null;
    },
    armOriginalWait(request) {
      this.clearOriginalWait();
      this.originalWaitTimer=setTimeout(()=>{
        this.originalWaitTimer=null;
        if(this.originalCurrent(request)&&this.data.detailState==='loading')this.setData({detailWaiting:true});
      },8000);
    },
    originalCurrent(request) {
      const photo=this.data.photos[this.data.position];
      return this.original===request&&request.generation===this.originalSequence&&request.position===this.data.position&&photo?.id===request.id&&photo.detailSrc===request.url;
    },
    deleteOriginalFile(filePath) {
      const directory=wx.env?.USER_DATA_PATH;
      if (typeof directory!=='string'||typeof filePath!=='string') return;
      const prefix=directory.replace(/\/$/,'')+'/mmj-gallery-original-';
      if (!filePath.startsWith(prefix)||!/^\d+-\d+\.png$/.test(filePath.slice(prefix.length))) return;
      try { wx.getFileSystemManager().unlink({filePath,fail(){}}); } catch (_) {}
    },
    releaseOriginalFile(request) {
      if(request&&this.closingOriginal===request)return;
      if(request?.cacheManaged){
        if(request.cacheLease){originalCache.release(request.cacheLease);request.cacheLease=null;}
        return;
      }
      originalCache.discardDownload(request?.downloadTicket || request?.filePath);
    },
    releaseClosingOriginal() {
      const request=this.closingOriginal;
      this.closingOriginal=null;
      this.releaseOriginalFile(request);
    },
    failOriginal(request,message='原图加载失败，请重试') {
      if (!this.originalCurrent(request)) return;
      this.clearOriginalWait();
      this.original=null;
      if(request.cacheLease)originalCache.invalidate(request.cacheLease);
      this.releaseOriginalFile(request);
      this.setData({...emptyDetail,detailState:'error',detailError:message});
    },
    cancelDetail(reset=true,preserveDisplay=false) {
      this.clearOriginalWait();
      this.queuedDetail=null;
      if(!preserveDisplay)this.releaseClosingOriginal();
      const request=this.original;
      this.original=null;
      this.originalSequence=(this.originalSequence||0)+1;
      if (request) {
        if(preserveDisplay&&request.finished&&this.data.detailState==='ready')this.closingOriginal=request;
        try{request.task?.offProgressUpdate?.();}catch(_){}
        if (!request.finished) { try { request.task?.abort(); } catch (_) {} }
        this.releaseOriginalFile(request);
      }
      if (reset) this.setData({...emptyDetail,detailGeneration:this.originalSequence});
    },
    onCancelDetail() {
      if(this.closed||this.disposed)return;
      this.onControlTouch();
      this.cancelDetail();
      this.returnToRest();
    },
    onControlTouch() { if(this.closed||this.disposed)return; this.gesture=null; this.cancelTap(); this.touchTapUntil=Date.now()+DOUBLE_TAP_MS; },
    onDownloadTouch() { if(this.closed||this.disposed)return; this.gesture=null; this.cancelTap(); this.touchTapUntil=Date.now()+DOUBLE_TAP_MS; this.returnToRest(); },
    onViewerTouch() {},
    detailFromEvent(event) {
      const request=this.original;
      return !!request&&this.originalCurrent(request)&&this.photoFromEvent(event)===this.data.position&&Number(event.currentTarget.dataset.generation)===request.generation&&event.currentTarget.dataset.file===request.filePath;
    },
    onDetailLoad(event) {
      if (this.data.detailState!=='decoding'||!this.detailFromEvent(event)) return;
      this.clearOriginalWait();
      const {width,height}=event.detail;
      if (width>0&&height>0) this.photoSizes.set(this.data.position,{width,height});
      this.setData({detailState:'ready'});
      this.cacheOriginal(this.original);
    },
    onDetailError(event) {
      if (this.data.detailState==='decoding'&&this.detailFromEvent(event)) {
        const retry=!!this.original.cacheManaged&&!this.original.restored;
        this.failOriginal(this.original,'原图显示失败，请重试');
        if(retry)this.onDetail();
      }
    },
    constrain(x,y,scale) {
      const {stageWidth:w,stageHeight:h,position,angle} = this.data;
      if (scale <= MIN_SCALE || !w || !h) return {x:0,y:0};
      const photo = this.photoSizes.get(position), rotated = angle % 180 !== 0;
      const sourceW = photo ? (rotated?photo.height:photo.width) : w;
      const sourceH = photo ? (rotated?photo.width:photo.height) : h;
      const fit = Math.min(w/sourceW,h/sourceH);
      const maxX = Math.max(0,(sourceW*fit*scale-w)/2), maxY = Math.max(0,(sourceH*fit*scale-h)/2);
      return {x:clamp(x,-maxX,maxX),y:clamp(y,-maxY,maxY)};
    },
    beginPinch(touches) {
      this.cancelTap();
      const a=point(touches[0]),b=point(touches[1]), center=midpoint(a,b), stage=this.stage;
      const {x,y,scale,dismissX,dismissY,dismissProgress,pinchCarryScale,drag,vertical,axisSign} = this.data;
      const canvasScale=(1-dismissProgress*.12)*pinchCarryScale;
      const visualScale=scale*canvasScale,physicalX=dismissX+canvasScale*(x+(vertical?0:drag*axisSign)),physicalY=dismissY+canvasScale*(y+(vertical?drag*axisSign:0));
      const handoff=this.pinchHandoff||!!(dismissX||dismissY||dismissProgress||drag)||pinchCarryScale!==1;
      const originX = stage ? stage.left+stage.width/2 : center.x;
      const originY = stage ? stage.top+stage.height/2 : center.y;
      const minimum=handoff?(this.pinchHandoff?this.pinchMinimum:clamp(canvasScale,.88,1)):MIN_SCALE;
      this.pinchHandoff=handoff;
      this.pinchMinimum=minimum;
      this.gesture={kind:'pinch',handoff,distance:Math.max(1,distance(a,b)),scale:handoff?visualScale:scale,minimum,originX,originY,
        anchorX:(center.x-originX-(handoff?physicalX:x))/(handoff?visualScale:scale),anchorY:(center.y-originY-(handoff?physicalY:y))/(handoff?visualScale:scale)};
      if(handoff){
        const carry=Math.min(1,visualScale);
        this.setData({...emptyDismiss,drag:0,x:physicalX/carry,y:physicalY/carry,scale:Math.max(MIN_SCALE,visualScale),pinchCarryScale:carry});
      }else if(this.data.drag)this.setData({drag:0});
    },
    settlePinch() {
      if(this.closed||this.disposed||this.activeMotion)return false;
      const {x,y,scale,pinchCarryScale}=this.data;
      const translation=this.constrain(x*pinchCarryScale,y*pinchCarryScale,scale);
      this.pinchHandoff=false;
      this.pinchMinimum=1;
      if(pinchCarryScale===1&&translation.x===x&&translation.y===y)return false;
      return this.startMotion('pinch-settle',{...translation,pinchCarryScale:1,...emptyDismiss,drag:0},ZOOM_MS);
    },
    beginSingle(touch, allowSwipe) {
      if(!allowSwipe)this.cancelTap();
      const {x,y,scale,pinchCarryScale} = this.data, handoff=this.pinchHandoff;
      this.gesture={kind:handoff||scale>MIN_SCALE?'pan':allowSwipe?'swipe':'ignored',handoff,carry:pinchCarryScale,point:point(touch),x,y,started:Date.now(),aligned:false,zoomDismiss:allowSwipe&&scale>MIN_SCALE&&!handoff,tapCandidate:allowSwipe&&!handoff};
    },
    finishTap(tap, now, started=now) {
      if(this.activeMotion||this.closed||this.disposed)return;
      const previous=this.lastTap, {position,scale,x,y}=this.data;
      if (this.tapTimer)clearTimeout(this.tapTimer);
      this.tapTimer=null;
      if (!previous || previous.position!==position || started-previous.at>DOUBLE_TAP_MS || distance(previous.point,tap)>DOUBLE_TAP_DISTANCE) {
        this.lastTap={point:tap,at:now,position};
        const pending=this.lastTap;
        this.tapTimer=setTimeout(()=>{
          this.tapTimer=null;
          if(this.lastTap===pending&&!this.gesture&&!this.activeMotion&&!this.closed&&!this.disposed&&this.data.position===position)this.onClose();
        },DOUBLE_TAP_MS+10);
        return;
      }
      this.cancelTap();
      if (this.data.states[position]!=='ready' && this.data.detailState!=='ready') return;
      const nextScale=scale>MIN_SCALE?MIN_SCALE:DOUBLE_TAP_SCALE, stage=this.stage;
      const originX=stage?stage.left+stage.width/2:tap.x, originY=stage?stage.top+stage.height/2:tap.y;
      const translation=this.constrain(tap.x-originX-(tap.x-originX-x)*nextScale/scale,
        tap.y-originY-(tap.y-originY-y)*nextScale/scale,nextScale);
      this.startMotion('zoom',{...translation,scale:nextScale,drag:0},ZOOM_MS);
    },
    onStageTap(event) {
      if (this.activeMotion||this.closed||this.disposed||event.target?.dataset?.control || Date.now()<(this.touchTapUntil||0)) return;
      const x=event.detail?.x, y=event.detail?.y;
      if (Number.isFinite(x) && Number.isFinite(y)) this.finishTap({x,y},Date.now());
    },
    onTouchStart(event) {
      this.armThumbs();
      if(this.closed||this.disposed)return;
      this.flushGestureFrame();
      if (this.closed||this.disposed||this.activeMotion) { this.gesture=null; this.cancelTap(); return; }
      if (event.target?.dataset?.control) { this.gesture=null; this.cancelTap(); return; }
      if(this.tapTimer)clearTimeout(this.tapTimer);
      this.tapTimer=null;
      const touches=event.touches||[];
      if (touches.length >= 2) this.beginPinch(touches);
      else if (touches.length === 1) this.beginSingle(touches[0],true);
    },
    onTouchMove(event) {
      if(this.activeMotion||this.closed||this.disposed)return;
      const touches=event.touches||[];
      let gesture=this.gesture;
      if (touches.length >= 2) {
        if (gesture?.kind !== 'pinch') { this.flushGestureFrame(); this.beginPinch(touches); gesture=this.gesture; }
        const a=point(touches[0]),b=point(touches[1]),center=midpoint(a,b);
        const value=clamp(gesture.scale*distance(a,b)/gesture.distance,gesture.minimum,MAX_SCALE);
        if(gesture.handoff){
          const carry=Math.min(1,value),scale=Math.max(MIN_SCALE,value);
          this.queueGestureFrame({x:(center.x-gesture.originX-gesture.anchorX*value)/carry,y:(center.y-gesture.originY-gesture.anchorY*value)/carry,scale,pinchCarryScale:carry});
        }else{
          const scale=value<1.02?MIN_SCALE:value;
          const translation=this.constrain(center.x-gesture.originX-gesture.anchorX*scale,center.y-gesture.originY-gesture.anchorY*scale,scale);
          this.queueGestureFrame({...translation,scale});
        }
      } else if (touches.length === 1 && gesture) {
        if (gesture.kind === 'pinch') { this.flushGestureFrame(); this.beginSingle(touches[0],false); return; }
        const current=point(touches[0]), dx=current.x-gesture.point.x, dy=current.y-gesture.point.y;
        const moved=Math.hypot(dx,dy)>SWIPE_SLOP;
        if (moved) { gesture.tapCandidate=false; this.cancelTap(); }
        if(gesture.kind==='pan'&&gesture.zoomDismiss&&!gesture.aligned&&moved){
          gesture.aligned=true;
          const {vertical}=this.data;
          const along=vertical?dy:dx,across=vertical?dx:dy;
          if(Math.abs(across)>=Math.abs(along)*1.2)gesture.edgeAxis='across';
          else if(Math.abs(along)>=Math.abs(across)*1.2)gesture.edgeAxis='along';
        }
        if (gesture.kind === 'pan') {
          if(gesture.handoff)this.queueGestureFrame({x:gesture.x+dx/gesture.carry,y:gesture.y+dy/gesture.carry});
          else{
            const rawX=gesture.x+dx,rawY=gesture.y+dy,bounded=this.constrain(rawX,rawY,this.data.scale);
            const {vertical,axisSign,photos}=this.data;
            const along=(vertical?rawY-bounded.y:rawX-bounded.x)*axisSign,across=vertical?rawX-bounded.x:rawY-bounded.y;
            const patch={...bounded,...emptyDismiss,drag:0};
            gesture.edgeKind='';
            if(gesture.zoomDismiss&&gesture.edgeAxis==='along'&&photos.length>1&&Math.abs(along)>SWIPE_SLOP){
              const span=(vertical?this.data.stageHeight:this.data.stageWidth)||360;
              gesture.edgeKind='swipe';
              Object.assign(patch,{drag:clamp(along,-span,span),dragSide:this.data.reverseSwipe?(along>0?1:-1):(along>0?-1:1)});
            }else if(gesture.zoomDismiss&&gesture.edgeAxis==='across'&&Math.abs(across)>SWIPE_SLOP){
              const span=(vertical?this.data.stageWidth:this.data.stageHeight)||600,offset=clamp(across,-span,span);
              gesture.edgeKind='dismiss';
              gesture.dismissVertical=!vertical;
              Object.assign(patch,{dismissX:vertical?offset:0,dismissY:vertical?0:offset,dismissProgress:Math.abs(offset)/span});
            }
            this.queueGestureFrame(patch);
          }
        }
        if (gesture.kind === 'swipe' || gesture.kind === 'dismiss') {
          const dismissVertical=gesture.dismissVertical??!this.data.vertical;
          const along=(this.data.vertical?dy:dx)*this.data.axisSign,across=dismissVertical?dy:dx;
          if (!gesture.aligned && Math.max(Math.abs(along),Math.abs(across)) >= SWIPE_SLOP) {
            if(Math.abs(across)>=Math.abs(along)*1.2)gesture.kind='dismiss';
            else if(Math.abs(along)>=Math.abs(across)*1.2){if(this.data.photos.length<2){gesture.kind='ignored';return;}}
            else return;
            gesture.aligned=true;
          }
          if (gesture.aligned) {
            if(gesture.kind==='dismiss'){
              const span=(dismissVertical?this.data.stageHeight:this.data.stageWidth)||600;
              const offset=clamp(across,-span,span);
              this.queueGestureFrame({dismissX:dismissVertical?0:offset,dismissY:dismissVertical?offset:0,dismissProgress:Math.abs(offset)/span});
            }else{
              const limit=(this.data.vertical?this.data.stageHeight:this.data.stageWidth)||360;
              this.queueGestureFrame({drag:clamp(along,-limit,limit),dragSide:this.data.reverseSwipe?(along>0?1:-1):(along>0?-1:1)});
            }
          }
        }
      }
    },
    onTouchEnd(event) {
      this.flushGestureFrame();
      this.touchTapUntil=Date.now()+DOUBLE_TAP_MS;
      if(this.activeMotion||this.closed||this.disposed)return;
      const touches=event.touches||[];
      if (touches.length >= 2) { this.beginPinch(touches); return; }
      if (touches.length === 1) { this.beginSingle(touches[0],false); return; }
      if (this.pinchHandoff) {this.gesture=null;this.cancelTap();this.settlePinch();return;}
      const gesture=this.gesture, {drag,stageWidth,stageHeight,vertical} = this.data;
      this.gesture=null;
      if (gesture?.tapCandidate && Date.now()-gesture.started<=TAP_MAX_MS) {
        const tap=event.changedTouches?.[0]?point(event.changedTouches[0]):gesture.point;
        if (distance(tap,gesture.point)<=SWIPE_SLOP) {
          if (drag) this.setData({drag:0});
          this.finishTap(tap,Date.now(),gesture.started); return;
        }
      }
      this.cancelTap();
      if((gesture?.kind==='dismiss'||gesture?.edgeKind==='dismiss')&&gesture.aligned){
        const dismissVertical=gesture.dismissVertical??!vertical;
        const span=(dismissVertical?stageHeight:stageWidth)||600,offset=dismissVertical?this.data.dismissY:this.data.dismissX;
        const threshold=Date.now()-gesture.started<240?Math.max(52,span*.12):Math.max(80,span*.22);
        if(Math.abs(offset)>=threshold){this.closePreview(true,dismissVertical);return;}
      }
      if ((gesture?.kind === 'swipe'||gesture?.edgeKind==='swipe') && gesture.aligned) {
        const threshold=Date.now()-gesture.started<240?36:Math.max(56,(vertical?stageHeight:stageWidth)*.18);
        if (Math.abs(drag) >= threshold) { this.step(this.stepFromDrag(drag)); return; }
      }
      this.returnToRest();
    },
    onTouchCancel() { this.flushGestureFrame();this.gesture=null; this.cancelTap(); this.touchTapUntil=Date.now()+DOUBLE_TAP_MS; this.returnToRest(); }
  }
});
