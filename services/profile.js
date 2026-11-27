const {request,handleUnauthorized}=require('../utils/request');
const auth=require('../utils/auth');
const session=require('../utils/session');
const {getConfig}=require('../config/public');
const contacts=require('../utils/contact-details');
let avatarCache;
function clearAvatar(){if(avatarCache?.file){try{wx.getFileSystemManager().unlink({filePath:avatarCache.file,fail(){}});}catch(_){}}avatarCache=null;}
session.subscribe(()=>{const s=session.getSession();if(avatarCache&&(!s||s.user.id!==avatarCache.userId||s.token!==avatarCache.token))clearAvatar();});
async function read(){await auth.ensure();const response=await request('/me/profile',{auth:true});if(response.data?.id!==session.getSession()?.user.id)throw Error('个人资料响应身份无效');return response.data;}
async function avatar(version){if(!version)return '';await auth.ensure();const s=session.getSession();if(avatarCache?.userId===s.user.id&&avatarCache.version===version&&avatarCache.token===s.token)return avatarCache.file;
 const result=await new Promise((resolve,reject)=>wx.downloadFile({url:getConfig().apiBase+'/me/avatar?version='+encodeURIComponent(version),header:{Authorization:'Bearer '+s.token},timeout:10000,success:resolve,fail:()=>reject(Error('头像暂未加载'))}));
 handleUnauthorized(result.statusCode,s.token);if(result.statusCode!==200||session.getSession()?.token!==s.token){try{wx.getFileSystemManager().unlink({filePath:result.tempFilePath,fail(){}});}catch(_){}throw Error('头像暂未加载');}clearAvatar();avatarCache={userId:s.user.id,token:s.token,version,file:result.tempFilePath};return result.tempFilePath;
}
async function save(nickname,file,details={}){await auth.ensure();const s=session.getSession(),base=getConfig();if(!base.secure)throw Error('资料仅能通过HTTPS保存');
 const fields={nickname};if(details.region!==undefined)fields.region=JSON.stringify(contacts.contactRegion(details.region));if(details.gender!==undefined)fields.gender=details.gender;if(details.contactPhone!==undefined)fields.contactPhone=contacts.contactPhone(details.contactPhone);
 const path=file;
 // 有头像才发送文件；无头像以原生request发送精确multipart字段，避免伪造空图片。
 let response;
 if(file){response=await new Promise((resolve,reject)=>wx.uploadFile({url:base.apiBase+'/me/profile',filePath:path,name:'avatar',formData:fields,header:{Authorization:'Bearer '+s.token},timeout:30000,success:resolve,fail:e=>reject(Error(/url not in domain list|not in.*domain|合法域名/i.test(e?.errMsg||'')?'头像上传域名尚未获微信平台允许，请联系管理员':/timeout/i.test(e?.errMsg||'')?'资料保存超时，请稍后重新查看后重试':'资料保存请求未确认，请重试'))}));}
 else {const boundary='mmj-profile-'+Date.now();const body=Object.entries(fields).map(([key,value])=>'--'+boundary+'\r\nContent-Disposition: form-data; name="'+key+'"\r\n\r\n'+value+'\r\n').join('')+'--'+boundary+'--\r\n';response=await new Promise((resolve,reject)=>wx.request({url:base.apiBase+'/me/profile',method:'POST',header:{Authorization:'Bearer '+s.token,'Content-Type':'multipart/form-data; boundary='+boundary},data:body,timeout:30000,success:resolve,fail:()=>reject(Error('资料保存请求未确认，请重试'))}));}
 handleUnauthorized(response.statusCode,s.token);let data=response.data;try{if(typeof data==='string')data=JSON.parse(data);}catch(_){data=null;}
 if(response.statusCode!==200||!data?.data||data.data.id!==s.user.id)throw Object.assign(Error(data?.error?.message||'个人资料未保存，请重试'),{status:response.statusCode,code:typeof data?.error?.code==='string'?data.error.code:'INVALID_PROFILE_RESPONSE'});if(session.getSession()?.token!==s.token)throw Error('会话已变化，请重新查看个人资料');
 session.updateUser({...s.user,displayName:data.data.displayName,accountCode:data.data.accountCode??s.user.accountCode},s.token);clearAvatar();return data.data;
}
module.exports={read,avatar,save};
