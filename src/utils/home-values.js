import {ApiError} from '../api/request.js';
import {validId,requireId,signedOrder} from './material-values.js';
import {mediaURL} from './media-values.js';
export const targetNames={materials:'材料',plans:'设计方案',cases:'装修案例'};
export const jumpNames={none:'不跳转',home:'首页',materials:'选材',plans:'灵感',material:'指定材料详情',plan:'指定设计方案详情',case:'指定装修案例详情'};
const fail=m=>{throw new ApiError('INVALID_HOME_DATA',m);};
export function homeItems(items){
 if(!Array.isArray(items)||items.length>100)fail('首页最多100项');const ids=new Set(),relations=new Set();
 return items.map(r=>{if(!['banner','recommendation','module'].includes(r.kind)||typeof r.enabled!=='boolean')fail('首页类型或启用状态无效');const v={kind:r.kind,type:r.type,enabled:r.enabled,sortOrder:signedOrder(r.sortOrder)};if(r.id!==undefined){v.id=requireId(r.id);if(ids.has(v.id))fail('首页ID重复');ids.add(v.id);}
 if(r.kind==='banner')v.hideButton=r.hideButton===true;
 if(r.kind==='module'){if(!/^(hot_materials|hot_plans|category:[1-9]\d{0,19})$/.test(r.moduleKey)||!['custom','random','top'].includes(r.coverSource))fail('首页模块或封面来源无效');v.moduleKey=r.moduleKey;v.coverSource=r.coverSource;v.bannerMediaId=r.bannerMediaId==null?null:requireId(r.bannerMediaId);}
 else if(r.kind==='banner'&&r.type==='custom'){if(typeof r.title!=='string'||!r.title.trim()||[...r.title.trim()].length>160||!Object.hasOwn(jumpNames,r.jumpType))fail('请填写轮播标题并选择有效站内跳转');v.title=r.title.trim();v.jumpType=r.jumpType;v.bannerMediaId=requireId(r.bannerMediaId);if(['material','plan','case'].includes(r.jumpType))v.targetId=requireId(r.targetId);}
 else{if(!Object.hasOwn(targetNames,r.type)||(r.kind==='banner'&&r.type==='cases'))fail('首页内容类型无效');v.targetId=requireId(r.targetId);if(r.kind==='recommendation'){const key=r.type+':'+v.targetId;if(relations.has(key))fail('推荐目标重复');relations.add(key);}}return v;});
}
export function readHome(data){if(!data||!Array.isArray(data.items)||data.items.length>100)fail('未取得完整首页集合，禁止替换');const ids=new Set();return data.items.map(r=>{if(!validId(r.id)||ids.has(r.id)||!['banner','recommendation','module'].includes(r.kind)||!['custom',...Object.keys(targetNames)].includes(r.type)||typeof r.enabled!=='boolean'||typeof r.available!=='boolean'||!Array.isArray(r.unavailableReasons)||!Array.isArray(r.warnings))fail('首页响应不完整');ids.add(r.id);signedOrder(r.sortOrder);return {...r};});}
export const homeSnapshot=items=>JSON.stringify(items);
// 仅停用已保存且目标未换的失效项；新目标仍交由服务端严格验证。
export function prepareHomeSave(items,baseline){
 const old=new Map(baseline.map(row=>[row.id,row]));
 return homeItems(items.map(row=>{const prior=old.get(row.id);const unchanged=prior&&prior.kind===row.kind&&prior.type===row.type&&prior.targetId===row.targetId&&prior.jumpType===row.jumpType;
  return unchanged&&['deleted','archived','unavailable'].includes(prior.targetState)?{...row,enabled:false}:row;
 }));
}
export function isBannerSelected(items,draft,row,editIndex=-1){
 if(draft.kind!=='banner'||!['plans','materials'].includes(row.type))return false;
 return items.some((item,index)=>item.kind==='banner'&&index!==editIndex&&(item.type==='custom'?{plan:'plans',material:'materials'}[item.jumpType]:item.type)===row.type&&String(item.targetId)===String(row.id));
}
export const homeWriteSignature=items=>JSON.stringify(homeItems(items).map(({id,...r})=>r).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))));
export function homeCover(r){if(r.kind==='module'){const m=r.media||r.cover;return m?.url?.startsWith('/api/v1/media/')?m.url:'';}const m=r.media||r.cover;if(!m)return '';return r.type==='custom'&&r.id?mediaURL(m,'home',r.id):mediaURL(m,r.type,r.targetId);}
export function redactDeletedTargets(draft,latest){const deleted=new Set(latest.filter(r=>r.targetState==='deleted').map(r=>r.type+':'+r.targetId));for(const r of draft)if(deleted.has(r.type+':'+r.targetId)){r.cover=null;r.media=null;r.targetState='deleted';r.available=false;if(r.type!=='custom'){delete r.title;delete r.description;}}}
