import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {root,hash} from './migrate.js';
import {optionMaintenanceGuard,verifyOptionSchema} from './migrate-material-options.js';
const literal=v=>"'"+String(v).replaceAll("'","''")+"'";
const readRows=async(db,sql)=>{const value=await db.query('SELECT JSON_OBJECT('+sql);return value?value.split('\n').map(JSON.parse):[];};
export async function loadMaterialSeed(){
 const bytes=await readFile(path.join(root,'db/seeds/材料分类规格候选_XMind.json')),seed=JSON.parse(bytes);
 const paths=new Set();let groups=0,options=0;
 if(seed.source!=='小程序.xmind'||!/^[a-f0-9]{64}$/.test(seed.sha256)||seed.roots.length!==7)throw Error('SEED_SOURCE_REJECTED');
 const validate=(s,max)=>{if(typeof s!=='string'||!s.trim()||s!==s.trim()||[...s].length>max||/[\u0000-\u001f\\]/.test(s))throw Error('INVALID_SEED_NAME');};
 for(const r of seed.roots){validate(r.name,80);for(const s of r.specifications){validate(s.name,80);validate(s.filter1Label,40);validate(s.filter2Label,40);groups++;
  if(s.filter1Label!=='规格/尺寸'||s.filter2Label!=='材质/类型'||s.sourcePath.at(-1)!==s.name||s.sourcePath[1]!==r.name)throw Error('INVALID_SEED_PATH');
  for(const value of s.options){validate(value,100);const p=JSON.stringify([r.name,s.name,value]);if(paths.has(p))throw Error('DUPLICATE_SEED_PATH');paths.add(p);options++;}
 }}if(groups!==27||options!==85)throw Error('SEED_COUNTS_REJECTED');return {seed,checksum:hash(bytes),counts:{roots:7,groups,options}};
}
export async function seedMaterialOptions(options={}){
 const {db,apply=false,actorId}=options,name=await optionMaintenanceGuard(db,options),{seed,checksum,counts}=await loadMaterialSeed();
 let locked=false,transaction=false;
 try{
  locked=await db.query("SELECT GET_LOCK('mmj_migration:"+name+"',0)")==='1';if(!locked)throw Error('MIGRATION_LOCK_BUSY');
  if((await verifyOptionSchema(db)).length<4)throw Error('004_REQUIRED');
  if(apply&&(!/^[1-9]\d{0,19}$/.test(actorId||'')||await db.query("SELECT COUNT(*) FROM accounts WHERE id="+actorId+" AND role='super_admin' AND status='active'")!=='1'))throw Error('ACTIVE_SUPER_ADMIN_REQUIRED');
  await db.query(apply?'START TRANSACTION':'START TRANSACTION READ ONLY');transaction=true;
  const categories=await readRows(db,"'id',CAST(id AS CHAR),'parent',IF(parent_id IS NULL,NULL,CAST(parent_id AS CHAR)),'name',name,'label1',filter_1_label,'label2',filter_2_label) FROM material_categories ORDER BY id"+(apply?' FOR UPDATE':''));
  const existing=await readRows(db,"'category',CAST(category_id AS CHAR),'slot',slot,'name',name) FROM material_filter_options");
  const changes={roots:0,groups:0,options:0};
  for(let ri=0;ri<seed.roots.length;ri++){
   const r=seed.roots[ri];let parent=categories.find(c=>c.parent===null&&c.name===r.name);
   if(parent&&(parent.label1!==null||parent.label2!==null))throw Error('SEED_EXISTING_ROOT_CONFLICT');
   if(!parent){changes.roots++;parent={id:null};if(apply){await db.query('INSERT INTO material_categories(name,sort_order) VALUES ('+literal(r.name)+','+ri*10+')');parent.id=await db.query('SELECT CAST(LAST_INSERT_ID() AS CHAR)');}}
   for(let si=0;si<r.specifications.length;si++){
    const s=r.specifications[si];let cat=parent.id?categories.find(c=>c.parent===parent.id&&c.name===s.name):null;
    if(cat&&(cat.label1!==s.filter1Label||cat.label2!==s.filter2Label))throw Error('SEED_EXISTING_SPEC_CONFLICT');
    if(!cat){changes.groups++;cat={id:null};if(apply){await db.query('INSERT INTO material_categories(parent_id,name,filter_1_label,filter_2_label,sort_order) VALUES ('+parent.id+','+literal(s.name)+','+literal(s.filter1Label)+','+literal(s.filter2Label)+','+si*10+')');cat.id=await db.query('SELECT CAST(LAST_INSERT_ID() AS CHAR)');}}
    for(let vi=0;vi<s.options.length;vi++)if(!cat.id||!existing.some(o=>o.category===cat.id&&o.slot==='filter2'&&o.name===s.options[vi])){
     changes.options++;if(apply)await db.query("INSERT INTO material_filter_options(category_id,slot,name,sort_order) VALUES ("+cat.id+",'filter2',"+literal(s.options[vi])+','+vi*10+')');
    }
   }
  }
  if(apply&&Object.values(changes).some(Boolean))await db.query("INSERT INTO audit_logs(actor_account_id,action,target_type,result,request_id,details) VALUES ("+actorId+",'material_options.seed','material_categories','success',"+literal(randomUUID())+','+literal(JSON.stringify({source:'小程序.xmind',checksum,sourceSha256:seed.sha256,changes}))+')');
  await db.query(apply?'COMMIT':'ROLLBACK');transaction=false;return {sourceSha256:seed.sha256,checksum,counts,changes,applied:apply};
 }catch(e){if(transaction)await db.query('ROLLBACK').catch(()=>{});throw e;}
 finally{if(locked)await db.query("SELECT RELEASE_LOCK('mmj_migration:"+name+"')").catch(()=>{});}
}
