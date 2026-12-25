export const stopKey=s=>[s?.name,Number(s?.lat),Number(s?.lng)].join('|');
export const validPoint=s=>s&&typeof s.name==='string'&&s.name.trim()&&Number.isFinite(Number(s.lat))&&Number.isFinite(Number(s.lng))&&Math.abs(Number(s.lat))<=90&&Math.abs(Number(s.lng))<=180;
export function referencesStop(route,stop){return (route.stops||[]).some(s=>s.id?s.id===stop.id:stopKey(s)===stopKey(stop));}
export function routePayload(name,stops){
  if(!name?.trim()||!Array.isArray(stops)||stops.length<2||stops.length>100||stops.some(s=>!validPoint(s)))throw Error('노선 이름과 올바른 장소 2~100곳을 확인해 주세요.');
  const keys=stops.map(s=>s.id||stopKey(s));if(new Set(keys).size!==keys.length)throw Error('동일한 장소를 중복 선택할 수 없습니다.');
  return {name:name.trim(),stops:stops.map(({id,name,lat,lng})=>({...(id?{id}:{}),name,lat:Number(lat),lng:Number(lng)}))};
}
export function versionOf(value){return JSON.stringify({updatedAt:value?.updatedAt?.toMillis?.()??value?.updatedAt??null,createdAt:value?.createdAt?.toMillis?.()??value?.createdAt??null,name:value?.name,lat:value?.lat,lng:value?.lng,stops:value?.stops});}
export async function checkedMutation(sdk,db,kind,id,expected,patch){
  return sdk.runTransaction(db,async tx=>{const ref=sdk.doc(db,kind,id),snapshot=await tx.get(ref);if(!snapshot.exists()||versionOf(snapshot.data())!==versionOf(expected))throw Error('다른 기기에서 변경한 자료입니다. 목록을 확인한 뒤 다시 시도해 주세요.');if(patch===null)tx.delete(ref);else tx.update(ref,{...patch,updatedAt:sdk.serverTimestamp()});},{maxAttempts:1});
}
const pendingCreates=new Map();
export async function createRecord(sdk,db,kind,payload){
  const key=JSON.stringify([kind,payload.createdBy,versionOf(payload)]);
  if(pendingCreates.has(key))return pendingCreates.get(key);
  const ref=sdk.doc(sdk.collection(db,kind));
  const task=sdk.runTransaction(db,async tx=>{if((await tx.get(ref)).exists())throw Error('이미 존재하는 문서는 덮어쓰지 않습니다.');tx.set(ref,payload);return {id:ref.id};},{maxAttempts:1});
  pendingCreates.set(key,task);try{return await task;}finally{pendingCreates.delete(key);}
}
