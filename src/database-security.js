// 只读验证当前应用账号的最终权限；禁止启动时自动GRANT或掩盖宽授权。
export const baseTables=Object.freeze(['accounts','auth_sessions','material_categories','brands','tags','materials','design_plans','renovation_cases','content_tags','plan_materials','favorites','media_files','home_items','media_refs','material_filter_options','customer_design_access']);
export const submissionUpdates=Object.freeze(['state','version','reviewed_by','reviewed_at','return_reason','published_plan_id','published_plan_version']);
export async function verifyApplicationPrivileges(db){
 const principal="CONCAT(CHAR(39),SUBSTRING_INDEX(CURRENT_USER(),'@',1),CHAR(39),'@',CHAR(39),SUBSTRING_INDEX(CURRENT_USER(),'@',-1),CHAR(39))";
 const global=await db.query('SELECT PRIVILEGE_TYPE FROM information_schema.USER_PRIVILEGES WHERE GRANTEE='+principal+" AND PRIVILEGE_TYPE<>'USAGE'");
 const schema=await db.query('SELECT TABLE_SCHEMA,PRIVILEGE_TYPE FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE='+principal);
 if(global.length||schema.length)throw Object.assign(Error('应用账号存在宽权限，拒绝启动'),{code:'APP_BROAD_PRIVILEGES'});
 const rows=await db.query('SELECT TABLE_SCHEMA,TABLE_NAME,PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE='+principal);
 const desired=Object.fromEntries(baseTables.map(t=>[t,['SELECT','INSERT','UPDATE','DELETE']]));Object.assign(desired,{customer_design_access:['SELECT','INSERT','UPDATE'],audit_logs:['SELECT','INSERT'],design_plan_drafts:['SELECT','INSERT','UPDATE'],design_plan_submissions:['SELECT','INSERT'],design_plan_work_refs:['SELECT','INSERT','DELETE'],schema_migrations:['SELECT'],phase2_probe:['SELECT','INSERT','UPDATE','DELETE']});
 const [{name,activeRole}]=await db.query('SELECT DATABASE() AS name,CURRENT_ROLE() AS activeRole');if(activeRole!=='NONE')throw Object.assign(Error('应用账号不得继承角色权限'),{code:'APP_ROLE_PRIVILEGES'});
 for(const row of rows)if(row.TABLE_SCHEMA!==name||!desired[row.TABLE_NAME]?.includes(row.PRIVILEGE_TYPE)||row.IS_GRANTABLE!=='NO')throw Object.assign(Error('应用账号逐表权限异常'),{code:'APP_TABLE_PRIVILEGES'});
 const columns=await db.query('SELECT TABLE_SCHEMA,TABLE_NAME,COLUMN_NAME,PRIVILEGE_TYPE,IS_GRANTABLE FROM information_schema.COLUMN_PRIVILEGES WHERE GRANTEE='+principal);
 for(const row of columns)if(row.TABLE_SCHEMA!==name||row.TABLE_NAME!=='design_plan_submissions'||row.PRIVILEGE_TYPE!=='UPDATE'||!submissionUpdates.includes(row.COLUMN_NAME)||row.IS_GRANTABLE!=='NO')throw Object.assign(Error('应用账号列权限异常'),{code:'APP_COLUMN_PRIVILEGES'});
 for(const table of [...baseTables,'audit_logs','design_plan_drafts','design_plan_submissions','design_plan_work_refs'])for(const right of desired[table])if(!rows.some(r=>r.TABLE_NAME===table&&r.PRIVILEGE_TYPE===right))throw Object.assign(Error('应用账号权限不完整'),{code:'APP_PRIVILEGES_MISSING'});
 for(const column of submissionUpdates)if(!columns.some(r=>r.COLUMN_NAME===column))throw Object.assign(Error('快照审核列权限不完整'),{code:'APP_PRIVILEGES_MISSING'});
 return {通过:true,逐表权限:rows.length,快照审核列:columns.length,审计仅追加:true,快照正文不可更新:true};
}
