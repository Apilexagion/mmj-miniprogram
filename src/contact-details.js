import regions from './地区候选.json' with {type:'json'};
// 与原生地区选择器同源的三级名称路径；直辖市及无辖区城市遵循选择器实际层级。
export function contactRegion(value){
  if(typeof value==='string'){try{value=JSON.parse(value);}catch{return null;}}
  if(!Array.isArray(value)||value.length!==3||value.some(v=>typeof v!=='string'))return null;
  const row=value.map(v=>v.trim());
  return Object.hasOwn(regions,row[0])&&Object.hasOwn(regions[row[0]],row[1])&&regions[row[0]][row[1]].includes(row[2])?row:null;
}
