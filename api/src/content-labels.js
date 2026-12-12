import {own,text,ids,failure,M} from './content-common.js';

export function labelNames(value){
 if(!Array.isArray(value)||value.length>100)throw failure(422,'INVALID_TAG_NAMES','普通标签最多100项');
 return [...new Set(value.map(v=>{const name=text(v,80);if(/[\u0000-\u001f]/.test(name))throw failure(422,'INVALID_TAG_NAMES','字典名称不能包含换行或控制字符');return name;}))];
}
// 字典草稿与内容同事务提交；场景、风格继续沿用字典管理的管理员门禁。
export async function resolveContentLabels(tx,input,req,actor,audit){
 const fields=[['tagNames','label'],['sceneNames','scene'],['styleNames','style']];
 if(!fields.some(([field])=>own(input,field)))return;
 const result=[...(input.tagIds||[])];
 for(const [field,kind]of fields)for(const name of input[field]||[]){
  let [row]=await tx.query('SELECT id,name,enabled FROM tags WHERE kind=? AND name=? FOR UPDATE',[kind,name]);
  if(!row){
   if(kind!=='label'&&!M.includes(actor.role))throw failure(403,'FORBIDDEN','新增场景或装修风格需要管理员权限');
   try{
    await tx.query('INSERT INTO tags(kind,name,enabled,sort_order) VALUES (?,?,1,0)',[kind,name]);
    [row]=await tx.query('SELECT id,name,enabled FROM tags WHERE id=LAST_INSERT_ID()');
    await audit(tx,req,actor,'tags.create','tags',row.id,{fields:['name','kind'],source:'content_save'});
   }catch(e){if(e.code!=='ER_DUP_ENTRY')throw e;[row]=await tx.query('SELECT id,name,enabled FROM tags WHERE kind=? AND name=? FOR UPDATE',[kind,name]);}
  }
  if(!row?.enabled)throw failure(422,'DISABLED_TAG','存在同名停用标签，请在标签管理处理后再保存');
  result.push(String(row.id));
 }
 input.tagIds=ids(result);for(const [field]of fields)delete input[field];
}
