const {updateMainLayout}=require('../../utils/main-layout');
const favorites=require('../../services/favorites');
const session=require('../../utils/session');
const auth=require('../../utils/auth');
const {openMain}=require('../../utils/main-link');
const {createRequestScope,cancelRequestScope}=require('../../utils/request');
const token=()=>session.getSession()?.token||'';
const empty={items:[],total:0,page:0,windowStart:1,windowFull:false,hasMore:false,loading:false,loadingMore:false,error:'',cancelBusy:false};
Page({
 data:{...empty,loggedIn:false,hostVisible:false,detailOpen:false,safeBottom:0},
 onLoad(){updateMainLayout(this);this.sequence=0;this.identity=token();const w=wx.getWindowInfo();this.setData({safeBottom:w.safeArea?Math.max(0,w.screenHeight-w.safeArea.bottom):0});
  this.unsubscribe=session.subscribe(()=>{const t=token();if(t===this.identity)return;this.identity=t;this.sequence++;this.cancelListRequest();this.failedWindow=null;this.interruptedWindow=null;this.selectComponent('#detail-drawer')?.reset();this.setData({...empty,detailOpen:false,loggedIn:!!t});if(this.visible&&t)this.reload();else if(this.visible)wx.stopPullDownRefresh();});
  this.unsubscribeFavorites=favorites.subscribe(()=>{this.dirty=true;if(this.visible&&!this.data.cancelBusy&&!this.data.detailOpen)this.reload();});},
 onShow(){this.visible=true;this.setData({hostVisible:true});if(!this.data.page||this.dirty||Date.now()-(this.loadedAt||0)>300000)return this.reload();if(this.interruptedWindow){const start=this.interruptedWindow;this.interruptedWindow=null;return this.loadWindow(start);}if(this.interruptedMore){this.interruptedMore=false;return this.loadMore();}},
 onHide(){this.visible=false;this.sequence++;this.interruptedMore=this.data.loadingMore;this.cancelListRequest();this.setData({hostVisible:false,loading:false,loadingMore:false});this.selectComponent('#detail-drawer')?.suspend();},
 onUnload(){this.visible=false;this.sequence++;this.cancelListRequest();if(this.unsubscribe)this.unsubscribe();if(this.unsubscribeFavorites)this.unsubscribeFavorites();},
 groups(items){return {items};},
 cancelListRequest(){cancelRequestScope(this.listScope);this.listScope=null;},
 async reload(){
  this.failedWindow=null;this.interruptedWindow=null;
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
   this.setData({...this.groups(result.items),loggedIn:true,total:result.total,page:1,windowStart:1,windowFull:false,hasMore:result.total>result.pageSize});
   this.dirty=false;this.loadedAt=Date.now();
  }catch(e){
   if(current())this.setData({...(!token()?empty:{}),error:e.message,loggedIn:!!token()});
  }finally{
   if(this.listScope===scope)this.listScope=null;
   if(current()){this.setData({loading:false});wx.stopPullDownRefresh();}
  }
 },
 async loadMore(){
  if(!this.visible||this.data.loading||this.data.loadingMore||this.data.windowFull||!this.data.hasMore)return;
  const seq=this.sequence,saved=token(),page=this.data.page+1,scope=createRequestScope();
  this.listScope=scope;
  const current=()=>this.visible&&seq===this.sequence&&!scope.cancelled&&saved===token();
  this.setData({loadingMore:true,error:''});
  try{
   const result=await favorites.list({page},scope);
   if(!current())return;
   // 收藏变化可能使后页返回同一记录；以新响应完整替换，不能保留已下架项的旧标题或署名。
   // Map更新既有key不改变其位置，新记录按响应顺序追加；不合并旧卡片字段。
   const indices=new Map(this.data.items.map((x,i)=>[x.key,i])),patch={};let length=this.data.items.length;
   for(const item of result.items){const index=indices.has(item.key)?indices.get(item.key):length++;indices.set(item.key,index);patch['items['+index+']']=item;}
   if(length>200)throw Error('当前组已满，请查看下一组');
   this.setData({...patch,total:result.total,page,windowFull:length>=200||page-(this.data.windowStart||1)>=9,hasMore:page*result.pageSize<result.total});
  }catch(e){
   if(current())this.setData({error:e.message});
  }finally{
   if(this.listScope===scope)this.listScope=null;
   if(current())this.setData({loadingMore:false});
  }
 },
 async loadWindow(start){
  if(!this.visible||this.data.loading||this.data.loadingMore)return;
  const scope=createRequestScope(),saved=token(),seq=this.sequence;this.listScope=scope;this.interruptedWindow=start;this.failedWindow=null;
  const current=()=>this.visible&&saved===token()&&seq===this.sequence&&!scope.cancelled;
  this.setData({loadingMore:true,error:''});
  try{const items=[],seen=new Set();let result;
   for(let page=start;page<start+10;page++){result=await favorites.list({page},scope);if(!current())return;for(const row of result.items)if(!seen.has(row.key)){seen.add(row.key);items.push(row);}if(page*result.pageSize>=result.total)break;}
   this.windowScrolls=this.windowScrolls||new Map();this.windowScrolls.delete(this.data.windowStart||1);this.windowScrolls.set(this.data.windowStart||1,this.viewScrollTop||0);while(this.windowScrolls.size>6)this.windowScrolls.delete(this.windowScrolls.keys().next().value);const scrollTop=this.windowScrolls.get(start)||0;
   this.interruptedWindow=null;this.setData({items,page:result.page,windowStart:start,windowFull:items.length>=200||result.page-start>=9,total:result.total,hasMore:result.page*result.pageSize<result.total});wx.pageScrollTo?.({scrollTop,duration:0});this.viewScrollTop=scrollTop;
  }catch(e){if(current()){this.failedWindow=start;this.setData({error:e.message});}}
  finally{if(this.listScope===scope)this.listScope=null;if(current())this.setData({loadingMore:false});}
 },
 onNextWindow(){if(this.data.windowFull&&this.data.hasMore)return this.loadWindow(this.data.page+1);},
 onPageScroll(e){this.viewScrollTop=e.scrollTop||0;},
 onPreviousWindow(){if(this.data.windowStart>1)return this.loadWindow(Math.max(1,this.data.windowStart-10));},
 onRetry(){if(this.failedWindow){const start=this.failedWindow;this.failedWindow=null;return this.loadWindow(start);}return this.data.page&&this.data.hasMore&&!this.data.windowFull?this.loadMore():this.reload();},
 onPullDownRefresh(){return this.reload();},onReachBottom(){return this.loadMore();},
 async onLogin(){try{await auth.login();return this.reload();}catch(e){this.setData({error:e.message});}},
 onNav(e){openMain(e.detail.key);},onBack(){if(getCurrentPages().length>1)wx.navigateBack();else openMain('profile');},
 onBrowse(){openMain('materials');},
 onOpen(e){const row=this.data.items.find(x=>x.key===e.currentTarget.dataset.key);if(!row?.available)return;if(row.type==='cases'){wx.navigateTo({url:'/pages/cases/detail?id='+row.id});return;}this.detailIdentity=token();this.setData({detailOpen:true},()=>this.selectComponent('#detail-drawer').open({type:row.type,id:row.id,title:row.title}));},
 onRefreshDirectory(e){const {type,id}=e.detail||{},drawer=this.selectComponent('#detail-drawer'),target=drawer?.publicTarget?.();if(!this.visible||!this.data.detailOpen||this.detailIdentity!==token()||!drawer?.data.unavailable||target?.type!==type||target?.id!==id)return;this.dirty=false;this.closeDetail();return this.reload();},
 closeDetail(){this.selectComponent('#detail-drawer')?.dismiss();this.setData({detailOpen:false});if(this.dirty)this.reload();},onDrawerLeave(){this.closeDetail();},onDrawerAfterLeave(){if(!this.data.detailOpen)this.selectComponent('#detail-drawer')?.reset();},
 onCoverError(e){const index=this.data.items.findIndex(x=>x.key===e.currentTarget.dataset.key);if(index>=0)this.setData({['items['+index+'].coverFailed']:true});},
 async onCancel(e){if(this.data.cancelBusy)return;const key=e.currentTarget.dataset.key,row=this.data.items.find(x=>x.key===key),saved=token();if(!row||!saved)return;this.setData({cancelBusy:true,error:''});try{await favorites.set(row.type,row.id,false);if(saved!==token()||!this.visible)return;this.setData({...this.groups(this.data.items.filter(x=>x.key!==key)),total:Math.max(0,this.data.total-1)});this.dirty=false;if(this.data.hasMore)await this.reload();}catch(err){if(this.visible&&saved===token())this.setData({error:err.message});}finally{if(this.visible&&saved===token())this.setData({cancelBusy:false});}}
});
