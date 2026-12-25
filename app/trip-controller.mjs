// Local experiment: adapters must acknowledge server writes, not local cache writes.
// No production page imports this module. Never auto-retry failed authority operations.
export class TripController {
  constructor(io, {now=Date.now, timeoutMs=5000,minimumIntervalMs=null}={}) {
    this.io=io;this.now=now;this.timeoutMs=timeoutMs;
    this.state='active';this.error=null;this.pending=false;this.epoch=0;
    this.minimumIntervalMs=minimumIntervalMs;
    this.expiresAt=0;this.renewAt=0;this.timer=null;this.busy=false;this.closed=false;this.lastSent=null;
  }
  halt() {this.epoch++;this.io.stopGps();}
  async bounded(action) {
    let timer;
    try{return await Promise.race([Promise.resolve().then(action),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Object.assign(Error('Server acknowledgement unavailable'),{code:'deadline-exceeded'})),this.timeoutMs);
    })]);}finally{clearTimeout(timer);}
  }
  installGrant(expiresAt) {
    if(this.closed)return;
    if(!Number.isFinite(expiresAt)||expiresAt<=this.now()||expiresAt>this.now()+120000)throw Error('Invalid grant duration');
    this.expiresAt=expiresAt;this.renewAt=expiresAt-30000;
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>{this.halt();this.error='grant-expired';if(!this.pending)this.state='disconnected';},Math.max(0,expiresAt-this.now()));
  }
  async renew() {
    if(this.closed||this.pending||this.busy||this.state!=='active'||this.now()<this.renewAt)return false;
    this.busy=true;const epoch=this.epoch;
    try{const expires=await this.bounded(()=>this.io.renew());if(epoch!==this.epoch)return false;this.installGrant(expires);return true;}
    catch(e){this.halt();this.error=e.code||e.message;this.state='disconnected';return false;}
    finally{this.busy=false;}
  }
  async send(position) {
    if(this.closed||this.pending||this.busy||this.state!=='active')return false;
    if(this.now()>=this.expiresAt){this.halt();this.state='disconnected';return false;}
    if(this.lastSent!==null&&this.now()-this.lastSent<(this.minimumIntervalMs??intervalMs(position.moving!==false)))return false;
    this.busy=true;const epoch=this.epoch;
    try{await this.bounded(()=>this.io.send(position));if(epoch!==this.epoch)return false;this.lastSent=this.now();return true;}
    catch(e){if(epoch===this.epoch){this.halt();this.error=e.code||e.message;this.state='disconnected';}return false;}
    finally{this.busy=false;}
  }
  async change(status) {
    if(this.closed||this.pending)return false;
    if(!['paused','ended'].includes(status))throw Error('Only stop-producing transitions supported by this safety helper');
    this.pending=true;this.halt();clearTimeout(this.timer);this.state=`${status}-pending`;
    const epoch=this.epoch;
    try{await this.bounded(()=>this.io.transition(status));if(epoch!==this.epoch)return false;this.state=status;this.error=null;return true;}
    catch(e){if(epoch===this.epoch)this.error=e.code||e.message;return false;}
    finally{this.pending=false;}
  }
  async logout() {
    if(this.closed)return false;
    this.closed=true;this.pending=true;this.halt();clearTimeout(this.timer);this.state='logout-pending';
    try{await this.bounded(()=>this.io.revoke());this.error=null;}
    catch(e){this.error=e.code||e.message;}
    const result=await Promise.allSettled([this.bounded(()=>this.io.signOutEmail()),this.bounded(()=>this.io.signOutDevice())]);
    if(result.some(r=>r.status==='rejected'))this.error=this.error||'local-signout-failed';
    this.state=this.error?'signed-out-unconfirmed':'signed-out';this.pending=false;
    return !this.error;
  }
  // Call before any replacement-email login; do not continue when result is false.
  async changeAccount(login) {if(!await this.logout())return false;await login();return true;}
  dispose(){this.closed=true;this.halt();clearTimeout(this.timer);}
}

export function intervalMs(moving){return moving?20000:60000;}
export function gpsFresh(lastReceived,now){return now-lastReceived<=150000;}
