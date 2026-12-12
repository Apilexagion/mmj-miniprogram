// 只展示方案显式公开的署名，不从登录名、账号昵称或审计ID推断作者。
// 旧API没有此字段、或该字段异常时，仅隐藏署名，不阻断方案和媒体加载。
function designerName(value) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value)) return '';
  const name = value.trim();
  return [...name].length <= 40 ? name : '';
}
module.exports = { designerName };
