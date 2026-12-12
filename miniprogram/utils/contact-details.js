// 只校验客户主动填写的联系资料，不参与微信身份登录或公开页面准入。
function contactPhone(value){const phone=typeof value==='string'?value.trim():'';if(!phone)throw Error('请填写联系电话');if(!/^1[3-9]\d{9}$/.test(phone))throw Error('请输入正确的11位手机号码');return phone;}
const regions=require('./地区候选');
function contactRegion(value){
  if(!Array.isArray(value)||value.length!==3||value.some(v=>typeof v!=='string'))throw Error('请选择所在地区');
  const row=value.map(v=>v.trim());
  if(!Object.prototype.hasOwnProperty.call(regions,row[0])||!Object.prototype.hasOwnProperty.call(regions[row[0]],row[1])||!regions[row[0]][row[1]].includes(row[2]))throw Error('请选择所在地区');
  return row;
}
function contactComplete(profile){try{contactRegion(profile?.region);return profile?.contactPhoneValid===true;}catch(_){return false;}}
module.exports={contactPhone,contactRegion,contactComplete};
