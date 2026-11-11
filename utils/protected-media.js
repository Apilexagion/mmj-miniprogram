const {getConfig}=require('../config/public');
const session=require('./session');
// 原生image/video没有通用Bearer请求头：用已认证downloadFile读取临时文件，不把Token放入URL。
function download(url,identity){
 const cfg=getConfig();if(!cfg.secure||!identity||!url.startsWith(cfg.origin+'/api/v1/media/'))return Promise.reject(Error('资料安全地址无效'));
 return new Promise((resolve,reject)=>wx.downloadFile({url,header:{Authorization:'Bearer '+identity},timeout:60000,success(r){if(r.statusCode===200&&r.tempFilePath)resolve(r.tempFilePath);else{if(r.tempFilePath)remove(r.tempFilePath);reject(Error('完整资料读取失败或授权已撤销'));}},fail(){reject(Error('完整资料暂未下载，请稍后再试'));}}));
}
function remove(file){try{wx.getFileSystemManager().unlink({filePath:file,fail(){}});}catch(_){}}
async function load(detail,stillCurrent,remember){
 const identity=session.getSession()?.token;if(!identity)throw Error('请重新确认身份');const result={images:[],videos:[]};
 for(const kind of ['images','videos'])for(const row of detail[kind]||[]){const file=await download(row.url,identity);if(!stillCurrent()||session.getSession()?.token!==identity){remove(file);throw Error('资料读取已取消');}remember(file);result[kind].push({...row,url:file,...(kind==='videos'?{poster:''}:{})});}
 return result;
}
module.exports={load,remove};
