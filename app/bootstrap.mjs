import {createFirebaseTrip} from './firebase-trip.mjs';
export async function startRuntime({sdk:f,auth,db,firebaseConfig,settings}){
  await auth.authStateReady();
  const deviceName=settings.mode==='emulator'?settings.deviceName:'bus-device';
  const deviceApp=f.getApps().find(a=>a.name===deviceName)||f.initializeApp(firebaseConfig,deviceName);
  const deviceAuth=f.getAuth(deviceApp),deviceDb=f.getFirestore(deviceApp);
  if(settings.mode==='emulator'){
    f.connectAuthEmulator(deviceAuth,'http://127.0.0.1:9099',{disableWarnings:true});
    f.connectFirestoreEmulator(deviceDb,'127.0.0.1',8080);
  }
  await f.setPersistence(deviceAuth,f.browserLocalPersistence);
  await deviceAuth.authStateReady();
  const adapter=createFirebaseTrip({sdk:f,auth,deviceAuth,db,deviceDb,namespace:settings.namespace});
  window.busTripTransport=adapter;

  const head=document.querySelector('.driver-console-head');
  const tools=document.createElement('div');tools.style.cssText='display:flex;gap:8px;flex-wrap:wrap;align-items:center';
  const logout=document.createElement('button');logout.type='button';logout.className='driver-close-console';logout.textContent='로그아웃';
  tools.append(logout);head.append(tools);
  const notice=document.createElement('p');notice.className='form-help';notice.style.cssText='margin:12px 0;font-size:12px;overflow-wrap:anywhere';
  head.after(notice);notice.textContent='운행 시작/재개는 위치 공유 동의입니다. 화면 잠금·브라우저 종료·다른 앱 전환 시 위치 공유가 끊길 수 있습니다. 화면으로 돌아온 후 직접 재연결해 주세요.';
  async function exit(){window.dispatchEvent(new Event('bus-logout'));try{await adapter.logout();notice.textContent='로그아웃했습니다.';}catch{notice.textContent='이 기기의 GPS를 중단하고 로그아웃했습니다. 서버 권한 회수는 확인되지 않았으며 기존 승인은 최대 2분 안에 만료됩니다.';}returnToRoleScreen();}
  logout.onclick=exit;
  const viewerLogout=logout.cloneNode(true);viewerLogout.className='preference-open';viewerLogout.style.cssText='font-size:11px;margin-top:10px';viewerLogout.onclick=exit;document.querySelector('.sidebar').append(viewerLogout);
  window.busBeforeLogin=async email=>{if(auth.currentUser&&auth.currentUser.email?.toLowerCase()!==email.trim().toLowerCase()){window.dispatchEvent(new Event('bus-logout'));await adapter.logout();}};
  let first=true;
  const stopAuth=f.onAuthStateChanged(auth,user=>{if(first){first=false;return;}if(!user){window.dispatchEvent(new Event('bus-logout'));adapter.close();f.signOut(deviceAuth).catch(()=>{});}else window.dispatchEvent(new Event('bus-auth-changed'));});
  document.getElementById('role-user').onclick=async()=>{
    window.loginRole='viewer';try{await adapter.access();openDashboard();}catch{document.getElementById('driver-title').textContent='학교 이용자 로그인';document.getElementById('driver-notice').textContent='학교에서 승인한 계정으로 로그인해 주세요. 학생 이름이나 개인 위치는 수집하지 않습니다.';document.getElementById('driver-modal').hidden=false;}
  };
  document.getElementById('role-driver').onclick=()=>{window.loginRole='driver';document.getElementById('driver-title').textContent='기사 로그인';document.getElementById('driver-modal').hidden=false;};
  window.addEventListener('bus-preference-changed',e=>adapter.selectRoute(e.detail.routeId));
  window.addEventListener('bus-route-selected',e=>adapter.selectRoute(e.detail));
  document.addEventListener('visibilitychange',()=>adapter.setVisible(document.visibilityState==='visible'));
  adapter.selectRoute(readPreference().routeId);
  const ticker=setInterval(()=>adapter.tick(),5000);
  if(settings.mode==='emulator')window.dispatchEvent(new CustomEvent('bus-demo-ready',{detail:{sdk:f,auth,adapter}}));
  window.addEventListener('pagehide',()=>{clearInterval(ticker);stopAuth();adapter.source?.stop();adapter.close();});
  import('./trip-ui.mjs').catch(()=>{document.getElementById('trip-status').textContent='운행 화면을 준비하지 못했습니다. 다시 열어 주세요.';});
}
