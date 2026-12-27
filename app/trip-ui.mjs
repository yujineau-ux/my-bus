// Local virtual trip UI. This module is served only by preview.mjs, never by the operational page.
import {TripController} from './trip-controller.mjs';
import {GpsSource} from './gps-source.mjs?v=20261227';
const adapter=window.busTripTransport;
if(!adapter)throw Error('Trip transport required');
const virtual=adapter.virtual===true;
const virtualGps=virtual||window.busUseVirtualGps===true;
if(!window.localTripPageReady)await new Promise(ok=>window.addEventListener('local-trip-page-ready',ok,{once:true}));
const $=id=>document.getElementById(id);
const first=$('trip-start'),end=$('trip-stop'),status=$('trip-status'),startModal=$('trip-start-modal'),endModal=$('trip-end-modal');
const info=$('trip-controls').parentElement.querySelector('p');
info.style.height='48px';info.style.overflow='auto';info.style.lineHeight='1.5';
const sidebar=document.querySelector('.sidebar-bottom');sidebar.style.whiteSpace='pre-line';
const labels={loading:'운행 정보 확인 중',connecting:'GPS 연결 준비 중',sharing:'GPS 공유 중',paused:'GPS 공유 일시정지',disconnected:'GPS 연결 끊김',ended:'운행 종료'};
let state={loaded:false,status:'idle',gps:'loading'},connection=null,controller=null,sampleTimer=null,renewTimer=null,collecting=false,busy=false,uncertain='',localError='',streamAbort=null,step=0,streamRetries=0,retryTimer=null,leaving=false,transportError=false;
const mode=()=>virtualGps?(new URLSearchParams(location.search).get('state')||'normal'):'normal';
const failure=()=>mode()==='quota-error'?'resource-exhausted':mode()==='save-error'?'unavailable':'';
const message=e=>({ 'login-required':'로그인이 필요합니다.', 'membership-required':'학교의 이용 승인이 필요합니다.', 'device-auth-required':'기기 확인에 실패했습니다. 다시 로그인해 주세요.', 'device-disabled':'이 브라우저의 운행 권한이 해제되었습니다. 학교 관리자에게 문의해 주세요.', 'device-account-mismatch':'이전 계정의 기기 정보가 남아 있습니다. 로그아웃 후 다시 로그인해 주세요.', 'route-missing':'등록된 노선을 다시 확인해 주세요.', 'route-invalid':'노선의 장소 정보가 올바르지 않습니다.', 'resource-exhausted':'무료 사용량 한도 오류입니다. GPS 전송을 멈췄습니다.', 'permission-denied':'이 기기에는 운행 제어 권한이 없거나 승인이 만료되었습니다.', 'unavailable':'서버 연결을 확인할 수 없습니다.', 'already-exists':'다른 운행이 진행 중입니다.', 'aborted':'동시 요청이 있어 저장되지 않았습니다. 다시 확인해 주세요.', 'failed-precondition':'현재 운행 상태를 다시 확인해 주세요.', 'deadline-exceeded':'서버 저장 확인이 늦어지고 있습니다.', 'grant-expired':'제어 승인이 만료되어 GPS 수집을 멈췄습니다.' }[e?.code]||(/network|fetch|load failed/i.test(e?.message||'')?'네트워크 연결이 끊겼습니다. 연결 확인을 눌러 주세요.':e?.message)||'요청에 실패했습니다.');
async function api(path,body){
  if(!virtual){let timer;try{return await Promise.race([adapter.request(path,body),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error('서버 저장을 확인하지 못했습니다.'),{code:'deadline-exceeded'})),6000);})]);}finally{clearTimeout(timer);}}
  const r=await fetch('/api/'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(connection?{'X-Local-Connection':connection.key}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(5000)});
  const value=await r.json();if(!r.ok)throw Object.assign(Error(value.error),{code:value.error});return value;
}
const action=(name,p={})=>api('action',{action:name,sessionId:state.sessionId,...p,...(failure()?{fault:failure()}:{})});
function stopCapture(){
  collecting=false;clearInterval(sampleTimer);clearInterval(renewTimer);sampleTimer=null;renewTimer=null;
  adapter.source?.stop();
}
function halt(){stopCapture();controller?.dispose();controller=null;}
function visibleGps(){return state.status==='paused'?'paused':state.owner&&state.status==='active'&&(localError||uncertain||!collecting)?'disconnected':state.gps;}
function publish(){window.dispatchEvent(new CustomEvent('local-trip-state',{detail:{...state,gps:visibleGps()}}));}
function render(){
  const running=['active','paused'].includes(state.status),owned=state.owner&&running;
  first.disabled=busy||(state.loaded&&running&&!owned);
  end.disabled=busy||!running||!(state.canEnd??state.owner)||!state.loaded;
  first.textContent='위치 공유';first.setAttribute('aria-pressed',String(collecting));first.title=collecting?'위치 공유를 일시정지합니다':'노선 선택 또는 위치 공유 재연결';
  info.textContent=running?`${state.driverLabel} · ${state.ownerLabel} · ${state.routeName}\n시작 ${new Date(state.startedAt).toLocaleString('ko-KR')}`:'현재 운행하지 않습니다.';
  info.style.whiteSpace='pre-line';
  const gps=visibleGps();
  status.textContent=(busy&&uncertain?'GPS 수집 중단 · 서버 저장 확인 중':labels[gps]||labels.loading)+(localError?' · '+localError:'')+(uncertain&&!busy?' · '+(uncertain==='ended'?'종료':'일시정지')+' 저장 미확정':'')+(running&&!owned?(state.canEnd?' · 다른 기기의 운행 · 이 계정에서 종료 가능':' · 다른 기기의 운행(조회 전용)'):'');
  status.style.color=localError||gps==='disconnected'?'#c34c4c':'#158461';
  const favorite=readPreference();const selected=favorite.routeId&&favorite.routeId!==state.routeId;
  sidebar.textContent=selected?'선택한 노선은 현재 운행하지 않습니다.':`${state.routeName||'셔틀버스'}\n${labels[gps]||labels.loading}${state.lastGpsAt&&gps!=='ended'?'\n마지막 수신 '+new Date(state.lastGpsAt).toLocaleTimeString('ko-KR'):''}`;
  const map=document.getElementById('kakao-map');let note=$('local-trip-position');
  if(!note){note=document.createElement('div');note.id='local-trip-position';note.style.cssText='position:absolute;left:14px;right:70px;top:14px;pointer-events:none;background:#fff;padding:12px;border-radius:10px;font-size:12px;color:#192a43';map.parentElement.append(note);}
  note.textContent=selected?'선택한 노선의 운행 위치를 기다립니다.':gps==='sharing'?`${virtual?'가상 버스':'버스'} 위치 · ${new Date(state.lastGpsAt).toLocaleTimeString('ko-KR')} 수신`:(labels[gps]||labels.loading)+(state.lastPosition?' · 마지막 위치(실시간 아님): '+new Date(state.lastPosition.at).toLocaleTimeString('ko-KR'):'');
  publish();
}
function accept(next){
  if(!next.loaded&&next.gps==='loading'&&state.sessionId)return;
  if(next.sessionId===state.sessionId&&next.generation<state.generation)return;
  if(next.sessionId===state.sessionId&&next.generation===state.generation&&next.sequence<state.sequence)return;
  if(next.startedAt&&state.startedAt&&next.sessionId!==state.sessionId&&next.startedAt<state.startedAt)return;
  state=next;
  if(collecting&&(!state.loaded||!state.owner||state.status!=='active'))halt();
  if(uncertain==='ended'&&state.status==='ended'){uncertain='';localError='';endModal.hidden=true;}
  if(uncertain==='paused'&&state.status==='paused'){uncertain='';localError='';}
  render();
}
async function refresh(){accept(await api('state'));}
async function stream(){
  clearTimeout(retryTimer);streamAbort?.abort();const abort=new AbortController();streamAbort=abort;
  if(!virtual){adapter.stopUiSubscription?.();adapter.stopUiSubscription=adapter.subscribe(accept);return;}
  try{
    const response=await fetch('/api/events',{headers:{'X-Local-Connection':connection.key},signal:abort.signal});
    if(!response.ok)throw Error('운행 상태 연결에 실패했습니다.');
    const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
    for(;;){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let i;
      while((i=buffer.indexOf('\n\n'))>=0){const event=buffer.slice(0,i);buffer=buffer.slice(i+2);if(event.startsWith('data: ')){if(transportError){transportError=false;localError='';}accept(JSON.parse(event.slice(6)));}}
    }
    if(!abort.signal.aborted)throw Error('실시간 상태 연결이 끊겼습니다. 새로고침해 주세요.');
  }catch(e){if(abort.signal.aborted||leaving)return;abort.abort();halt();transportError=true;localError=message(e);state.loaded=false;state.gps='disconnected';render();if(streamRetries<2){streamRetries++;retryTimer=setTimeout(()=>stream(),1000*streamRetries);}}
}
function createController(expiresAt){
  controller?.dispose();
  controller=new TripController({stopGps:()=>{stopCapture();queueMicrotask(()=>{if(controller?.error){localError=message({code:controller.error});render();}});},
    send:async point=>{if(mode()==='network-error')throw Object.assign(Error('네트워크 연결 끊김 시험'),{code:'unavailable'});
      const result=await action('gps',{generation:state.generation,sequence:state.sequence+1,lat:point.lat,lng:point.lng,capturedAt:point.capturedAt});
      if(!result.stored)throw Error('위치 저장 미확인');await refresh();},
    renew:async()=>{const r=await action('renew');return r.expiresAt;},
    transition:async target=>{await action(target==='paused'?'pause':'end');await refresh();}
  },{timeoutMs:6500,minimumIntervalMs:30000});
  controller.installGrant(expiresAt);
  controller.lastSent=state.lastGpsAt||null;
}
function beginCapture(expiresAt){
  if(!virtual&&!adapter.canCapture())return;
  createController(expiresAt);
  if(mode()==='gps-denied'){controller.halt();localError='GPS 권한이 거부되었습니다. 운행은 유지되며 위치를 수집하지 않습니다.';render();return;}
  collecting=true;localError='';
  if(!virtualGps){
    const source=new GpsSource();adapter.source?.stop();adapter.source=source;
    source.start(async point=>{if(!collecting||!controller)return;const current=controller;const sent=await current.send(point);if(sent){localError='';render();}if(current.error){localError=message({code:current.error});render();}},e=>{localError=e.message;if(!e.recoverable){halt();action('signal').catch(()=>{});}render();}).catch(e=>{halt();localError=e.message;render();});
  }
  const emit=async()=>{
    if(!collecting||!controller)return;
    const points=state.stopOrder||[];if(!points.length)return;
    const p=points[Math.floor(step++/30)%points.length];const current=controller;
    await current.send({lat:Number(p.lat),lng:Number(p.lng)});
    if(current.error){localError=message({code:current.error});render();}
  };
  if(virtualGps){emit();sampleTimer=setInterval(emit,1000);}
  renewTimer=setInterval(async()=>{const current=controller;if(!current||!collecting)return;await current.renew();if(current.error){localError=message({code:current.error});render();}},5000);
  render();
}
async function change(target){
  halt();busy=true;uncertain=target;render();
  try{
    await action(target==='paused'?'pause':'end');await refresh();uncertain='';localError='';
    if(target==='ended')endModal.hidden=true;
    return true;
  }catch(e){localError=message(e);if(target==='ended')$('trip-end-error').textContent=localError+' 종료가 확정되지 않았습니다.';return false;}
  finally{busy=false;render();}
}
first.onclick=async()=>{
  if(busy)return;
  if(!state.loaded){busy=true;render();try{if(!virtual)connection=await api('connect');await refresh();localError='';streamRetries=0;stream();}catch(e){localError=message(e);}finally{busy=false;render();}return;}
  if(!['active','paused'].includes(state.status)){startModal.hidden=false;return;}
  if(!state.owner)return;
  if(collecting||uncertain==='paused'){await change('paused');return;}
  busy=true;render();
  try{const result=await action(state.status==='paused'?'resume':'renew');await refresh();beginCapture(result.expiresAt);}
  catch(e){halt();localError=message(e);}
  finally{busy=false;render();}
};
$('trip-start-confirm').onclick=async()=>{
  if(busy)return;const routeId=$('trip-route-select').value;const route=routePlans[routeId];
  if(!route){$('trip-route-select').focus();return;}
  busy=true;localError='';render();
  try{const result=await action('start',{routeId,routeName:route.name,stopOrder:route.stops});await refresh();startModal.hidden=true;beginCapture(result.expiresAt);}
  catch(e){localError=message(e);startModal.hidden=true;await refresh().catch(()=>{});}
  finally{busy=false;render();}
};
end.onclick=()=>{if(!(state.canEnd??state.owner)||!['active','paused'].includes(state.status)||!state.loaded||busy)return;$('trip-end-error').textContent='';endModal.hidden=false;};
const close=()=>{if(!busy)endModal.hidden=true;};
$('trip-end-close').onclick=close;$('trip-end-cancel').onclick=close;endModal.onclick=e=>{if(e.target===endModal)close();};
$('trip-end-confirm').onclick=async()=>{
  if(busy)return;for(const id of ['trip-end-confirm','trip-end-cancel','trip-end-close'])$(id).disabled=true;
  try{await change('ended');}finally{for(const id of ['trip-end-confirm','trip-end-cancel','trip-end-close'])$(id).disabled=false;}
};
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'&&collecting){halt();localError='화면이 숨겨져 GPS 수집을 중단했습니다. 돌아오면 직접 다시 연결해 주세요.';if(!virtual)action('signal').catch(()=>{});render();}});
window.addEventListener('offline',()=>{if(collecting)halt();localError='인터넷 연결이 끊겨 GPS 수집을 중단했습니다. 연결 후 직접 재개해 주세요.';render();});
window.addEventListener('beforeunload',()=>{leaving=true;clearTimeout(retryTimer);halt();streamAbort?.abort();});
window.addEventListener('storage',e=>{if(e.key==='bus-user-preference')render();});
$('preference-modal').addEventListener('click',()=>render());
async function connectUi(){try{
  let key;try{key=sessionStorage.getItem('virtual-trip-connection');}catch{}
  connection=await api('connect',{...(virtual&&key?{key}: {})});localError='';
  if(virtual){sessionStorage.setItem('virtual-trip-connection',connection.key);$('preview-device').textContent=connection.label+' · 가상 공용 이메일';}
  await refresh();stream();
}catch(e){localError=message(e);render();}}
window.addEventListener('bus-auth-changed',()=>{halt();connection=null;state={loaded:false,status:'idle',gps:'loading'};connectUi();});
window.addEventListener('bus-logout',()=>{halt();connection=null;state={loaded:false,status:'idle',gps:'loading'};render();});
await connectUi();
