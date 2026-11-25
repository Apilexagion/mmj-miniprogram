// 本机受控只读入口：配置和凭据始终在已有API容器中，禁止任意容器/SQL参数。
import {readFileSync} from 'node:fs';import {spawnSync} from 'node:child_process';
const mode=process.argv[2];let source;
if(mode==='security'){
 const code=readFileSync(new URL('../src/database-security.js',import.meta.url),'utf8');
 source=`import {loadConfig} from './src/config.js';import {createDatabase} from './src/database.js';const {verifyApplicationPrivileges}=await import('data:text/javascript;base64,${Buffer.from(code).toString('base64')}');const db=createDatabase(loadConfig().database);try{console.log(JSON.stringify(await verifyApplicationPrivileges(db)));}catch(e){console.log(JSON.stringify({通过:false,code:e.code??'UNKNOWN'}));process.exitCode=1;}finally{await db.close();}`;
}else if(mode==='maintenance')source=readFileSync(new URL('./maintenance-report.mjs',import.meta.url),'utf8').replaceAll("'../src/","'./src/");else throw Error('只允许权限或容量只读检查');
const result=spawnSync('docker',['exec','-i','mmj_renovation-api-1','node','--input-type=module'],{input:source,encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:1048576});
if(result.error)throw Error('只读通道失败');if(result.stdout)console.log(result.stdout.trim());if(result.status!==0)process.exitCode=1;
