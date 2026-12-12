import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
async function walk(dir){return (await Promise.all((await readdir(dir,{withFileTypes:true})).map(e=>e.isDirectory()?walk(path.join(dir,e.name)):[path.join(dir,e.name)]))).flat();}
const files=(await Promise.all(['src','scripts','test'].map(walk))).flat().filter(f=>/\.m?js$/.test(f));
for(const file of files){const p=spawnSync(process.execPath,['--check',file],{stdio:'inherit',windowsHide:true});if(p.status!==0)process.exit(p.status??1);}
console.log(JSON.stringify({语法检查通过:files.length}));
