// 历史媒体与缺失字段均沿用默认水印；只有可信持久字段显式关闭才跳过叠加。
export function mediaWatermarkEnabled(row){
 return ![false,0,'0'].includes(row?.watermark_enabled);
}
