// 只读容量与保留候选汇总；不输出客户/媒体标识，不执行删除或修改状态。
import {loadConfig} from '../src/config.js';import {createDatabase} from '../src/database.js';
const db=createDatabase(loadConfig().database);try{
 const [sessions]=await db.query("SELECT COUNT(*) total,SUM(expires_at<UTC_TIMESTAMP(3)) expired,SUM(expires_at<UTC_TIMESTAMP(3)-INTERVAL 30 DAY) expiredOver30Days FROM auth_sessions");
 const media=await db.query("SELECT purpose,state,COUNT(*) count,COALESCE(SUM(size_bytes),0) bytes FROM media_files GROUP BY purpose,state ORDER BY purpose,state");
 const [unused]=await db.query("SELECT COUNT(*) count,COALESCE(SUM(f.size_bytes),0) bytes FROM media_files f WHERE f.purpose='business' AND f.state='ready' AND NOT EXISTS(SELECT 1 FROM media_refs r WHERE r.media_id=f.id) AND NOT EXISTS(SELECT 1 FROM design_plan_work_refs r WHERE r.media_id=f.id)");
 console.log(JSON.stringify({时间:new Date().toISOString(),只读:true,自动清理:false,会话:sessions,媒体汇总:media,无当前或历史引用的上传:unused,边界:'草稿、快照、媒体、收藏、授权和轮播均不清理；保留期限待明确批准'}));
}finally{await db.close();}
