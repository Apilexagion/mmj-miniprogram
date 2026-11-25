const {updateMainLayout}=require('../../utils/main-layout');
const favorites=require('../../services/favorites');
const session=require('../../utils/session');
const auth=require('../../utils/auth');
const {openMain}=require('../../utils/main-link');
const {createRequestScope,cancelRequestScope}=require('../../utils/request');
const token=()=>session.getSession()?.token||'';
const empty={items:[],materialItems:[],planItems:[],caseItems:[],total:0,page:0,hasMore:false,loading:false,loadingMore:false,error:'',cancelBusy:false};
Page({
 data:{...empty,loggedIn:false,hostVisible:false,detailOpen:false,safeBottom:0},
 onLoad(){updateMainLayout(this);this.sequence=0;this.identity=token();const w=wx.getWindowInfo();this.setData({safeBottom:w.safeArea?Math.max(0,w.screenHeight-w.safeArea.bottom):0});
  this.unsubscribe=session.subscribe(()=>{const t=token();if(t===this.identity)return;this.identity=t;this.sequence++;this.cancelListRequest();this.setData({...empty,loggedIn:!!t});if(this.visible&&t)this.reload();else if(this.visible)wx.stopPullDownRefresh();});
  this.unsubscribeFavorites=favorites.subscribe(()=>{this.dirty=true;if(this.visible&&!this.data.cancelBusy&&!this.data.detailOpen)this.reload();});},
 onShow(){this.visible=true;this.setData({hostVisible:true});this.reload();},
 onHide(){this.visible=false;this.sequence++;this.cancelListRequest();this.setData({...empty,hostVisible:false,loggedIn:false});this.selectComponent('#detail-drawer')?.suspend();},
 onUnload(){this.visible=false;this.sequence++;this.cancelListRequest();if(this.unsubscribe)this.unsubscribe();if(this.unsubscribeFavorites)this.unsubscribeFavorites();},
 groups(items){return {items,materialItems:items.filter(x=>x.type==='materials'),planItems:items.filter(x=>x.type==='plans'),caseItems:items.filter(x=>x.type==='cases')};},
 cancelListRequest(){cancelRequestScope(this.listScope);this.listScope=null;},
 async reload(){
  this.cancelListRequest();
  const seq=++this.sequence,scope=createRequestScope();
  this.listScope=scope;
  const current=()=>this.visible&&seq===this.sequence&&!scope.cancelled;
  this.setData({loading:true,loadingMore:false,error:''});
  try{
   await auth.ensure();
   if(!current())return;
   const saved=token(),result=await favorites.list({},scope);
   if(!current()||saved!==token())return;
   this.setData({...this.groups(result.items),loggedIn:true,total:result.total,page:1,hasMore:result.total>result.pageSize});
   this.dirty=false;
  }catch(e){
   if(current())this.setData({...(!token()?empty:{}),error:e.message,loggedIn:!!token()});
  }finally{
   if(this.listScope===scope)this.listScope=null;
   if(current()){this.setData({loading:false});wx.stopPullDownRefresh();}
  }
 },
 async loadMore(){
  if(!this.visible||this.data.loading||this.data.loadingMore||!this.data.hasMore)return;
  const seq=this.sequence,saved=token(),page=this.data.page+1,scope=createRequestScope();
  this.listScope=scope;
  const current=()=>this.visible&&seq===this.sequence&&!scope.cancelled&&saved===token();
  this.setData({loadingMore:true,error:''});
  try{
   const result=await favorites.list({page},scope);
   if(!current())return;
   // 收藏变化可能使后页返回同一记录；以新响应完整替换，不能保留已下架项的旧标题或署名。
   // Map更新既有key不改变其位置，新记录按响应顺序追加；不合并旧卡片字段。
   const byKey=new Map(this.data.items.map(x=>[x.key,x]));
   for(const item of result.items)byKey.set(item.key,item);
   const items=[...byKey.values()];
   this.setData({...this.groups(items),total:result.total,page,hasMore:page*result.pageSize<result.total});
  }catch(e){
   if(current())this.setData({error:e.message});
  }finally{
   if(this.listScope===scope)this.listScope=null;
   if(current())this.setData({loadingMore:false});
  }
 },
 onPullDownRefresh(){return this.reload();},onReachBottom(){return this.loadMore();},
 async onLogin(){try{await auth.login();return this.reload();}catch(e){this.setData({error:e.message});}},
 onNav(e){openMain(e.detail.key);},onBack(){if(getCurrentPages().length>1)wx.navigateBack();else openMain('profile');},
 onBrowse(){openMain('materials');},
 onOpen(e){const row=this.data.items.find(x=>x.key===e.currentTarget.dataset.key);if(!row?.available)return;if(row.type==='cases'){wx.navigateTo({url:'/pages/cases/detail?id='+row.id});return;}this.setData({detailOpen:true},()=>this.selectComponent('#detail-drawer').open({type:row.type,id:row.id,title:row.title}));},
 closeDetail(){this.selectComponent('#detail-drawer')?.dismiss();this.setData({detailOpen:false});if(this.dirty)this.reload();},onDrawerLeave(){this.closeDetail();},onDrawerAfterLeave(){if(!this.data.detailOpen)this.selectComponent('#detail-drawer')?.reset();},
 onCoverError(e){const items=this.data.items.map(x=>x.key===e.currentTarget.dataset.key?{...x,coverFailed:true}:x);this.setData(this.groups(items));},
 async onCancel(e){if(this.data.cancelBusy)return;const key=e.currentTarget.dataset.key,row=this.data.items.find(x=>x.key===key),saved=token();if(!row||!saved)return;this.setData({cancelBusy:true,error:''});try{await favorites.set(row.type,row.id,false);if(saved!==token()||!this.visible)return;this.setData({...this.groups(this.data.items.filter(x=>x.key!==key)),total:Math.max(0,this.data.total-1)});this.dirty=false;if(this.data.hasMore)await this.reload();}catch(err){if(this.visible&&saved===token())this.setData({error:err.message});}finally{if(this.visible&&saved===token())this.setData({cancelBusy:false});}}
});
