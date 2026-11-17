// 只格式化界面。API继续传ISO瞬间，数据库继续UTC；无时区日期时间不能猜作浏览器本地时间。
const formatter=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const parts=date=>Object.fromEntries(formatter.formatToParts(date).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));
function calendar(y,m,d,h=0,mi=0,s=0){return y>=1000&&y<=9999&&m>=1&&m<=12&&d>=1&&d<=new Date(Date.UTC(y,m,0)).getUTCDate()&&h>=0&&h<=23&&mi>=0&&mi<=59&&s>=0&&s<=59;}
export function utcInstant(value){
 if(value instanceof Date)return Number.isFinite(value.getTime())?new Date(value):null;
 if(typeof value!=='string')return null;
 const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
 if(!m)return null;const[y,mo,d,h,mi,s]=m.slice(1,7).map(Number),oh=Number(m[10]||0),om=Number(m[11]||0);
 if(!calendar(y,mo,d,h,mi,s)||oh>23||om>59)return null;
 const offset=m[8]==='Z'?0:(oh*60+om)*(m[9]==='+'?1:-1),date=new Date(Date.UTC(y,mo-1,d,h,mi,s,Number((m[7]||'').padEnd(3,'0')))-offset*60000);
 return date.getUTCFullYear()>=1000&&date.getUTCFullYear()<=9999?date:null;
}
export function beijingTime(value){
 if(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)){const[y,m,d]=value.split('-').map(Number);return calendar(y,m,d)?value:'—';}
 const date=utcInstant(value);if(!date)return '—';const p=parts(date);
 return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}
// 审计筛选输入明确为北京时间；支持既有带时区ISO输入，不改变该瞬间。
export function beijingInputUTC(value){
 const instant=utcInstant(value);if(instant)return instant.toISOString();
 if(typeof value!=='string')return null;
 const m=/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(value);if(!m)return null;
 const[y,mo,d,h,mi,s]=m.slice(1).map(Number);if(!calendar(y,mo,d,h,mi,s))return null;
 const naive=Date.UTC(y,mo-1,d,h,mi,s);let candidate=naive;
 for(let i=0;i<3;i++){const p=parts(new Date(candidate));const observed=Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute,+p.second);candidate+=naive-observed;}
 const date=new Date(candidate),p=parts(date);
 return [+p.year,+p.month,+p.day,+p.hour,+p.minute,+p.second].every((v,i)=>v===[y,mo,d,h,mi,s][i])?date.toISOString():null;
}
