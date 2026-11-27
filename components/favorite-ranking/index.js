const {request}=require('../../utils/request');
const favorites=require('../../services/favorites');
const {gallery}=require('../../utils/content-media');
Component({
 properties:{type:{type:String,value:'materials'},active:{type:Boolean,value:false,observer(v){if(this.ready&&v)this.load();}}},
 data:{items:[],current:0,loading:false,error:''},
 lifetimes:{attached(){this.ready=true;this.sequence=0;this.unsubscribe=favorites.subscribe(()=>{this.dirty=true;if(this.data.active)this.load();});if(this.data.active)this.load();},detached(){this.ready=false;this.sequence++;if(this.unsubscribe)this.unsubscribe();}},
 methods:{
  async load(){if(this.loadingRequest)return;this.loadingRequest=true;const seq=++this.sequence;this.setData({loading:true,error:''});try{const result=await request('/rankings/'+this.data.type);if(!this.ready||seq!==this.sequence)return;const d=result.data;if(d.type!==this.data.type||!Array.isArray(d.items)||d.items.length>5)throw Error('榜单响应无效');const items=d.items.map(c=>{if(!Number.isSafeInteger(c.favoriteCount)||c.favoriteCount<0)throw Error('榜单计数无效');return {id:c.id,title:c.title,favoriteCount:c.favoriteCount,coverUrl:(()=>{const image=gallery(c,this.data.type).images[0];return image?(image.previewUrl||image.url.replace(/&size=original$/,'')+'&size=screen'):'';})()};});this.setData({items,current:Math.min(this.data.current,Math.max(0,items.length-1))});this.dirty=false;}catch(e){if(this.ready)this.setData({error:e.message||'榜单暂未加载'});}finally{this.loadingRequest=false;if(this.ready)this.setData({loading:false});}},
  onChange(e){this.setData({current:e.detail.current});},onStep(e){const n=this.data.items.length;if(n)this.setData({current:(this.data.current+Number(e.currentTarget.dataset.step)+n)%n});},
  onCoverError(e){const i=Number(e.currentTarget.dataset.index);if(this.data.items[i])this.setData({['items['+i+'].coverUrl']:''});},onOpen(e){this.triggerEvent('open',{id:e.currentTarget.dataset.id});}
 }
});
