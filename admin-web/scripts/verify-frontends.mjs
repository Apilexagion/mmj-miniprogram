// 仅执行白名单中的现行本地回归；不递归运行历史脚本，不连接生产数据库。
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const suite=path.join(root,'Codex_Work_Github/05_Tests/前端审计整改_20261127');
const scripts=['修复回归.mjs','既有Web回归.mjs',...(process.argv.includes('--compile')?['编译构建与只读核验.mjs']:[])];
for(const script of scripts){const r=spawnSync(process.execPath,[path.join(suite,script)],{cwd:root,stdio:'inherit',windowsHide:true,env:{...process.env,MMJ_FRONTEND_LOCAL_ONLY:'1'}});if(r.status!==0)process.exit(r.status||1);}
