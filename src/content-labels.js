import {own,text,ids,failure} from './content-common.js';

export function labelNames(value){
 if(!Array.isArray(value)||value.length>100)throw failure(422,'INVALID_TAG_NAMES','普通标签最多100项');
 return [...new Set(value.map(v=>text(v,80)))];
}
// 只允许随本次业务事务创建普通标签，不扩展场景、风格或标签管理权限。
export async function resolveContentLabels(tx,input,req,actor,audit){
 if(!own(input,'tagNames'))return;
 const result=[...(input.tagIds||[])];
 for(const name of input.tagNames){
  let [row]=await tx.query("SELECT id,name,enabled FROM tags WHERE kind='label' AND name=? FOR UPDATE",[name]);
  if(!row){
   try{
    await tx.query("INSERT INTO tags(kind,name,enabled,sort_order) VALUES ('label',?,1,0)",[name]);
    [row]=await tx.query('SELECT id,name,enabled FROM tags WHERE id=LAST_INSERT_ID()');
    await audit(tx,req,actor,'tags.create','tags',row.id,{fields:['name','kind'],source:'content_save'});
   }catch(e){if(e.code!=='ER_DUP_ENTRY')throw e;[row]=await tx.query("SELECT id,name,enabled FROM tags WHERE kind='label' AND name=? FOR UPDATE",[name]);}
  }
  if(!row?.enabled)throw failure(422,'DISABLED_TAG','存在同名停用标签，请在标签管理处理后再保存');
  result.push(String(row.id));
 }
 input.tagIds=ids(result);delete input.tagNames;
}
