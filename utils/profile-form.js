const contacts = require('./contact-details');
const emptyErrors = () => ({ avatar:'', nickname:'', region:'', gender:'', phone:'' });
function nicknameError(value) {
  const text=String(value||'').trim().normalize('NFC');
  if([...text].length>20)return '昵称最多20个字符';
  return /[\p{Cc}\p{Cf}<>]/u.test(text)?'昵称不能包含特殊控制字符或尖括号':'';
}
function phoneError(value) {try{contacts.contactPhone(value);return '';}catch(e){return e.message;}}
function validate(data) {
  const errors=emptyErrors();errors.avatar=data.fieldErrors?.avatar||'';
  errors.nickname=data.nicknameRejected?'请修改昵称后再试':nicknameError(data.draftNickname);
  try{contacts.contactRegion(data.draftRegion);}catch(_){errors.region='请选择所在地区';}
  if(![0,1,2].includes(data.draftGenderIndex))errors.gender='请重新选择性别';
  if(data.phoneChanged||!data.contactPhoneValid)errors.phone=phoneError(data.draftPhone);
  return errors;
}
// 仅将已知字段错误定位到控件；网络、权限、未知400等保留全局提示。
function serverField(error) {
  const status=Number(error?.status),code=error?.code,message=error?.message;
  if([400,422].includes(status)){
    if(code==='CONTACT_PHONE_REQUIRED'||message==='请填写联系电话')return {field:'phone',message:'请填写联系电话'};
    if(code==='INVALID_CONTACT_PHONE'||message==='请输入正确的11位手机号码')return {field:'phone',message:'请输入正确的11位手机号码'};
    if(code==='CONTACT_REGION_REQUIRED'||code==='INVALID_CONTACT_REGION')return {field:'region',message:'请选择所在地区'};
    if(code==='INVALID_AVATAR')return {field:'avatar',message:message||'请重新选择头像'};
    if(code==='CONTENT_REJECTED'&&message==='昵称未通过内容安全检查')return {field:'nickname',message};
    if(code==='CONTENT_REJECTED'&&message==='头像未通过内容安全检查')return {field:'avatar',message};
  }
  if(status===413&&code==='FILE_TOO_LARGE')return {field:'avatar',message:'头像不得超过1MB'};
  return null;
}
module.exports={emptyErrors,nicknameError,phoneError,validate,serverField};
