// Browser SDK adapter. No Admin SDK, privileged fixture writes, credentials or server needed.
import {validPoint} from './data-integrity.mjs?v=20261227';
export function createFirebaseTrip({sdk:f,auth,deviceAuth,db,deviceDb,namespace='tripControl/v1',now=Date.now}){
  const path=namespace.split('/'),ref=(store,c,id)=>f.doc(store,...path,c,id),ms=t=>t?.toMillis?.()||0;
  const error=code=>Object.assign(Error(code),{code});
  async function bounded(promise){let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(error('deadline-exceeded')),5000);})]);}finally{clearTimeout(timer);}}
  let session=null,vehicle=null,details=null,account=null,device=null,loaded=false,readError='',uid='',connected=false;
  let publicView=false;
  let stopPrivate=[],stopViewer=null,selection='',grantUntil=0,epoch=0,connecting=null;
  const listeners=new Set();
  function state(){
    const status=session?.status||vehicle?.status||'idle',matching=vehicle&&(!session||vehicle.sessionId===session.id&&vehicle.generation===session.generation);
    const recent=matching&&status==='active'&&vehicle.gps==='sharing'&&ms(vehicle.positionAt)>0&&now()-ms(vehicle.positionAt)>=0&&now()-ms(vehicle.positionAt)<=90000;
    const gps=readError?'disconnected':!loaded?'loading':status==='paused'?'paused':['idle','ended'].includes(status)?'ended':recent?'sharing':vehicle?.gps==='connecting'&&now()-ms(vehicle.receivedAt)<20000?'connecting':'disconnected';
    return {loaded:loaded&&!readError,status,gps,sessionId:session?.id||vehicle?.sessionId||'',owner:Boolean(session&&session.ownerUid===deviceAuth.currentUser?.uid&&device?.enabled),canEnd:Boolean(!publicView&&session&&account?.enabled&&auth.currentUser?.uid===session.accountUid),
      driverLabel:details?.driverLabel||vehicle?.driverLabel||'학교 셔틀',ownerLabel:'운행을 시작한 브라우저',routeId:session?.routeId||vehicle?.routeId||selection,routeName:details?.routeName||vehicle?.routeName||'',
      stopOrder:details?.stopOrder||[],startedAt:ms(session?.startedAt||vehicle?.startedAt),pausedAt:status==='paused'?ms(session?.changedAt):null,generation:session?.generation||vehicle?.generation||0,sequence:matching?vehicle.sequence:0,
      lastGpsAt:matching&&Number.isFinite(vehicle.lat)?ms(vehicle.positionAt):0,lat:recent?vehicle.lat:null,lng:recent?vehicle.lng:null,
      lastPosition:status!=='ended'&&matching&&Number.isFinite(vehicle.lat)?{lat:vehicle.lat,lng:vehicle.lng,at:ms(vehicle.positionAt)}:null,error:readError};
  }
  const emit=()=>{for(const listener of listeners)listener(state());};
  const bad=e=>{readError=e.code||'unavailable';emit();};
  function clear(){epoch++;stopPrivate.forEach(stop=>stop());stopPrivate=[];stopViewer?.();stopViewer=null;session=null;vehicle=null;details=null;account=null;device=null;loaded=false;readError='';grantUntil=0;connected=false;}
  function snap(store,c,id,cb){return f.onSnapshot(ref(store,c,id),{includeMetadataChanges:true},s=>{if(s.metadata.fromCache||s.metadata.hasPendingWrites)return;cb(s.exists()?s.data():null);},bad);}
  async function identity(){
    const user=auth.currentUser;if(!user)throw error('login-required');
    const provider=user.providerData?.some(p=>p.providerId==='password');
    if(!provider)throw error('login-required');
    account=await f.runTransaction(db,async tx=>{
      const target=ref(db,'accounts',user.uid),a=await tx.get(target);
      if(a.exists()){
        if(a.data().enabled!==true)tx.update(target,{enabled:true});
        return {...a.data(),enabled:true};
      }
      const value={enabled:true,displayName:'버스 기사'};
      tx.set(target,value);return value;
    },{maxAttempts:3});
    return user;
  }
  async function access(){
    if(!auth.currentUser)return 'viewer';
    await identity();return account?.enabled?'driver':'viewer';
  }
  async function prepareDevice(user,run){
    await deviceAuth.authStateReady();
    if(run!==epoch||auth.currentUser?.uid!==user.uid)throw error('aborted');
    if(!deviceAuth.currentUser)await f.signInAnonymously(deviceAuth);
    const deviceUid=deviceAuth.currentUser.uid;
    const previous=await f.getDocFromServer(ref(deviceDb,'devices',deviceUid));
    if(previous.exists()&&previous.data().accountUid!==user.uid)throw error('device-account-mismatch');
    if(previous.exists()&&!previous.data().enabled)throw error('device-disabled');
    if(run!==epoch||auth.currentUser?.uid!==user.uid)throw error('aborted');
    const value=previous.exists()?previous.data():await f.runTransaction(db,async tx=>{
      const target=ref(db,'devices',deviceUid),current=await tx.get(target);
      if(current.exists()){
        if(current.data().accountUid!==user.uid||!current.data().enabled)throw error('device-disabled');
        return current.data();
      }
      const record={accountUid:user.uid,enabled:true,label:'기사 브라우저'};
      tx.set(target,record);return record;
    },{maxAttempts:1});
    return {deviceUid,value};
  }
  function connect(){if(connecting)return connecting;connecting=connectOnce().finally(()=>{connecting=null;});return connecting;}
  async function connectOnce(){
    clear();const run=epoch;
    if(publicView||!auth.currentUser){loaded=true;connected=true;selectRoute(selection,true);return {key:'public-viewer',label:'이용자'};}
    const user=await identity();if(run!==epoch)throw error('aborted');uid=user.uid;
    if(!account?.enabled){await access();loaded=true;connected=true;selectRoute(selection,true);return {key:'approved-viewer',label:'승인된 이용자'};}
    const prepared=await prepareDevice(user,run),deviceUid=prepared.deviceUid;device=prepared.value;
    if(run!==epoch)throw error('aborted');let sessionStop=null,detailStop=null;
    stopPrivate.push(()=>{sessionStop?.();detailStop?.();});
    stopPrivate.push(snap(db,'accounts',uid,a=>{account=a;if(!a?.enabled)bad(error('permission-denied'));}));
    if(deviceUid)stopPrivate.push(snap(db,'devices',deviceUid,d=>{device=d;if(!d?.enabled||d.accountUid!==uid){device=null;emit();}}));
    stopPrivate.push(snap(db,'locks',uid,lock=>{
      sessionStop?.();detailStop?.();session=null;details=null;
      if(!lock){loaded=true;emit();return;}
      sessionStop=snap(db,'sessions',lock.sessionId,s=>{if(run!==epoch)return;session=s;loaded=true;emit();});
      detailStop=snap(db,'details',lock.sessionId,d=>{details=d;emit();});
    }));
    stopPrivate.push(snap(db,'vehicles',uid,v=>{vehicle=v;emit();}));connected=true;
    return {key:deviceUid||'read-only',label:'기사 브라우저'};
  }
  async function lease(){
    if(!auth.currentUser||auth.currentUser.uid!==uid||!deviceAuth.currentUser||!device?.enabled||device.accountUid!==uid)throw error('device-auth-required');
    const expiresAt=now()+110000;
    await bounded(f.setDoc(ref(db,'grants',deviceAuth.currentUser.uid),{accountUid:uid,issuedAt:f.serverTimestamp(),expiresAt:f.Timestamp.fromMillis(expiresAt)}));grantUntil=expiresAt;return expiresAt;
  }
  async function own(id){
    if(!auth.currentUser||auth.currentUser.uid!==uid||!deviceAuth.currentUser)throw error('login-required');
    const snapshot=await f.getDocFromServer(ref(deviceDb,'sessions',id));
    if(!snapshot.exists()||snapshot.data().ownerUid!==deviceAuth.currentUser.uid)throw error('permission-denied');return snapshot.data();
  }
  async function confirm(id){
    const [s,v,d]=await Promise.all([f.getDocFromServer(ref(db,'sessions',id)),f.getDocFromServer(ref(db,'vehicles',uid)),f.getDocFromServer(ref(db,'details',id))]);
    session=s.data();vehicle=v.data();details=d.data();loaded=true;readError='';emit();
  }
  function position(s,d,v,patch={}){return {sessionId:s.id,routeId:s.routeId,status:s.status,generation:s.generation,sequence:(v?.sequence||0)+1,gps:s.status==='active'?'connecting':s.status,lat:null,lng:null,positionAt:null,capturedAt:null,driverLabel:d.driverLabel,routeName:d.routeName,startedAt:s.startedAt,receivedAt:f.serverTimestamp(),...patch};}
  async function act(action,p){
    if(action==='start'){
      const expiresAt=await lease(),route=await f.getDocFromServer(f.doc(db,'routes',p.routeId));
      if(!route.exists())throw error('route-missing');const r=route.data();
      if(!Array.isArray(r.stops)||r.stops.length<2||r.stops.some(s=>!validPoint(s)))throw error('route-invalid');
      const id=f.doc(f.collection(deviceDb,...path,'sessions')).id;
      const s={id,accountUid:uid,ownerUid:deviceAuth.currentUser.uid,routeId:p.routeId,status:'active',generation:1,gpsIntervalMs:30000,startedAt:f.serverTimestamp(),changedAt:f.serverTimestamp()};
      const d={driverLabel:device.publicLabel||account.displayName,routeName:r.name,stopOrder:r.stops};
      await f.runTransaction(deviceDb,async tx=>{
        const lock=await tx.get(ref(deviceDb,'locks',uid)),routeLock=await tx.get(ref(deviceDb,'routeLocks',p.routeId));
        // Other accounts' sessions are private. The route lock is read for transaction
        // conflicts; server rules check its previous session before allowing reuse.
        if(lock.exists()){const previous=await tx.get(ref(deviceDb,'sessions',lock.data().sessionId));if(!previous.exists()||previous.data().status!=='ended')throw error('already-exists');}
        tx.set(ref(deviceDb,'sessions',id),s);tx.set(ref(deviceDb,'details',id),d);tx.set(ref(deviceDb,'locks',uid),{sessionId:id});tx.set(ref(deviceDb,'routeLocks',p.routeId),{sessionId:id});tx.set(ref(deviceDb,'vehicles',uid),position(s,d));
      },{maxAttempts:1});await confirm(id);return {sessionId:id,expiresAt};
    }
    if(action==='renew'){const s=await own(p.sessionId);if(s.status!=='active')throw error('failed-precondition');return {expiresAt:await lease()};}
    if(action==='gps'||action==='signal'){
      if(!session||!details)throw error('failed-precondition');
      // One write. Server rules independently validate identity, grant, session, sequence and timestamp.
      await f.setDoc(ref(deviceDb,'vehicles',uid),position(session,details,vehicle,{generation:p.generation??session.generation,sequence:p.sequence??(vehicle?.sequence||0)+1,capturedAt:action==='gps'?f.Timestamp.fromMillis(p.capturedAt??now()):(vehicle?.capturedAt??null),positionAt:action==='gps'?f.serverTimestamp():(vehicle?.positionAt??null),gps:action==='gps'?'sharing':'disconnected',lat:action==='gps'?p.lat:(vehicle?.lat??null),lng:action==='gps'?p.lng:(vehicle?.lng??null)}));return {stored:true};
    }
    if(action==='end'){
      if(publicView||!auth.currentUser||auth.currentUser.uid!==uid)throw error('login-required');
      await f.runTransaction(db,async tx=>{
        const s=await tx.get(ref(db,'sessions',p.sessionId));
        if(!s.exists()||s.data().accountUid!==auth.currentUser.uid)throw error('permission-denied');
        if(s.data().status==='ended')return;
        const v=await tx.get(ref(db,'vehicles',uid)),d=await tx.get(ref(db,'details',p.sessionId));
        if(!v.exists()||!d.exists())throw error('failed-precondition');
        const next={...s.data(),status:'ended',generation:s.data().generation+1,changedAt:f.serverTimestamp()};
        tx.update(s.ref,{status:'ended',generation:next.generation,changedAt:f.serverTimestamp()});
        tx.set(v.ref,position(next,d.data(),v.data()));
      },{maxAttempts:3});
      await confirm(p.sessionId);return {ended:true};
    }
    const target={pause:'paused',resume:'active'}[action];if(!target)throw error('invalid-argument');
    const current=await own(p.sessionId);if(action==='resume'&&current.status!=='paused'||current.status==='ended')throw error('failed-precondition');
    const expiresAt=await lease();
    await f.runTransaction(deviceDb,async tx=>{
      const s=await tx.get(ref(deviceDb,'sessions',p.sessionId)),v=await tx.get(ref(deviceDb,'vehicles',uid)),d=await tx.get(ref(deviceDb,'details',p.sessionId));
      const next={...s.data(),status:target,generation:s.data().generation+1,changedAt:f.serverTimestamp()};
      tx.update(s.ref,{status:target,generation:next.generation,changedAt:f.serverTimestamp()});tx.set(v.ref,position(next,d.data(),v.data()));
    },{maxAttempts:1});await confirm(p.sessionId);return {expiresAt};
  }
  function selectRoute(routeId,force=false){
    selection=routeId||'';if(account?.enabled||!connected||!force&&stopViewer&&vehicle?.routeId===selection)return;
    stopViewer?.();vehicle=null;loaded=true;readError='';emit();if(!selection)return;
    const q=f.query(f.collection(db,...path,'vehicles'),f.where('routeId','==',selection),f.limit(1));
    stopViewer=f.onSnapshot(q,{includeMetadataChanges:true},s=>{if(s.metadata.fromCache||s.metadata.hasPendingWrites)return;vehicle=s.docs[0]?.data()||null;emit();},bad);
  }
  async function logout(){
    let failure;
    try{if(auth.currentUser&&deviceAuth.currentUser)await bounded(f.deleteDoc(ref(db,'grants',deviceAuth.currentUser.uid)));}catch(e){failure=e;}
    clear();const results=await Promise.allSettled([bounded(f.signOut(auth)),bounded(f.signOut(deviceAuth))]);if(results.some(r=>r.status==='rejected'))failure=error('logout-unconfirmed');if(failure)throw failure;
  }
  return {virtual:false,access,logout,selectRoute,state,setPublicView(value){publicView=value;},setVisible(visible){if(!connected||account?.enabled)return;if(!visible){stopViewer?.();stopViewer=null;vehicle=null;loaded=false;emit();}else{loaded=true;selectRoute(selection,true);}},canCapture:()=>Boolean(auth.currentUser?.uid===uid&&device?.enabled&&session?.status==='active'&&session?.ownerUid===deviceAuth.currentUser?.uid),subscribe(fn,onError){listeners.add(fn);fn(state());return()=>listeners.delete(fn);},
    async request(action,p={}){if(action==='connect')return connect();if(action==='state')return state();if(action==='action')return act(p.action,p);throw error('invalid-argument');},
    close(){clear();listeners.clear();},tick:emit,get accountUid(){return uid;},get grantUntil(){return grantUntil;}};
}
