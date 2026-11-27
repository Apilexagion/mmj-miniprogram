// 只复制公开dist至本项目API构建目录，不读取.env或业务存储。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const target=path.resolve(root,'../../mmj_mp_frontend/admin-public');
const dist=path.join(root,'dist');
const files=fs.readdirSync(dist,{recursive:true,withFileTypes:true});
if(files.some(f=>f.isSymbolicLink()))throw new Error('不复制符号链接');
if(fs.existsSync(target)&&(!fs.existsSync(path.join(target,'.mmj-build.json'))||fs.lstatSync(target).isSymbolicLink()))throw new Error('拒绝覆盖未知静态目录');
const manifest=files.filter(f=>f.isFile()).map(f=>{const file=path.join(f.parentPath,f.name),bytes=fs.readFileSync(file);return{path:path.relative(dist,file).replaceAll('\\','/'),bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};});
for(const file of manifest){const destination=path.join(target,file.path);fs.mkdirSync(path.dirname(destination),{recursive:true});fs.copyFileSync(path.join(dist,file.path),destination);}
// 保留前一发布的哈希资源，支持已经打开页面的延迟路由加载。
const retained=fs.readdirSync(path.join(target,'assets')).filter(name=>/^[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,}\.(js|css)$/.test(name)).filter(name=>!manifest.some(row=>row.path==='assets/'+name)).map(name=>{const file=path.join(target,'assets',name);if(fs.lstatSync(file).isSymbolicLink())throw Error('静态资源不能为符号链接');const bytes=fs.readFileSync(file);return{path:'assets/'+name,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};});
fs.writeFileSync(path.join(target,'.mmj-build.json'),JSON.stringify({version:'0.1.0',files:manifest,retained},null,2));
console.log(JSON.stringify({完成:true,文件数:manifest.length,目标:target}));
