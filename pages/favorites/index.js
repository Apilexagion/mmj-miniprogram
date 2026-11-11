const {updateMainLayout}=require('../../utils/main-layout');
const favorites=require('../../services/favorites');
const session=require('../../utils/session');
const auth=require('../../utils/auth');
const {openMain}=require('../../utils/main-link');
const token=()=>session.getSession()?.token||'';
const empty={items:[],materialItems:[],planItems:[],caseItems:[],total:0,page:0,hasMore:false,loading:false,loadingMore:false,error:'',cancelBusy:false};
Page({
 data:{...empty,loggedIn:false,hostVisible:false,detailOpen:false,safeBottom:0},
 onLoad(){updateMainLayout(this);this.sequence=0;this.identity=token();const w=wx.getWindowInfo();this.setData({safeBottom:w.safeArea?Math.max(0,w.screenHeight-w.safeArea.bottom):0});
  this.unsubscribe=session.subscribe(()=>{const t=token();if(t===this.identity)return;this.identity=t;this.sequence++;this.setData({...empty,loggedIn:!!t});if(this.visible&&t)this.reload();});
  this.unsubscribeFavorites=favorites.subscribe(()=>{this.dirty=true;if(this.visible&&!this.data.cancelBusy&&!this.data.detailOpen)this.reload();});},
 onShow(){this.visible=true;this.setData({hostVisible:true});this.reload();},
 onHide(){this.visible=false;this.sequence++;this.setData({...empty,hostVisible:false,loggedIn:false});this.selectComponent('#detail-drawer')?.suspend();},
 onUnload(){this.visible=false;this.sequence++;if(this.unsubscribe)this.unsubscribe();if(this.unsubscribeFavorites)this.unsubscribeFavorites();},
 groups(items){return {items,materialItems:items.filter(x=>x.type==='materials'),planItems:items.filter(x=>x.type==='plans'),caseItems:items.filter(x=>x.type==='cases')};},
 async reload(){const seq=++this.sequence;this.setData({loading:true,error:''});try{await auth.ensure();if(!this.visible||seq!==this.sequence)return;const saved=token(),result=await favorites.list();if(!this.visible||seq!==this.sequence||saved!==token())return;this.setData({...this.groups(result.items),loggedIn:true,total:result.total,page:1,hasMore:result.total>result.pageSize});this.dirty=false;}catch(e){if(this.visible&&seq===this.sequence)this.setData({...(!token()?empty:{}),error:e.message,loggedIn:!!token()});}finally{if(this.visible&&seq===this.sequence){this.setData({loading:false});wx.stopPullDownRefresh();}}},
 async loadMore(){if(!this.visible||this.data.loading||this.data.loadingMore||!this.data.hasMore)return;const seq=this.sequence,saved=token(),page=this.data.page+1;this.setData({loadingMore:true});try{const r=await favorites.list({page});if(!this.visible||seq!==this.sequence||saved!==token())return;const ids=new Set(this.data.items.map(x=>x.key));const items=this.data.items.concat(r.items.filter(x=>!ids.has(x.key)));this.setData({...this.groups(items),total:r.total,page,hasMore:page*r.pageSize<r.total});}catch(e){if(this.visible&&seq===this.sequence)this.setData({error:e.message});}finally{if(this.visible&&seq===this.sequence)this.setData({loadingMore:false});}},
 onPullDownRefresh(){return this.reload();},onReachBottom(){return this.loadMore();},
 async onLogin(){try{await auth.login();return this.reload();}catch(e){this.setData({error:e.message});}},
 onNav(e){openMain(e.detail.key);},onBack(){if(getCurrentPages().length>1)wx.navigateBack();else openMain('profile');},
 onBrowse(){openMain('materials');},
 onOpen(e){const row=this.data.items.find(x=>x.key===e.currentTarget.dataset.key);if(!row?.available)return;if(row.type==='cases'){wx.navigateTo({url:'/pages/cases/detail?id='+row.id});return;}this.setData({detailOpen:true},()=>this.selectComponent('#detail-drawer').open({type:row.type,id:row.id,title:row.title}));},
 closeDetail(){this.selectComponent('#detail-drawer')?.dismiss();this.setData({detailOpen:false});if(this.dirty)this.reload();},onDrawerLeave(){this.closeDetail();},onDrawerAfterLeave(){if(!this.data.detailOpen)this.selectComponent('#detail-drawer')?.reset();},
 onCoverError(e){const items=this.data.items.map(x=>x.key===e.currentTarget.dataset.key?{...x,coverFailed:true}:x);this.setData(this.groups(items));},
 async onCancel(e){if(this.data.cancelBusy)return;const key=e.currentTarget.dataset.key,row=this.data.items.find(x=>x.key===key),saved=token();if(!row||!saved)return;this.setData({cancelBusy:true,error:''});try{await favorites.set(row.type,row.id,false);if(saved!==token()||!this.visible)return;this.setData({...this.groups(this.data.items.filter(x=>x.key!==key)),total:Math.max(0,this.data.total-1)});this.dirty=false;if(this.data.hasMore)await this.reload();}catch(err){if(this.visible&&saved===token())this.setData({error:err.message});}finally{if(this.visible&&saved===token())this.setData({cancelBusy:false});}}
});
