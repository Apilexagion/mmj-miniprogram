// 仅在后续批准的同一维护窗口手工运行。默认只读；生产API未停写则拒绝apply。
import {parseArgs} from 'node:util';
import {spawnSync} from 'node:child_process';
import {openAdmin,verifyBackup} from './migrate.js';
import {migrateMaterialOptions,verifyOptionSchema} from './migrate-material-options.js';
import {seedMaterialOptions} from './seed-material-options.js';
const {values}=parseArgs({options:{action:{type:'string',default:'check'},apply:{type:'boolean',default:false},maintenance:{type:'boolean',default:false},'backup-dir':{type:'string'},'backup-sha':{type:'string'},actor:{type:'string'}}});
if(!['check','migrate','seed','grant'].includes(values.action))throw Error('UNKNOWN_ACTION');
if(values.action==='check'&&values.apply)throw Error('CHECK_IS_READ_ONLY');
if(values.action!=='check'&&!values.apply)throw Error('EXPLICIT_APPLY_REQUIRED');
function docker(args){const p=spawnSync('docker',args,{encoding:'utf8',windowsHide:true,timeout:20000});if(p.status)throw Error('DOCKER_CHANNEL_FAILED');return p.stdout.trim();}
if(values.apply){
 if(!values.maintenance)throw Error('MAINTENANCE_REQUIRED');verifyBackup(values['backup-dir'],values['backup-sha']);
 const state=JSON.parse(docker(['inspect','mmj_renovation-api-1','--format','{"running":{{.State.Running}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},"service":{{json (index .Config.Labels "com.docker.compose.service")}}}']));
 if(state.running||state.project!=='mmj_renovation'||state.service!=='api')throw Error('PRODUCTION_API_MUST_BE_STOPPED');
}
const db=openAdmin('mmj_renovation'),options={db,apply:values.apply,maintenanceConfirmed:values.maintenance,backupDir:values['backup-dir'],backupSha:values['backup-sha'],actorId:values.actor};
try{
 await db.query("SET SESSION time_zone='+00:00'; SET SESSION sql_mode='ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'");
 let result;
 if(values.action==='seed')result=await seedMaterialOptions(options);
 else if(values.action==='grant'){
  if((await verifyOptionSchema(db)).length!==4)throw Error('004_REQUIRED');
  const user=docker(['exec',db.id,'sh','-c','printf "%s" "$MYSQL_USER"']);if(!/^[a-z][a-z0-9_]*$/.test(user)||user==='root')throw Error('APP_ACCOUNT_INVALID');
  await db.query("GRANT SELECT,INSERT,UPDATE,DELETE ON mmj_renovation.material_filter_options TO '"+user+"'@'%'");result={grantedTable:'material_filter_options',databaseDDL:false};
 }else result=await migrateMaterialOptions(options);
 console.log(JSON.stringify(result));
}finally{db.close();}
