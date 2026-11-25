import path from 'node:path';
import {createReadStream} from 'node:fs';
import {lstat,rename} from 'node:fs/promises';
import {createHash} from 'node:crypto';
async function info(file){try{const s=await lstat(file);if(!s.isFile()||s.isSymbolicLink())throw Error('IMPORT_ARCHIVE_UNSAFE');return s;}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function digest(file){const hash=createHash('sha256');for await(const b of createReadStream(file))hash.update(b);return hash.digest('hex');}
// 可重入文件交接：先持久化摘要，再改名；任何冲突保留现场，不覆盖现有ZIP。
export async function prepareImportArchive(m,dir,save){
 const part=path.join(dir,'upload.part'),zip=path.join(dir,'upload.zip'),p=await info(part),z=await info(zip);
 if(p&&z)throw Error('IMPORT_ARCHIVE_CONFLICT');
 if(z){if(z.size!==m.size||!m.archiveSHA256||await digest(zip)!==m.archiveSHA256)throw Error('IMPORT_ARCHIVE_CONFLICT');return;}
 if(!p||p.size!==m.size)throw Error('IMPORT_ARCHIVE_INCOMPLETE');
 const hash=await digest(part);if(m.archiveSHA256&&m.archiveSHA256!==hash)throw Error('IMPORT_ARCHIVE_CONFLICT');
 m.archiveSHA256=hash;await save(m);await rename(part,zip);
}
