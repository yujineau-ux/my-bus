// Official browser geolocation only; never starts without a driver's explicit action.
export class GpsSource {
  constructor({geo=globalThis.navigator?.geolocation,locks=globalThis.navigator?.locks,now=Date.now,maxAgeMs=20000,maxAccuracy=200}={}){Object.assign(this,{geo,locks,now,maxAgeMs,maxAccuracy});this.watch=null;this.epoch=0;this.release=null;}
  async start(point,error){
    this.stop();const epoch=this.epoch;
    if(!this.geo)throw Object.assign(Error('위치 기능을 지원하지 않습니다. Safari 또는 Chrome에서 사이트를 열어 주세요.'),{code:'gps-unavailable'});
    // Web Locks is optional. Firestore still enforces driver, session and sequence authority.
    if(this.locks)await new Promise((ok,fail)=>{this.locks.request('school-bus-gps',{ifAvailable:true},lock=>{
      if(!lock||epoch!==this.epoch){fail(Object.assign(Error('다른 탭에서 GPS를 사용 중입니다. 그 탭의 위치 공유를 먼저 중단해 주세요.'),{code:'gps-busy'}));return;}
      return new Promise(release=>{this.release=release;ok();});
    }).catch(fail);});
    if(epoch!==this.epoch)return;
    try{this.watch=this.geo.watchPosition(p=>{
      if(epoch!==this.epoch)return;
      const {latitude:lat,longitude:lng,accuracy}=p.coords||{};
      if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180||!Number.isFinite(p.timestamp)||Math.abs(this.now()-p.timestamp)>this.maxAgeMs||!Number.isFinite(accuracy)||accuracy>this.maxAccuracy){error({code:'gps-inaccurate',recoverable:true,message:'GPS 연결 중 · 더 정확한 위치를 기다리고 있습니다. 휴대폰의 정확한 위치 설정을 확인해 주세요.'});return;}
      point({lat,lng,capturedAt:p.timestamp});
    },e=>{
      if(epoch!==this.epoch)return;
      const denied=e.code===1;if(denied)this.stop();
      error({code:denied?'gps-denied':e.code===3?'gps-timeout':'gps-unavailable',recoverable:!denied,message:denied?'위치 권한이 거부되었습니다. 사이트 설정에서 허용한 뒤 위치 공유를 눌러 주세요.':'위치 신호를 기다리고 있습니다. 위치 서비스를 켜고 창가 또는 실외에서 확인해 주세요.'});
    },{enableHighAccuracy:true,maximumAge:0,timeout:30000});}catch(e){this.stop();throw e;}
  }
  stop(){this.epoch++;if(this.watch!==null)this.geo?.clearWatch(this.watch);this.watch=null;this.release?.();this.release=null;}
}
