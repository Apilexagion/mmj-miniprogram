const {updateMainLayout}=require('../../utils/main-layout');
const favorites=require('../../services/favorites');
const session=require('../../utils/session');
const designAccess=require('../../utils/design-access');
const auth=require('../../utils/auth');
const {openMain}=require('../../utils/main-link');
const token=()=>session.getSession()?.token||'';
const empty={items:[],flowHeight:0,total:0,page:0,hasMore:false,loading:false,loadingMore:false,error:'',failedRead:'',restoreError:'',cancelBusy:false};
Page({
 data:{...empty,loggedIn:false,hostVisible:false,detailOpen:false,safeBottom:0,type:''},
 onLoad(options={}){updateMainLayout(this);this.sequence=0;this.identity=token();if(['materials','plans','cases'].includes(options.type)&&!(options.type==='plans'&&!designAccess.canViewDesigns()))this.setData({type:options.type});
  this.unsubscribe=session.subscribe(()=>{const next=token();if(next===this.identity)return;this.identity=next;this.sequence++;this.cancelListRead();this.flow=null;this.selectComponent('#detail-drawer')?.reset();this.setData({...empty,detailOpen:false,loggedIn:!!next});if(this.visible&&next)this.reload();});
  this.unsubscribeFavorites=favorites.subscribe(()=>{this.dirty=true;if(this.visible&&!this.data.cancelBusy&&!this.data.detailOpen)this.reload();});},
 onShow(){this.visible=true;this.setData({hostVisible:true,loggedIn:!!token()});if(!this.data.page||this.dirty||Date.now()-(this.listLoadedAt||0)>300000)return this.reload();return this.resumeList();},
 onHide(){this.visible=false;this.cancelListRead();this.setData({hostVisible:false});this.selectComponent('#detail-drawer')?.suspend();},
 onUnload(){this.visible=false;this.cancelListRead();this.flow=null;this.unsubscribe?.();this.unsubscribeFavorites?.();},
 onResize(){updateMainLayout(this);this.resizeFlow();this.selectComponent('#detail-drawer')?.setMetrics();},
 query(page){return {page,...(this.data.type?{type:this.data.type}:{})};},
 ...require('../../utils/catalog-list').catalogList({
  async catalog(){await auth.ensure();this.setData({loggedIn:!!token()});return {directory:null,patch:{}};},
  list:(query,scope)=>favorites.list(query,scope),card:row=>row
 }),
 onPullDownRefresh(){return this.reload();},onReachBottom(){return this.loadMore();},
 async onLogin(){try{await auth.login();return this.reload();}catch(e){this.setData({error:e.message});}},
 onNav(e){openMain(e.detail.key);},onBack(){if(getCurrentPages().length>1)wx.navigateBack();else openMain('profile');},onBrowse(){openMain('materials');},
 onOpen(e){const row=this.data.items.find(x=>x.key===e.currentTarget.dataset.key);if(!row?.available)return;if(row.type==='plans'&&!designAccess.canViewDesigns())return;if(row.type==='cases'){wx.navigateTo({url:'/pages/cases/detail?id='+row.id});return;}this.detailIdentity=token();this.setData({detailOpen:true},()=>this.selectComponent('#detail-drawer').open({type:row.type,id:row.id,title:row.title}));},
 onRefreshDirectory(e){const {type,id}=e.detail||{},drawer=this.selectComponent('#detail-drawer'),target=drawer?.publicTarget?.();if(!this.visible||!this.data.detailOpen||this.detailIdentity!==token()||!drawer?.data.unavailable||target?.type!==type||target?.id!==id)return;this.dirty=false;this.closeDetail();return this.reload();},
 closeDetail(){this.selectComponent('#detail-drawer')?.dismiss();this.setData({detailOpen:false});if(this.dirty){this.dirty=false;this.reload();}},onDrawerLeave(){this.closeDetail();},onDrawerAfterLeave(){if(!this.data.detailOpen)this.selectComponent('#detail-drawer')?.reset();},
 onCoverError(e){const index=this.data.items.findIndex(x=>x.key===e.currentTarget.dataset.key);if(index>=0)this.setData({['items['+index+'].coverFailed']:true});},
 async onCancel(e){if(this.data.cancelBusy)return;const row=this.data.items.find(x=>x.key===e.currentTarget.dataset.key),saved=token();if(!row||!saved)return;this.setData({cancelBusy:true,error:''});try{await favorites.set(row.type,row.id,false);if(saved!==token()||!this.visible)return;this.dirty=false;await this.reload();}catch(err){if(this.visible&&saved===token())this.setData({error:err.message});}finally{if(this.visible&&saved===token())this.setData({cancelBusy:false});}}
});
