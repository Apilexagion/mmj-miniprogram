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
  data: { ...blank, sheetHeight:420, bodyHeight:300, safeBottom:0, fullAccess:false,accessError:'',applyOpen:false,applyBusy:false,applyCode:'',applyError:'' },
  lifetimes: {
    attached() { this.drawerReady=true;this.sequence=0;this.favoriteSequence=0;this.history=[];this.setMetrics();this.unsubscribe=session.subscribe(()=>{if(this.data.fullAccess){this.clearProtected();this.setData({fullAccess:false,gallery:[]});if(this.opened&&this.data.hostVisible)this.load();}this.favoriteSequence++;this.setData({loggedIn:!!identity(),favoriteKnown:null,favoriteBusy:false,favoriteError:''});if(this.opened&&this.data.hostVisible)this.loadFavorite();});this.unsubscribeFavorites=favorites.subscribe(()=>{if(this.opened&&this.data.hostVisible&&!this.data.loading&&!this.data.favoriteBusy)this.loadFavorite();}); },
    detached() {this.suspend();this.drawerReady=false;if(this.unsubscribe)this.unsubscribe();if(this.unsubscribeFavorites)this.unsubscribeFavorites();}
  },
  methods: {
    setMetrics() {const w=wx.getWindowInfo();this.maximumHeight=Math.round(w.windowHeight*.85);this.setData({sheetHeight:Math.min(this.maximumHeight,420),bodyHeight:Math.min(this.maximumHeight,420)-120,safeBottom:w.safeArea?Math.max(0,w.screenHeight-w.safeArea.bottom):0});},
    publicTarget() {return this.data.targetId?{type:this.data.type,id:this.data.targetId,title:this.data.title}:null;},
    open(target, nested=false) {
      if(!['materials','plans'].includes(target.type)||!session.validId(target.id))return;
      if(nested&&this.publicTarget()) {this.history.push(this.publicTarget());if(this.history.length>10)this.history.shift();} else if(!nested)this.history=[];
      this.stopVideos();this.opened=true;this.sequence++;this.favoriteSequence++;
      this.setData({...blank,type:target.type,targetId:target.id,title:typeof target.title==='string'&&target.title?target.title:'正在加载详情',loading:true,loggedIn:!!identity(),hasBack:!!this.history.length});
      this.started=Date.now();this.measure();this.load();
    },
    async load() {
      const seq=++this.sequence,type=this.data.type,id=this.data.targetId;
      this.clearProtected();this.setData({applyBusy:false,loading:true,error:'',fullAccess:false,accessError:'',applyOpen:false,applyCode:'',applyError:''});
      try {
        let detail,display,attributes=[],related=[],labels=[],relatedError='';
        if(type==='materials') {
          const result=await Promise.all([materials.detail(id),materials.catalog().catch(()=>null)]);
          detail=result[0];display=media.gallery(detail,type);attributes=materials.attributes(detail,result[1]);
          try{const linked=await request('/contents/materials/'+id+'/plans');related=linked.data.items.map(row=>{if(!session.validId(row.id)||row.type!=='plans'||row.state!=='normal'||typeof row.title!=='string')throw Error('关联响应无效');const pictures=media.gallery(row,'plans');return {id:row.id,title:row.title,type:'plans',coverUrl:pictures.images[0]?.url||'',coverFailed:false};});}catch(_){relatedError='关联方案暂未加载，请重试';}
          labels=[detail.categoryName,detail.brandName,...detail.tags.map(row=>row.name)].filter(Boolean);
        } else {
          detail=await designs.detail('plans',id);display=detail;
          if(identity())try{const access=await designs.access(id);if(access.authorized){const full=await designs.full(id);const fullMedia=await protectedMedia.load(full,()=>this.opened&&seq===this.sequence&&this.data.hostVisible,file=>{if(!this.protectedFiles)this.protectedFiles=[];this.protectedFiles.push(file);});if(this.opened&&seq===this.sequence){detail=full;display=fullMedia;this.setData({fullAccess:true});}}}catch(e){if(this.opened&&seq===this.sequence)this.setData({accessError:'完整资料暂不可读取，可继续浏览公开预览'});}
          related=detail.materials.map(row=>({...row,type:'materials'}));labels=detail.tags.map(row=>row.name);
        }
        if(!this.opened||seq!==this.sequence||!this.data.hostVisible)return;
        const gallery=[...display.images.map(row=>({...row,kind:'image'})),...display.videos.map(row=>({...row,kind:'video'}))];
        this.setData({title:detail.title,description:detail.description,labels:[...new Set(labels)],attributes,related,relatedError,gallery,loading:false});
        historyStore.record({type,id,title:detail.title});this.detailReadyMs=Date.now()-this.started;this.loadFavorite();this.measure();
      } catch(e) {if(this.opened&&seq===this.sequence){this.setData({loading:false,error:e.status===404?'内容不存在或已下架':e.message||'详情暂未加载，请重试',gallery:[],related:[]});this.measure();}}
    },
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
      if(this.data.applyBusy)return;const seq=this.sequence,id=this.data.targetId;
      this.setData({applyOpen:true,applyBusy:true,applyError:'',applyCode:''});this.measure();
      try{if(auth.isSignedOut())await auth.login();else await auth.ensure();await auth.validate();const code=session.getSession()?.user.accountCode;if(this.opened&&seq===this.sequence&&this.data.applyOpen){if(!/^\d{6}$/.test(code||''))throw Error('客户编号暂未读取');this.setData({applyCode:code});}}
      catch(e){if(this.opened&&seq===this.sequence&&this.data.applyOpen)this.setData({applyError:e.message||'暂未取得客户编号，可取消返回'});}
      finally{if(seq===this.sequence){this.setData({applyBusy:false});this.measure();}}
    },
    onCancelApply(){this.setData({applyOpen:false,applyCode:'',applyError:''});this.measure();},
    onCopyApplication(){if(/^\d{6}$/.test(this.data.applyCode))wx.setClipboardData({data:'客户编号：'+this.data.applyCode+'\n设计方案：'+this.data.title,success:()=>wx.showToast({title:'已复制',icon:'success'})});},
    onContactError(){this.setData({applyError:'微信客服暂未打开，请稍后再试'});},
    clearProtected(){for(const file of this.protectedFiles||[])protectedMedia.remove(file);this.protectedFiles=[];},
    onRelatedImageError(event) {const i=Number(event.currentTarget.dataset.index);if(Number.isInteger(i)&&i>=0&&i<this.data.related.length)this.setData({['related['+i+'].coverFailed']:true});},
    onBack() {const previous=this.history.pop();if(!previous)return this.onClose();const saved=this.history.slice();this.open(previous);this.history=saved;this.setData({hasBack:!!saved.length});},
    onClose() {this.dismiss();this.triggerEvent('close');},
    onRetry() {this.load();},
    onMediaStep(event) {const n=this.data.gallery.length;if(!n)return;this.stopVideos();this.setData({mediaIndex:(this.data.mediaIndex+Number(event.currentTarget.dataset.step)+n)%n});},
    onMediaDot(event) {const i=Number(event.currentTarget.dataset.index);if(Number.isInteger(i)&&i>=0&&i<this.data.gallery.length){this.stopVideos();this.setData({mediaIndex:i});}},
    onMediaChange(event) {if(event.target.id!=='detail-media')return;this.stopVideos();this.setData({mediaIndex:event.detail.current});},
    onMediaError(event) {const i=Number(event.currentTarget.dataset.index);if(Number.isInteger(i)&&i>=0&&i<this.data.gallery.length)this.setData({['gallery['+i+'].failed']:true});},
    onVideoPlay(event) {const index=Number(event.currentTarget.dataset.index);if(!this.opened||!this.data.hostVisible||index!==this.data.mediaIndex)this.stopVideos();else this.data.gallery.forEach((row,i)=>{if(row.kind==='video'&&i!==index){try{wx.createVideoContext('drawer-video-'+row.id,this).pause();}catch(_){}}});},
    onVideoTime(event) {this.lastVideoPlayback={id:event.currentTarget.dataset.id,time:event.detail.currentTime,at:Date.now()};},
    onVideoPause(event) {this.lastVideoPause={id:event.currentTarget.dataset.id,at:Date.now()};},
    stopVideos() {for(const row of this.data.gallery||[])if(row.kind==='video'){try{wx.createVideoContext('drawer-video-'+row.id,this).stop();}catch(_){}}},
    onPreview(event) {const row=this.data.gallery[Number(event.currentTarget.dataset.index)];if(row&&row.kind==='image'&&!row.failed)wx.previewImage({current:row.url,urls:this.data.gallery.filter(v=>v.kind==='image'&&!v.failed).map(v=>v.url)});},
    suspend() {this.stopVideos();this.clearProtected();this.sequence++;this.favoriteSequence++;this.setData({favoriteBusy:false});},
    dismiss() {this.opened=false;this.suspend();},
    resume() {if(!this.opened)return;if(this.data.loading||this.data.type==='plans')this.load();else this.loadFavorite();},
    reset() {this.suspend();this.opened=false;this.history=[];this.setData({...blank});}
  }
});
