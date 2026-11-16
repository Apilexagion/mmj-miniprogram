const materials = require('../../services/materials');
const designs = require('../../services/designs');
const media = require('../../utils/content-media');
const favorites = require('../../services/favorites');
const session = require('../../utils/session');
const historyStore=require('../../utils/browse-history');
const {request}=require('../../utils/request');
const auth=require('../../utils/auth');
const protectedMedia=require('../../utils/protected-media');
const identity = () => session.getSession()?.token || '';
const blank = { loading:false, error:'', type:'', targetId:'', title:'正在加载详情', description:'', labels:[], attributes:[], gallery:[], related:[], relatedError:'', mediaIndex:0, scrollTop:0, favoriteKnown:null, favoriteBusy:false, favoriteError:'', loggedIn:false, hasBack:false };
Component({
  properties: { hostVisible:{type:Boolean,value:false,observer(value){if(!this.drawerReady)return;if(!value)this.suspend();else if(this.opened)this.resume();}} },
  data: { ...blank, sheetHeight:420, bodyHeight:300, safeBottom:0, fullAccess:false,fullLoading:false,accessError:'',applyBusy:false,applyCode:'',applyError:'',contactFallback:false },
  lifetimes: {
    attached() { this.drawerReady=true;this.sequence=0;this.favoriteSequence=0;this.history=[];this.drawerIdentity=identity();this.setMetrics();this.unsubscribe=session.subscribe(()=>{const next=identity(),changed=next!==this.drawerIdentity;this.drawerIdentity=next;if(changed&&this.data.type==='plans'){this.clearProtected();this.setData({fullAccess:false,gallery:[]});if(this.opened&&this.data.hostVisible)this.load();}this.favoriteSequence++;this.setData({loggedIn:!!identity(),favoriteKnown:null,favoriteBusy:false,favoriteError:''});if(this.opened&&this.data.hostVisible)this.loadFavorite();});this.unsubscribeFavorites=favorites.subscribe(()=>{if(this.opened&&this.data.hostVisible&&!this.data.loading&&!this.data.favoriteBusy)this.loadFavorite();}); },
    detached() {this.suspend();this.drawerReady=false;if(this.unsubscribe)this.unsubscribe();if(this.unsubscribeFavorites)this.unsubscribeFavorites();}
  },
  methods: {
    setMetrics() {const w=wx.getWindowInfo();this.maximumHeight=Math.round(w.windowHeight*.85);this.setData({sheetHeight:Math.min(this.maximumHeight,420),bodyHeight:Math.min(this.maximumHeight,420)-120,safeBottom:w.safeArea?Math.max(0,w.screenHeight-w.safeArea.bottom):0});},
    publicTarget() {return this.data.targetId?{type:this.data.type,id:this.data.targetId,title:this.data.title}:null;},
    open(target, nested=false) {
      if(!['materials','plans'].includes(target.type)||!session.validId(target.id))return;
      if(nested&&this.publicTarget()) {this.history.push(this.publicTarget());if(this.history.length>10)this.history.shift();} else if(!nested)this.history=[];
      this.stopVideos();this.publicPlan=null;this.firstContentMs=null;this.opened=true;this.sequence++;this.favoriteSequence++;
      this.setData({...blank,type:target.type,targetId:target.id,title:typeof target.title==='string'&&target.title?target.title:'正在加载详情',loading:true,loggedIn:!!identity(),hasBack:!!this.history.length});
      this.started=Date.now();this.imageTimings=[];this.mediaSwitches=[];this.mediaTransfers=[];this.mediaFrames=[];this.measure();this.load();
    },
    async load() {
      const seq=++this.sequence,type=this.data.type,id=this.data.targetId;
      this.clearProtected();this.setData({applyBusy:false,loading:true,error:'',fullAccess:false,fullLoading:false,accessError:'',applyCode:session.getSession()?.user.accountCode||'',applyError:''});
      if(type==='plans')return this.loadPlan(seq,id);
      try {
        let detail,display,attributes=[],related=[],labels=[],relatedError='';
        if(type==='materials') {
          const result=await Promise.all([materials.detail(id),materials.catalog().catch(()=>null)]);
          detail=result[0];display=media.gallery(detail,type);attributes=materials.attributes(detail,result[1]);
          try{const linked=await request('/contents/materials/'+id+'/plans');related=linked.data.items.map(row=>{if(!session.validId(row.id)||row.type!=='plans'||row.state!=='normal'||typeof row.title!=='string')throw Error('关联响应无效');const pictures=media.gallery(row,'plans');return {id:row.id,title:row.title,type:'plans',coverUrl:pictures.images[0]?.url||'',coverFailed:false};});}catch(_){relatedError='关联方案暂未加载，请重试';}
          labels=[detail.categoryName,detail.brandName,...detail.tags.map(row=>row.name)].filter(Boolean);
        }
        if(!this.opened||seq!==this.sequence||!this.data.hostVisible)return;
        const gallery=[...display.images.map(row=>({...row,kind:'image'})),...display.videos.map(row=>({...row,kind:'video'}))];
        this.setData({title:detail.title,description:detail.description,labels:[...new Set(labels)],attributes,related,relatedError,gallery,loading:false});
        historyStore.record({type,id,title:detail.title});this.detailReadyMs=Date.now()-this.started;this.loadFavorite();this.measure();
      } catch(e) {if(this.opened&&seq===this.sequence){this.setData({loading:false,error:e.status===404?'内容不存在或已下架':e.message||'详情暂未加载，请重试',gallery:[],related:[]});this.measure();}}
    },
    async loadPlan(seq,id){
      const saved=identity(),scope={cancelled:false,tasks:new Set()};this.requestScope=scope;
      const current=()=>this.opened&&seq===this.sequence&&this.data.hostVisible&&identity()===saved;
      // 权限请求与公开元数据并行；拒绝不能阻塞公开内容或形成未处理的Promise。
      const permission=saved?designs.access(id,scope).then(data=>({data}),error=>({error})):Promise.resolve({data:{authorized:false}});
      try{
        const detail=await designs.detail('plans',id,scope);if(!current())return;
        this.publicPlan=detail;
        this.renderPlan(detail,false);
        this.loadFavorite();historyStore.record({type:'plans',id,title:detail.title});
        this.setData({fullLoading:!!saved});
        const result=await permission;if(!current())return;
        if(result.error)throw result.error;
        if(/^\d{6}$/.test(result.data.accountCode||''))this.setData({applyCode:result.data.accountCode});
        if(!result.data.authorized){this.setData({fullLoading:false});return;}
        const full=await designs.full(id,scope);if(!current())return;
        this.privateMedia=protectedMedia.create(current,()=>this.revokeView(),file=>{
          if(!current())return;const patch={};this.data.gallery.forEach((row,i)=>{if(row.url===file){patch['gallery['+i+'].url']='';patch['gallery['+i+'].decoded']=false;patch['gallery['+i+'].playing']=false;}});if(Object.keys(patch).length)this.setData(patch);
        });
        this.lastAccessCheck=Date.now();this.renderPlan(full,true);
        // 仅前台详情存活期间复核；新媒体请求始终还由服务端再次鉴权。
        this.permissionTimer=setInterval(()=>this.checkAccess().catch(()=>{}),15000);
      }catch(e){if(!current()||e.code==='CANCELLED')return;if(this.publicPlan)this.setData({fullLoading:false,accessError:'加载失败，点击重试'});else this.setData({loading:false,error:'加载失败，点击重试'});this.measure();}
    },
    renderPlan(detail,full){
      const cover=this.publicPlan?.images[0],gallery=[...detail.images.map((row,i)=>({...row,kind:'image',remote:full?row.url:'',url:full?(row.id===cover?.id?cover.url:''):row.url,private:full,busy:false,near:i<=1,decoded:row.id===cover?.id&&!!this.data.gallery.find(old=>old.id===row.id)?.decoded})),...detail.videos.map((row,i)=>({...row,kind:'video',remote:row.url,url:'',poster:cover?.url||'',private:full,busy:false,playing:false,near:detail.images.length+i<=1}))];
      this.setData({title:detail.title,description:detail.description,labels:[...new Set(detail.tags.map(r=>r.name))],related:detail.materials.map(r=>({...r,type:'materials'})),gallery,mediaIndex:0,loading:false,fullAccess:full,fullLoading:false,accessError:''},()=>{if(!this.firstContentMs)this.firstContentMs=Date.now()-this.started;});
      this.detailReadyMs=Date.now()-this.started;this.scheduleImages();this.measure();
    },
    async checkAccess(){
      if(this.accessCheck)return this.accessCheck;
      const seq=this.sequence,id=this.data.targetId;
      this.accessCheck=designs.access(id,this.requestScope).then(value=>{
        if(!this.opened||seq!==this.sequence)return false;
        if(!value.authorized){this.revokeView();return false;}this.lastAccessCheck=Date.now();return true;
      }).catch(e=>{if(seq===this.sequence&&this.opened&&e.code!=='CANCELLED')this.revokeView();return false;}).finally(()=>{this.accessCheck=null;});
      return this.accessCheck;
    },
    revokeView(){this.sequence++;this.stopVideos();this.clearProtected();if(this.opened&&this.publicPlan)this.renderPlan(this.publicPlan,false);},
    async loadFavorite() {
      const saved=identity(),seq=++this.favoriteSequence,type=this.data.type,id=this.data.targetId;
      this.setData({loggedIn:!!saved,favoriteKnown:null,favoriteError:''});if(!saved||!id||this.data.loading||this.data.error)return;
      const current=()=>this.opened&&this.data.hostVisible&&seq===this.favoriteSequence&&saved===identity()&&id===this.data.targetId&&type===this.data.type;
      try {
        for(let page=1;page<=3;page++){
          const result=await favorites.list({type,page});if(!current())return;
          if(result.items.some(row=>row.id===id&&row.available)){this.setData({favoriteKnown:true});return;}
          if(page*result.pageSize>=result.total){this.setData({favoriteKnown:false});return;}
        }
        if(current())this.setData({favoriteError:'收藏记录较多，状态尚未确认，请到我的收藏查看'});
      }catch(e){if(current())this.setData({favoriteError:e.message||'收藏状态暂未确认'});}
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
        if(!this.opened||!rows[0]||!rows[1]||!rows[2])return;const fixed=rows[1].height+rows[2].height;const height=Math.min(this.maximumHeight,Math.max(260,rows[0].height+fixed));this.setData({sheetHeight:height,bodyHeight:Math.max(100,height-fixed)});
      });});
    },
    onRelated(event) {const row=this.data.related.find(row=>row.id===event.currentTarget.dataset.id);if(row)this.open({type:row.type||'materials',id:row.id,title:row.title},true);},
    async onApply(){
      if(this.data.applyBusy)return;this.setData({applyBusy:true,applyError:''});
      try{if(auth.isSignedOut())await auth.login();else await auth.ensure();await auth.validate();const code=session.getSession()?.user.accountCode;if(this.opened){if(!/^\d{6}$/.test(code||''))throw Error('客户编号暂未读取');this.setData({applyCode:code});}}
      catch(e){if(this.opened)this.setData({applyError:e.message||'暂未取得客户编号，请重试'});}
      finally{if(this.opened)this.setData({applyBusy:false});}
    },
    onApplyContact(){this.onCopyApplication();},
    onCopyApplication(){const code=session.getSession()?.user.accountCode;if(/^\d{6}$/.test(code||'')&&code===this.data.applyCode)wx.setClipboardData({data:'客户编号：'+code,fail:()=>this.setData({contactFallback:true,applyError:'复制失败，请重试'})});else this.setData({applyCode:'',applyError:'客户编号已变化，请重试'});},
    onContactError(){this.setData({contactFallback:true,applyError:'微信客服暂未打开，请重试'});},
    clearProtected(){clearInterval(this.permissionTimer);this.permissionTimer=null;this.privateMedia?.dispose();this.privateMedia=null;if(this.requestScope){this.requestScope.cancelled=true;for(const task of this.requestScope.tasks)task.abort();this.requestScope.tasks.clear();}this.requestScope=null;this.accessCheck=null;},
    onRelatedImageError(event) {const i=Number(event.currentTarget.dataset.index);if(Number.isInteger(i)&&i>=0&&i<this.data.related.length)this.setData({['related['+i+'].coverFailed']:true});},
    onBack() {const previous=this.history.pop();if(!previous)return this.onClose();const saved=this.history.slice();this.open(previous);this.history=saved;this.setData({hasBack:!!saved.length});},
    onClose() {this.dismiss();this.triggerEvent('close');},
    onRetry() {this.load();},
    selectMedia(i){if(!Number.isInteger(i)||i<0||i>=this.data.gallery.length)return;if(i===this.data.mediaIndex)return this.scheduleImages();this.stopVideos();this.mediaSwitches.push({index:i,id:this.data.gallery[i].id,at:Date.now(),alreadyDecoded:!!this.data.gallery[i].decoded});this.setData({mediaIndex:i},()=>this.scheduleImages());},
    onMediaStep(event) {const n=this.data.gallery.length;if(n)this.selectMedia((this.data.mediaIndex+Number(event.currentTarget.dataset.step)+n)%n);},
    onMediaDot(event) {this.selectMedia(Number(event.currentTarget.dataset.index));},
    onMediaChange(event) {if(event.target.id==='detail-media')this.selectMedia(event.detail.current);},
    onMediaSettled(event){if(event.target.id!=='detail-media')return;const i=event.detail.current,last=this.mediaSwitches.filter(x=>x.index===i).at(-1);this.mediaFrames=this.mediaFrames||[];this.mediaFrames.push({index:i,at:Date.now(),sinceSwitch:last?Date.now()-last.at:null,decoded:!!this.data.gallery[i]?.decoded});},
    onBodyScroll(event){if(event.detail.scrollTop<220)this.scheduleImages();else this.stopVideos();},
    scheduleImages(){
      if(!this.opened)return;const current=this.data.mediaIndex,patch={};
      this.data.gallery.forEach((row,i)=>{const near=Math.abs(i-current)<=1;if(row.near!==near)patch['gallery['+i+'].near']=near;});
      if(Object.keys(patch).length)this.setData(patch);
      for(const i of [current-1,current+1,current]){const row=this.data.gallery[i];if(row?.private&&row.kind==='image'&&row.url)this.privateMedia?.touch(this.thumbnailFor(row));}
      const nearURLs=[];for(const i of [current,current+1,current-1]){const row=this.data.gallery[i];if(row?.private&&row.kind==='image')nearURLs.push(this.thumbnailFor(row));else if(i===current&&row?.private&&row.kind==='video'&&(row.busy||row.playing))nearURLs.push(row.remote);}this.privateMedia?.retain(nearURLs);
      // 按当前、下一张、上一张调度；视频绝不进入图片预加载队列。
      for(const i of [current,current+1,current-1]){
        const row=this.data.gallery[i];if(!row?.private||row.kind!=='image'||row.url||row.busy||row.failed)continue;
        // 老API仅允许已知<=128KB的小图兼容；大图必须走1280预览，绝不回退高清。
        const url=this.thumbnailFor(row);
        this.loadPrivate(i,url,false);
      }
      // 缓存显示不再串行等待鉴权；新媒体请求由服务端逐次校验，前台继续有界复核。
      if(this.data.fullAccess&&Date.now()-(this.lastAccessCheck||0)>10000)this.checkAccess().catch(()=>{});
    },
    thumbnailFor(row){return row.previewUrl||(row.sizeBytes>0&&row.sizeBytes<=131072?row.remote:row.remote+'&size=screen');},
    async loadPrivate(i,url,video){
      const seq=this.sequence,row=this.data.gallery[i];if(!row||!this.privateMedia)return;
      this.setData({['gallery['+i+'].busy']:true,['gallery['+i+'].failed']:false});
      const started=Date.now(),cached=this.privateMedia.has(url);
      try{if(video&&!await this.checkAccess())return;if(video&&i!==this.data.mediaIndex){this.setData({['gallery['+i+'].busy']:false});return;}const file=await this.privateMedia.get(url,{video});if(!this.opened||seq!==this.sequence)return;this.mediaTransfers=this.mediaTransfers||[];let bytes=null;try{bytes=wx.getFileSystemManager().statSync(file).size;}catch(_){}this.mediaTransfers.push({id:row.id,kind:row.kind,startedAt:started,readyAt:Date.now(),elapsed:Date.now()-started,bytes,cached});this.setData({['gallery['+i+'].url']:file,['gallery['+i+'].busy']:false,['gallery['+i+'].playing']:video&&i===this.data.mediaIndex},()=>{if(video&&i===this.data.mediaIndex)wx.nextTick(()=>{if(this.opened&&seq===this.sequence&&i===this.data.mediaIndex)wx.createVideoContext('drawer-video-'+row.id,this).play();});});return file;}
      catch(e){if(seq===this.sequence&&this.opened){this.setData({['gallery['+i+'].busy']:false,['gallery['+i+'].failed']:e.code!=='CANCELLED'});if(e.code==='CANCELLED'&&row.kind==='image'&&this.data.gallery[i]?.near)wx.nextTick(()=>{if(seq===this.sequence&&this.opened)this.scheduleImages();});}}
    },
    async onPlayVideo(event){const i=Number(event.currentTarget.dataset.index),row=this.data.gallery[i];if(row?.kind!=='video'||row.busy||i!==this.data.mediaIndex)return;if(row.private)await this.loadPrivate(i,row.remote,true);else this.setData({['gallery['+i+'].failed']:false},()=>wx.nextTick(()=>wx.createVideoContext('drawer-video-'+row.id,this).play()));},
    onImageLoad(event){const i=Number(event.currentTarget.dataset.index),row=this.data.gallery[i];if(!row)return;this.setData({['gallery['+i+'].decoded']:true});this.imageTimings.push({id:row.id,index:i,at:Date.now(),sinceOpen:Date.now()-this.started,width:event.detail.width,height:event.detail.height,current:i===this.data.mediaIndex});},
    onRetryMedia(event){const i=Number(event.currentTarget.dataset.index),row=this.data.gallery[i];if(!row)return;this.setData({['gallery['+i+'].failed']:false,['gallery['+i+'].busy']:false});if(row.kind==='image'){this.setData({['gallery['+i+'].url']:''},()=>this.scheduleImages());}else this.onPlayVideo(event);},
    onVideoReady(event){const i=Number(event.currentTarget.dataset.index),row=this.data.gallery[i];if(this.opened&&i===this.data.mediaIndex&&row?.playing)wx.createVideoContext('drawer-video-'+row.id,this).play();},
    onMediaError(event) {const i=Number(event.currentTarget.dataset.index),row=this.data.gallery[i];if(row?.private&&row.kind==='video'&&!row.playing)return;if(Number.isInteger(i)&&i>=0&&i<this.data.gallery.length)this.setData({['gallery['+i+'].failed']:true});},
    onVideoPlay(event) {const index=Number(event.currentTarget.dataset.index);if(!this.opened||!this.data.hostVisible||index!==this.data.mediaIndex)this.stopVideos();else this.data.gallery.forEach((row,i)=>{if(row.kind==='video'&&i!==index){try{wx.createVideoContext('drawer-video-'+row.id,this).pause();}catch(_){}}});},
    onVideoTime(event) {this.lastVideoPlayback={id:event.currentTarget.dataset.id,time:event.detail.currentTime,at:Date.now()};},
    onVideoPause(event) {this.lastVideoPause={id:event.currentTarget.dataset.id,at:Date.now()};},
    stopVideos() {const patch={};(this.data.gallery||[]).forEach((row,i)=>{if(row.kind==='video'){try{wx.createVideoContext('drawer-video-'+row.id,this).stop();}catch(_){}if(row.private)patch['gallery['+i+'].playing']=false;}});if(Object.keys(patch).length)this.setData(patch);},
    async onPreview(event) {const i=Number(event.currentTarget.dataset.index),row=this.data.gallery[i];if(!row||row.kind!=='image'||row.busy)return;if(!row.private){if(row.url)wx.previewImage({current:row.url,urls:this.data.gallery.filter(r=>r.kind==='image'&&!r.private&&!r.failed).map(r=>r.url)});return;}const seq=this.sequence;try{if(!await this.checkAccess())return;const file=await this.privateMedia.get(row.remote,{pin:true});if(this.opened&&seq===this.sequence)wx.previewImage({current:file,urls:[file]});}catch(e){if(seq===this.sequence&&e.code!=='CANCELLED')wx.showToast({title:'加载失败，点击重试',icon:'none'});}},
    suspend() {this.stopVideos();this.clearProtected();this.sequence++;this.favoriteSequence++;this.setData({favoriteBusy:false,...(this.data.type==='plans'?{fullAccess:false,gallery:[],description:this.publicPlan?.description||''}:{})});},
    dismiss() {this.opened=false;this.suspend();},
    resume() {if(!this.opened)return;if(this.data.loading||this.data.type==='plans')this.load();else this.loadFavorite();},
    reset() {this.suspend();this.opened=false;this.history=[];this.setData({...blank});}
  }
});
