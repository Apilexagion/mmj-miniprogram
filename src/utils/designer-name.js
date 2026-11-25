// 只展示API显式署名，不回退账号资料；异常署名仅隐藏，不影响内容读取。
export function displayDesignerName(value){
 if(typeof value!=='string'||/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value))return '';
 const name=value.trim();return [...name].length<=40?name:'';
}
