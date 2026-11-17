// 单位均为字节；上限由服务端统一控制，前端从只读配置接口读取。
export function importLimits(env=process.env){
 const number=(key,value,min,max)=>{const n=Number(env[key]??value);if(!Number.isSafeInteger(n)||n<min||n>max)throw Error(key+'配置无效');return n;};
 return Object.freeze({records:500,materialsImages:5000,plansImages:10000,perRecord:100,
  zipBytes:number('IMPORT_ZIP_MAX_BYTES',2_000_000_000,1_000_000,2_000_000_000),
  expandedBytes:number('IMPORT_EXPANDED_MAX_BYTES',6_000_000_000,1_000_000,12_000_000_000),
  tempBytes:number('IMPORT_TEMP_MAX_BYTES',12_000_000_000,1_000_000,50_000_000_000),
  reserveBytes:number('IMPORT_DISK_RESERVE_BYTES',2_000_000_000,100_000_000,20_000_000_000),
  imageBytes:15_000_000,excelBytes:8_000_000,entries:12000,concurrent:1,validationConcurrent:2,
  uploadSeconds:1800,precheckSeconds:3600,ttlHours:48});
}
