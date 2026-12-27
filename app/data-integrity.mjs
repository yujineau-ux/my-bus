export const stopKey=s=>[s?.name,Number(s?.lat),Number(s?.lng)].join('|');
export const validPoint=s=>s&&typeof s.name==='string'&&s.name.trim()&&Number.isFinite(Number(s.lat))&&Number.isFinite(Number(s.lng))&&Math.abs(Number(s.lat))<=90&&Math.abs(Number(s.lng))<=180;
export function referencesStop(route,stop){return Boolean(stop)&&(route.stops||[]).some(s=>s.id?s.id===stop.id:stopKey(s)===stopKey(stop));}
export function routePayload(name,stops){
  if(!name?.trim()||!Array.isArray(stops)||stops.length<2||stops.length>100||stops.some(s=>!validPoint(s)))throw Error('노선 이름과 올바른 장소 2~100곳을 확인해 주세요.');
  const keys=stops.map(s=>s.id||stopKey(s));if(new Set(keys).size!==keys.length)throw Error('동일한 장소를 중복 선택할 수 없습니다.');
  return {name:name.trim(),stops:stops.map(({id,name,lat,lng,snapshotOnly})=>({...(id&&!snapshotOnly?{id}:{}),name,lat:Number(lat),lng:Number(lng)}))};
}
// Firestore watch and transaction responses may enumerate map fields differently.
// Keep array order and timestamp precision, but compare maps by their keys.
function canonical(value){
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  return value;
}
const stamp=value=>value&&typeof value.seconds==='number'?{seconds:value.seconds,nanoseconds:value.nanoseconds??0}:value?.toMillis?.()??value??null;
export function versionOf(value){return JSON.stringify(canonical({updatedAt:stamp(value?.updatedAt),createdAt:stamp(value?.createdAt),createdBy:value?.createdBy,name:value?.name,lat:value?.lat,lng:value?.lng,stops:value?.stops}));}
export function mutationErrorMessage(error,kind){
  if(error?.code==='record-changed')return error.message;
  if(error?.code==='permission-denied')return kind==='routes'?'기사 승인 상태 또는 노선의 운행 상태를 확인해 주세요. 운행 중이거나 일시정지된 노선은 먼저 운행을 종료해야 삭제할 수 있습니다.':'변경 권한을 확인해 주세요. 장소는 본인이 등록한 계정으로 변경할 수 있습니다.';
  if(error?.code==='unauthenticated')return '로그인이 만료되었습니다. 다시 로그인해 주세요.';
  if(['unavailable','deadline-exceeded'].includes(error?.code))return '서버에 연결하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.';
  if(error?.code==='aborted')return '다른 기기에서 동시에 변경했습니다. 새로고침 후 다시 시도해 주세요.';
  return '삭제하지 못했습니다. 새로고침 후 다시 시도해 주세요. ('+(error?.code||'unknown')+')';
}
export async function checkedMutation(sdk,db,kind,id,expected,patch){
  return sdk.runTransaction(db,async tx=>{const ref=sdk.doc(db,kind,id),snapshot=await tx.get(ref);if(!snapshot.exists()||versionOf(snapshot.data())!==versionOf(expected))throw Object.assign(Error('다른 기기에서 변경한 자료입니다. 목록을 확인한 뒤 다시 시도해 주세요.'),{code:'record-changed'});if(patch===null)tx.delete(ref);else tx.update(ref,{...patch,updatedAt:sdk.serverTimestamp()});},{maxAttempts:1});
}
const pendingCreates=new Map();
export async function createRecord(sdk,db,kind,payload){
  const key=JSON.stringify([kind,payload.createdBy,versionOf(payload)]);
  if(pendingCreates.has(key))return pendingCreates.get(key);
  const ref=sdk.doc(sdk.collection(db,kind));
  const task=sdk.runTransaction(db,async tx=>{if((await tx.get(ref)).exists())throw Error('이미 존재하는 문서는 덮어쓰지 않습니다.');tx.set(ref,payload);return {id:ref.id};},{maxAttempts:1});
  pendingCreates.set(key,task);try{return await task;}finally{pendingCreates.delete(key);}
}

// Editing keeps the route's saved coordinates even if the catalog entry was removed.
export function routeEditCatalog(route,catalog){
  const saved=(route.stops||[]).map((s,index)=>{
    const current=catalog.find(c=>s.id?c.id===s.id:stopKey(c)===stopKey(s));
    return {...s,id:s.id||current?.id||`snapshot:${route.id}:${index}`,snapshotOnly:!s.id&&!current};
  });
  return {selected:saved.map(s=>s.id),stops:[...saved,...catalog.filter(c=>!saved.some(s=>s.id===c.id))]};
}
