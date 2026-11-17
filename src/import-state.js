import path from 'node:path';
import {open,rename} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
// NTFS上的杀毒软件、备份程序或只读查看器可能短暂阻止替换。
// 只有限重试共享锁错误，绝不先删除旧状态；失败保留临时文件供核查。
export async function atomicJSON(file,value){
 const temporary=path.join(path.dirname(file),randomUUID()+'.tmp'),fd=await open(temporary,'wx',0o600);
 try{await fd.writeFile(JSON.stringify(value));await fd.sync();}finally{await fd.close();}
 for(let attempt=0;;attempt++){
  try{await rename(temporary,file);return {attempts:attempt+1};}
  catch(e){if(!['EPERM','EACCES','EBUSY'].includes(e.code)||attempt>=8)throw e;await new Promise(resolve=>setTimeout(resolve,Math.min(50*2**attempt,800)));}
 }
}
