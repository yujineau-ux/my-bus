// Official browser geolocation only. No background service, automatic restart or location history.
export class GpsSource {
  constructor({geo=globalThis.navigator?.geolocation,locks=globalThis.navigator?.locks,now=Date.now,maxAgeMs=20000,maxAccuracy=200}={}){Object.assign(this,{geo,locks,now,maxAgeMs,maxAccuracy});this.watch=null;this.epoch=0;this.release=null;}
  async start(point,error){
    this.stop();const epoch=this.epoch;
    if(!this.geo)throw Object.assign(Error('위치 기능을 지원하지 않습니다.'),{code:'gps-unavailable'});
    if(!this.locks)throw Object.assign(Error('이 브라우저는 중복 GPS 실행 방지를 지원하지 않습니다. 최신 Safari/Chrome을 이용해 주세요.'),{code:'gps-lock-unavailable'});
    await new Promise((ok,fail)=>{this.locks.request('school-bus-gps',{ifAvailable:true},lock=>{
      if(!lock||epoch!==this.epoch){fail(Object.assign(Error('다른 탭에서 GPS를 사용 중입니다.'),{code:'gps-busy'}));return;}
      return new Promise(release=>{this.release=release;ok();});
    }).catch(fail);});
    if(epoch!==this.epoch)return;
    try{this.watch=this.geo.watchPosition(p=>{
      if(epoch!==this.epoch)return;
      const {latitude:lat,longitude:lng,accuracy}=p.coords||{};
      if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180||!Number.isFinite(p.timestamp)||Math.abs(this.now()-p.timestamp)>this.maxAgeMs||!Number.isFinite(accuracy)||accuracy>this.maxAccuracy){error({code:'gps-inaccurate',message:'정확한 현재 위치를 기다립니다. 위치 서비스를 확인해 주세요.'});return;}
      point({lat,lng,capturedAt:p.timestamp});
    },e=>{if(epoch!==this.epoch)return;this.stop();error({code:e.code===1?'gps-denied':'gps-unavailable',message:e.code===1?'위치 권한이 거부되었습니다. 사이트 설정에서 허용한 뒤 직접 재연결해 주세요.':'위치를 확인할 수 없습니다. 직접 다시 연결해 주세요.'});},{enableHighAccuracy:true,maximumAge:0,timeout:20000});}catch(e){this.stop();throw e;}
  }
  stop(){this.epoch++;if(this.watch!==null)this.geo?.clearWatch(this.watch);this.watch=null;this.release?.();this.release=null;}
}
