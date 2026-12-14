const {request}=require('../utils/request');
const {mediaUrl}=require('../config/public');
const {toScreenUrl}=require('../utils/content-media');
const {validId}=require('../utils/session');
const names={materials:'材料',plans:'设计方案',cases:'装修案例',custom:'自定义轮播'};
const jumps=['none','home','materials','plans','material','plan','case'];
// 后端对公开方案封面只返回480px缩略图(thumbnail:true)，首页大图会发虚。
// 仅把这些缩略封面换成1280px screen变体；材料/自定义封面本就是原尺寸，保持不动以免降质。
function coverUrl(media){
 if(!media)return '';
 const value=media.kind==='image'&&media.thumbnail===true?toScreenUrl(media.url):media.url;
 try{return mediaUrl(media,value);}catch(_){return mediaUrl(media);}
}
async function loadHome(){
 const result=await request('/home',{query:{schema:2}});if(!result.data||!Array.isArray(result.data.banners)||!Array.isArray(result.data.recommendations))throw Error('首页响应格式无效');
 const item=(r,banner)=>{if(!r||!validId(r.id)||!names[r.type]||typeof r.title!=='string')throw Error('首页内容格式无效');const custom=banner&&r.type==='custom';if(!custom&&!validId(r.targetId))throw Error('首页目标无效');const jumpType=banner?r.jumpType:null;if(banner&&(!jumps.includes(jumpType)||['material','plan','case'].includes(jumpType)&&!validId(r.targetId)))throw Error('首页跳转无效');const media=r.media||r.cover;if(media&&!['image','video'].includes(media.kind))throw Error('轮播媒体类型无效');const url=coverUrl(media);return {id:r.id,type:r.type,targetId:r.targetId,title:r.title,description:typeof r.description==='string'?r.description:'',typeName:names[r.type],jumpType,hideButton:r.hideButton===true,mediaKind:media?.kind||'image',mediaUrl:url,image:media?.kind==='image'?url:'',imageFailed:false,mediaFailed:false};};
 const modules=Array.isArray(result.data.modules)?result.data.modules.filter(r=>r&&typeof r.moduleKey==='string').map(r=>({moduleKey:r.moduleKey,enabled:r.enabled!==false,sortOrder:Number.isInteger(r.sortOrder)?r.sortOrder:0,image:coverUrl(r.cover)})):[];
 return {data:{modules,banners:result.data.banners.map(r=>item(r,true)),recommendations:result.data.recommendations.map(r=>item(r,false))},requestId:result.requestId};
}
module.exports={loadHome};
