import {contentType} from './content-common.js';
import {protectedMediaSQL} from './plan-access.js';
export async function loadContentBatch(tx,type,rows,admin=false,full=admin){
 const ids=rows.map(r=>String(r.id)),out={tags:new Map(),media:new Map(),categories:new Map(),brands:new Map()};if(!ids.length)return out;
 const {column}=contentType(type);
 const tags=await tx.query("SELECT ct."+column+" AS owner_id,t.id,t.kind,t.name,t.enabled FROM content_tags ct JOIN tags t ON t.id=ct.tag_id WHERE ct."+column+" IN (?)"+(type==='materials'?" AND t.kind='label'":'')+(admin?'':' AND t.enabled=1')+' ORDER BY t.sort_order,t.id',[ids]);
 const media=await tx.query("SELECT r."+column+" AS owner_id,f.id,f.kind,f.mime_type,f.size_bytes,f.watermark_enabled,f.video_codec,f.audio_codec,r.sort_order,r.is_cover,r.area_tag_id FROM media_refs r JOIN media_files f ON f.id=r.media_id WHERE r."+column+" IN (?) AND f.state='ready' AND f.purpose='business'"+(type==='plans'&&!full?" AND r.is_cover=1 AND f.kind='image'":full?'':' AND NOT '+protectedMediaSQL())+' ORDER BY r.sort_order,r.id',[ids]);
 for(const [name,items] of [['tags',tags],['media',media]])for(const row of items){const key=String(row.owner_id);if(!out[name].has(key))out[name].set(key,[]);out[name].get(key).push(row);}
 if(type==='materials'){
  for(const [name,table,columnName]of [['categories','material_categories','category_id'],['brands','brands','brand_id']]){const targets=[...new Set(rows.filter(r=>r[columnName]!==null).map(r=>String(r[columnName])))];if(targets.length)for(const row of await tx.query('SELECT id,name FROM '+table+' WHERE id IN (?)',[targets]))out[name].set(String(row.id),row);}
 }
 return out;
}
