// 只读验证当前应用账号的最终权限；禁止启动时自动GRANT或掩盖宽授权。
import {esaRights} from './esa-config.js';
import {materialParameterRights} from './material-parameters.js';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
export const baseTables=Object.freeze(['accounts','auth_sessions','material_categories','brands','tags','materials','design_plans','renovation_cases','content_tags','plan_materials','favorites','media_files','home_items','media_refs','material_filter_options','customer_design_access']);
export const submissionUpdates=Object.freeze(['state','version','reviewed_by','reviewed_at','return_reason','published_plan_id','published_plan_version']);
// 新上传路径依赖该列；仅检查，不在应用启动时执行DDL或授权。
export async function verifyMediaWatermarkSchema(db){
 const fail=()=>{throw Object.assign(Error('上传水印迁移未完成或结构不符'),{code:'MEDIA_WATERMARK_SCHEMA_REQUIRED'});};
 const checksum=createHash('sha256').update(await readFile(new URL('../db/migrations/013_media_watermark.sql',import.meta.url))).digest('hex');
 const rows=await db.query("SELECT status,filename,checksum FROM schema_migrations WHERE version='013'");
 if(rows.length!==1||rows[0].status!=='applied'||rows[0].filename!=='013_media_watermark.sql'||rows[0].checksum!==checksum)fail();
 const columns=await db.query("SELECT COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='media_files' AND COLUMN_NAME='watermark_enabled'");
 if(columns.length!==1||columns[0].COLUMN_TYPE!=='tinyint(1)'||columns[0].IS_NULLABLE!=='NO'||String(columns[0].COLUMN_DEFAULT)!=='1'||columns[0].EXTRA!=='')fail();
 const constraints=await db.query("SELECT c.CHECK_CLAUSE,t.ENFORCED FROM information_schema.TABLE_CONSTRAINTS t JOIN information_schema.CHECK_CONSTRAINTS c ON c.CONSTRAINT_SCHEMA=t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME=t.CONSTRAINT_NAME WHERE t.TABLE_SCHEMA=DATABASE() AND t.TABLE_NAME='media_files' AND t.CONSTRAINT_TYPE='CHECK' AND t.CONSTRAINT_NAME='ck_media_watermark_enabled'");
 if(constraints.length!==1||constraints[0].ENFORCED!=='YES'||constraints[0].CHECK_CLAUSE.replace(/[\s`()]/g,'').toLowerCase()!=='watermark_enabledin0,1')fail();
 return {version:'013',status:'applied',checksum};
}
export async function verifyApplicationPrivileges(db,{watermarkEnabled=false,esaEnabled=false,materialParametersEnabled=false}={}){
 const principal="CONCAT(CHAR(39),SUBSTRING_INDEX(CURRENT_USER(),'@',1),CHAR(39),'@',CHAR(39),SUBSTRING_INDEX(CURRENT_USER(),'@',-1),CHAR(39))";
 const global=await db.query('SELECT PRIVILEGE_TYPE FROM information_schema.USER_PRIVILEGES WHERE GRANTEE='+principal+" AND PRIVILEGE_TYPE<>'USAGE'");
 const schema=await db.query('SELECT TABLE_SCHEMA,PRIVILEGE_TYPE FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE='+principal);
 if(global.length||schema.length)throw Object.assign(Error('应用账号存在宽权限，拒绝启动'),{code:'APP_BROAD_PRIVILEGES'});
 const rows=await db.query('SELECT TABLE_SCHEMA,TABLE_NAME,PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE='+principal);
 const desired=Object.fromEntries(baseTables.map(t=>[t,['SELECT','INSERT','UPDATE','DELETE']]));Object.assign(desired,{customer_design_access:['SELECT','INSERT','UPDATE'],audit_logs:['SELECT','INSERT'],design_plan_drafts:['SELECT','INSERT','UPDATE'],design_plan_submissions:['SELECT','INSERT'],design_plan_work_refs:['SELECT','INSERT','DELETE'],schema_migrations:['SELECT'],phase2_probe:['SELECT','INSERT','UPDATE','DELETE']});
 // 旧功能关闭时不要求010权限；已获授的010精确DML仍可识别，不自动扩大权限。
 Object.assign(desired,{watermark_settings:['SELECT','INSERT','UPDATE'],watermark_grants:['SELECT','INSERT','UPDATE']});
 // ESA关闭时容许保留已批准的精确权限；仅在明确启用时要求六表全部就绪。
 Object.assign(desired,esaRights,materialParameterRights);
 const [{name,activeRole}]=await db.query('SELECT DATABASE() AS name,CURRENT_ROLE() AS activeRole');if(activeRole!=='NONE')throw Object.assign(Error('应用账号不得继承角色权限'),{code:'APP_ROLE_PRIVILEGES'});
 for(const row of rows)if(row.TABLE_SCHEMA!==name||!desired[row.TABLE_NAME]?.includes(row.PRIVILEGE_TYPE)||row.IS_GRANTABLE!=='NO')throw Object.assign(Error('应用账号逐表权限异常'),{code:'APP_TABLE_PRIVILEGES'});
 const columns=await db.query('SELECT TABLE_SCHEMA,TABLE_NAME,COLUMN_NAME,PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.COLUMN_PRIVILEGES WHERE GRANTEE='+principal);
 for(const row of columns)if(row.TABLE_SCHEMA!==name||row.TABLE_NAME!=='design_plan_submissions'||row.PRIVILEGE_TYPE!=='UPDATE'||!submissionUpdates.includes(row.COLUMN_NAME)||row.IS_GRANTABLE!=='NO')throw Object.assign(Error('应用账号列权限异常'),{code:'APP_COLUMN_PRIVILEGES'});
 for(const table of [...baseTables,'audit_logs','design_plan_drafts','design_plan_submissions','design_plan_work_refs'])for(const right of desired[table])if(!rows.some(r=>r.TABLE_NAME===table&&r.PRIVILEGE_TYPE===right))throw Object.assign(Error('应用账号权限不完整'),{code:'APP_PRIVILEGES_MISSING'});
 if(watermarkEnabled)for(const table of ['watermark_settings','watermark_grants'])for(const right of desired[table])if(!rows.some(r=>r.TABLE_NAME===table&&r.PRIVILEGE_TYPE===right))throw Object.assign(Error('水印应用账号权限不完整'),{code:'APP_PRIVILEGES_MISSING'});
 if(esaEnabled)for(const [table,rights]of Object.entries(esaRights))for(const right of rights)if(!rows.some(r=>r.TABLE_NAME===table&&r.PRIVILEGE_TYPE===right))throw Object.assign(Error('ESA应用账号权限不完整'),{code:'APP_PRIVILEGES_MISSING'});
 if(materialParametersEnabled){
  for(const [table,rights]of Object.entries(materialParameterRights))for(const right of rights)if(!rows.some(r=>r.TABLE_NAME===table&&r.PRIVILEGE_TYPE===right))throw Object.assign(Error('材料参数权限不完整'),{code:'APP_PRIVILEGES_MISSING'});
  const [migration]=await db.query("SELECT status FROM schema_migrations WHERE version='012'");if(migration?.status!=='applied')throw Object.assign(Error('材料参数迁移未完成'),{code:'MATERIAL_PARAMETERS_SCHEMA_REQUIRED'});
 }
 for(const column of submissionUpdates)if(!columns.some(r=>r.COLUMN_NAME===column))throw Object.assign(Error('快照审核列权限不完整'),{code:'APP_PRIVILEGES_MISSING'});
 await verifyMediaWatermarkSchema(db);
 return {通过:true,逐表权限:rows.length,快照审核列:columns.length,审计仅追加:true,快照正文不可更新:true,水印权限要求:watermarkEnabled,ESA权限要求:esaEnabled};
}
