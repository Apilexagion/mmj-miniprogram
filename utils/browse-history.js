const session=require('./session');
const {getEnvironment}=require('../config/public');
const key=()=>{
 const saved=session.getSession();
 if(!saved)return null;
 const environment=getEnvironment();
 return 'mmj_history_v1_'+(environment==='production'?'':environment+'_'+encodeURIComponent(saved.apiBase)+'_')+saved.user.id;
};
const valid=row=>row&&['materials','plans'].includes(row.type)&&(row.type!=='plans'||require('./design-access').canViewDesigns())&&session.validId(row.id)&&typeof row.title==='string'&&Number.isSafeInteger(row.at);
function list(){const k=key();if(!k)return [];try{const a=wx.getStorageSync(k);return Array.isArray(a)?a.filter(valid).slice(0,50):[];}catch(_){return [];}}
function record(row){const k=key();if(!k||!valid({...row,at:Date.now()}))return;const a=[{type:row.type,id:row.id,title:row.title.slice(0,160),at:Date.now()},...list().filter(x=>x.type!==row.type||x.id!==row.id)].slice(0,50);try{wx.setStorageSync(k,a);}catch(_){}}
function remove(type,id){const k=key();if(k)wx.setStorageSync(k,list().filter(x=>x.type!==type||x.id!==id));}
function clear(){const k=key();if(k)wx.removeStorageSync(k);}
module.exports={list,record,remove,clear};
