// Explicit, approved administrator action only. Never called automatically or on startup.
export async function recoverLostDevice({sdk:f,auth,db,accountUid}){
  if(!auth.currentUser)throw Error('관리자 로그인이 필요합니다.');
  const r=(c,id)=>f.doc(db,'tripControl','v1',c,id);
  const role=await f.getDocFromServer(r('roles',auth.currentUser.uid));
  if(!role.exists()||role.data().role!=='admin')throw Object.assign(Error('관리자 권한이 필요합니다.'),{code:'permission-denied'});
  return f.runTransaction(db,async tx=>{
    const lock=await tx.get(r('locks',accountUid));if(!lock.exists())return {changed:false};
    const s=await tx.get(r('sessions',lock.data().sessionId)),v=await tx.get(r('vehicles',accountUid));
    if(!s.exists()||s.data().status==='ended')return {changed:false};
    const d=await tx.get(r('devices',s.data().ownerUid));if(!d.exists())throw Error('기기 정보를 먼저 확인해 주세요.');
    tx.update(d.ref,{enabled:false});tx.delete(r('grants',s.data().ownerUid));
    tx.update(s.ref,{status:'ended',generation:s.data().generation+1,changedAt:f.serverTimestamp()});
    tx.set(v.ref,{...v.data(),status:'ended',gps:'ended',generation:s.data().generation+1,sequence:v.data().sequence+1,lat:null,lng:null,positionAt:null,capturedAt:null,receivedAt:f.serverTimestamp()});
    return {changed:true,sessionId:s.id};
  },{maxAttempts:1});
}
