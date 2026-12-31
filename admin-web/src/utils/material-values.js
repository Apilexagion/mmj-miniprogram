import {ApiError} from '../api/request.js';
import {parameterValues} from './material-parameters.js';
export const validId=value=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value)&&(value.length<20||value<='18446744073709551615');
export function requireId(value){if(!validId(value))throw new ApiError('INVALID_ID','ID必须为有效的十进制字符串');return value;}
export const canManage=user=>['admin','super_admin'].includes(user?.role);
export const stateNames={normal:'正常',archived:'已归档',deleted:'已删除留档'};
export const tagKinds={label:'普通标签',scene:'场景',style:'装修风格',area:'区域'};
export const emptyMaterial=()=>({title:'',description:'',categoryId:'',brandId:null,filter1Value:'',filter2Value:'',filter3Value:'',sortOrder:0,tagIds:[],tagNames:[],parameters:{}});
const stringValue=(value,max,required=false)=>{
 if(typeof value!=='string'||[...value].length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)||required&&!value.trim())throw new ApiError('INVALID_INPUT',`请检查必填内容及字符上限（${max}字符）`);
 return value.trim()||null;
};
export function signedOrder(value){if(!Number.isInteger(value)||value< -2147483648||value>2147483647)throw new ApiError('INVALID_ORDER','排序须为有符号32位整数');return value;}
export function materialDraft(row){return{title:row.title,description:row.description||'',categoryId:row.categoryId,brandId:row.brandId,filter1Value:row.filter1Value||'',filter2Value:row.filter2Value||'',filter3Value:row.filter3Value||'',sortOrder:row.sortOrder,tagIds:row.tags.map(t=>t.id),tagNames:[],parameters:parameterValues(row.parameters??{})};}
function normalize(draft){
 if(!Array.isArray(draft.tagIds)||draft.tagIds.length>100||new Set(draft.tagIds).size!==draft.tagIds.length)throw new ApiError('INVALID_TAGS','普通标签最多100项且不能重复');
 const tagNames=[...new Set((draft.tagNames||[]).map(n=>stringValue(n,80,true)))];if(tagNames.length+draft.tagIds.length>100)throw new ApiError('INVALID_TAGS','标签合计最多100项');
 return{title:stringValue(draft.title,160,true),description:stringValue(draft.description,12000),categoryId:requireId(draft.categoryId),brandId:draft.brandId===null?null:requireId(draft.brandId),filter1Value:stringValue(draft.filter1Value,100),filter2Value:stringValue(draft.filter2Value,100),filter3Value:stringValue(draft.filter3Value,100),sortOrder:signedOrder(draft.sortOrder),tagIds:draft.tagIds.map(requireId).slice().sort((a,b)=>BigInt(a)<BigInt(b)?-1:1),tagNames,parameters:parameterValues(draft.parameters??{})};
}
export function materialChanges(draft,original){
 const next=normalize(draft);if(!original)return next;
 const old=normalize(materialDraft(original));
 return Object.fromEntries(Object.entries(next).filter(([key,value])=>JSON.stringify(value)!==JSON.stringify(old[key])));
}
export function dictionaryChanges(draft,kind,original){
 const next={name:stringValue(draft.name,80,true),enabled:Boolean(draft.enabled),sortOrder:signedOrder(draft.sortOrder)};
 if(kind==='categories'){next.parentId=draft.parentId===null?null:requireId(draft.parentId);next.filter1Label=stringValue(draft.filter1Label||'',40);next.filter2Label=stringValue(draft.filter2Label||'',40);next.filter3Label=stringValue(draft.filter3Label||'',40);}
 if(kind==='tags'){if(!Object.hasOwn(tagKinds,draft.kind))throw new ApiError('INVALID_TAG_KIND','标签类型无效');next.kind=draft.kind;}
 return original?Object.fromEntries(Object.entries(next).filter(([key,value])=>value!==original[key])):next;
}
export function materialImage(media,ownerId){
 if(media?.kind!=='image'||!validId(media.id)||!validId(ownerId)||typeof media.url!=='string'||!media.url.startsWith('/api/v1/media/'))return '';
 try{const u=new URL(media.url,'https://same-origin.invalid');if(u.origin!=='https://same-origin.invalid'||u.pathname!==`/api/v1/media/${media.id}/content`||u.hash||u.searchParams.size!==2||u.searchParams.get('ownerType')!=='material'||u.searchParams.get('ownerId')!==ownerId)return '';return u.pathname+u.search;}catch{return '';}
}
export function queryPage(value,max=1000000){return typeof value==='string'&&/^[1-9][0-9]*$/.test(value)&&Number(value)<=max?Number(value):1;}
