import {HidConnection} from './hid-transport.js';
import {LOAD_ERRORS,LOAD_REASONS} from './load-protocol.js';
const aborted=()=>new DOMException('扫描已停止','AbortError');

// Scan commands and a transient queue of samples for the active scan page.
export class LoadConnection {
  constructor(device,hid,{onSample=()=>{},onState=()=>{},onDisconnect=()=>{},onInvalid=()=>{}}={},session=null) {
    this.pending=new Map();this.id=0;this.frames=[];this.waiter=null;this.fault=null;
    this.ping=null;this.pinging=false;this.pingGeneration=0;this.requiresReconnect=false;
    this.stopping=null;this.lastSeq=null;
    this.onState=onState;
    const listeners={
      onSample:frame=>{
        if(this.lastSeq!==null&&((frame.seq-this.lastSeq)>>>0)>0x7fffffff) this.fail(new Error('设备序号重置，请重新连接后扫描'),true);
        this.lastSeq=frame.seq;
        onSample(frame);
        if(this.waiter) {const waiter=this.waiter;this.waiter=null;waiter.resolve(frame);}
        else {this.frames.push(frame);if(this.frames.length>2048)this.frames.shift();}
      },
      onAck:ack=>{
        const p=this.pending.get(ack.id);if(!p||ack.kind!==p.kind)return;
        this.pending.delete(ack.id);p.cleanup();
        if(ack.kind==='load'&&(p.pingGeneration===null||p.pingGeneration===this.pingGeneration))this.onState(ack);
        if(ack.status==='OK')p.resolve(ack);else p.reject(new Error(LOAD_REASONS[ack.reason]||LOAD_ERRORS[ack.status]||ack.status));
      },onInvalid,
      onDisconnect:error=>{this.fail(error,true);onDisconnect(error);}
    };
    this.link=session?session.attach(listeners):new HidConnection(device,hid,listeners);
  }
  async start() {
    await this.link.start();
    const state=await this.query();
    try{await this.request('LIMITGET');}
    catch{throw new Error('设备未确认扫描保护功能，请检查新版固件与 USB 连接');}
    return state;
  }
  request(command,code,signal) {
    if(signal?.aborted)return Promise.reject(aborted());
    const id=this.id=this.id%0xffffffff+1;
    return new Promise((resolve,reject)=>{
      const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);};
      const cancel=()=>{this.pending.delete(id);cleanup();reject(aborted());};
      const timer=setTimeout(()=>{this.pending.delete(id);cleanup();reject(new Error('负载命令超时，无法确认输出状态'));},1800);
      this.pending.set(id,{resolve,reject,cleanup,kind:command.startsWith('LIMIT')?'limit':'load',
        pingGeneration:command==='LOADPING'?this.pingGeneration:null});signal?.addEventListener('abort',cancel,{once:true});
      this.link.sendCommand(`${command},${id}${code===undefined?'':','+code}\n`).catch(error=>{
        const p=this.pending.get(id);if(p){this.pending.delete(id);cleanup();reject(error);}
      });
    });
  }
  query(signal) {return this.request('LOADGET',undefined,signal);}
  async configureLimits(profile,signal) {
    const ack=await this.request('LIMITSET',[profile.maxCurrentMa,profile.maxPowerMw,profile.maxVoltageMv],signal);
    if(ack.maxCurrentMa!==profile.maxCurrentMa||ack.maxPowerMw!==profile.maxPowerMw||ack.maxVoltageMv!==profile.maxVoltageMv)throw new Error('设备保护限值与请求不一致');
    return ack;
  }
  async arm(signal) {
    if(this.fault)throw this.fault;
    this.frames=[];this.stopping=null;
    const ack=await this.request('LOADARM',undefined,signal);
    if(!ack.enabled||!ack.known)throw new Error('未确认 DAC 扫描会话');
    const generation=++this.pingGeneration;
    this.ping=setInterval(async()=>{
      if(this.pinging||generation!==this.pingGeneration)return;
      this.pinging=true;
      try {const state=await this.request('LOADPING');if(!state.enabled)throw new Error(LOAD_REASONS[state.reason]||'固件已结束 DAC 扫描会话');}
      catch(error){if(generation===this.pingGeneration)this.fail(error);}
      finally{if(generation===this.pingGeneration)this.pinging=false;}
    },500);
    return ack;
  }
  set(code,signal) {if(this.fault)return Promise.reject(this.fault);this.frames=[];return this.request('LOADSET',code,signal);}
  nextSample(signal) {
    if(signal?.aborted)return Promise.reject(aborted());
    if(this.fault)return Promise.reject(this.fault);
    if(this.frames.length)return Promise.resolve(this.frames.shift());
    return new Promise((resolve,reject)=>{
      const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);this.waiter=null;};
      const cancel=()=>{cleanup();reject(aborted());};
      const timer=setTimeout(()=>{cleanup();reject(new Error('等待新 ADC 样本超时'));},1800);
      this.waiter={resolve:frame=>{cleanup();resolve(frame);},reject:error=>{cleanup();reject(error);}};
      signal?.addEventListener('abort',cancel,{once:true});
    });
  }
  stopPinging() {
    clearInterval(this.ping);this.ping=null;this.pinging=false;this.pingGeneration++;
  }
  fail(error,requiresReconnect=false) {
    if(!this.requiresReconnect||requiresReconnect)this.fault=error;
    this.requiresReconnect ||= requiresReconnect;
    this.stopPinging();
    this.waiter?.reject(error);
    for(const p of this.pending.values()){p.cleanup();p.reject(error);}this.pending.clear();
  }
  async stop() {
    this.stopPinging();
    if(!this.stopping)this.stopping=this.request('LOADSTOP');
    const pending=this.stopping;
    try{
      const ack=await pending;
      // Preflight reads samples BEFORE arm(). Recover only after a confirmed
      // zero on this live connection; reset/disconnect faults require reconnecting.
      if(!ack.enabled&&ack.known&&ack.code===0&&this.link?.active&&!this.requiresReconnect){
        this.fault=null;this.frames=[];
      }
      return ack;
    }
    finally{if(this.stopping===pending)this.stopping=null;}
  }
  async close() {this.fail(new Error('扫描连接已关闭'),true);await this.link.close();}
}
