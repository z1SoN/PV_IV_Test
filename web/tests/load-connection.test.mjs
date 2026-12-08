import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {LoadConnection} from '../dist/load-connection.js';

// Simulated HID replies only: exercises the real transport and command parser.
class Device extends EventTarget {
  constructor(){super();this.opened=true;this.enabled=false;this.code=0;this.reason=0;this.known=true;this.commands=[];this.holdPing=false;}
  emit(bytes){const event=new Event('inputreport');Object.assign(event,{device:this,reportId:0,data:new DataView(bytes.buffer)});this.dispatchEvent(event);}
  reply(text){
    const bytes=new Uint8Array(64),payload=new TextEncoder().encode(text);
    bytes[0]=2;bytes[1]=1;bytes[2]=payload.length;bytes.set(payload,3);
    new DataView(bytes.buffer).setUint32(60,this.token,true);this.emit(bytes);
  }
  sample(seq=1){
    const bytes=new Uint8Array(64),view=new DataView(bytes.buffer);
    bytes[0]=1;bytes[1]=1;bytes[3]=7;bytes.set([0,6,7,8],20);
    view.setUint32(4,seq,true);view.setUint32(8,seq*10,true);view.setInt32(36,500000,true);
    view.setUint32(60,this.token,true);this.emit(bytes);
  }
  async sendReport(id,bytes){
    assert.equal(id,0);this.token=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(60,true);
    if(bytes[0]!==3)return;
    const [command,requestId,value]=new TextDecoder().decode(bytes.slice(3,3+bytes[2])).trim().split(',');
    this.commands.push(command);
    if(command.startsWith('LIMIT')){this.reply(`LIMIT,${requestId},OK,120,250,2500\r\n`);return;}
    if(command==='LOADARM'){this.enabled=true;this.code=0;this.reason=0;}
    if(command==='LOADSET')this.code=Number(value);
    if(command==='LOADSTOP'){this.enabled=false;this.code=0;this.reason=5;}
    const status=command==='LOADPING'&&!this.enabled&&this.reason>=6?'ERR_PROTECT':'OK';
    const reply=`LOAD,${requestId},${status},${Number(this.enabled)},${this.code},100,${Number(this.known)},${this.reason}\r\n`;
    if(command==='LOADPING'&&this.holdPing){this.releasePing=()=>this.reply(reply);return;}
    this.reply(reply);
  }
  async close(){this.opened=false;}
}
async function connected(t){
  t.mock.timers.enable({apis:['setInterval']});
  const device=new Device(),hid=new EventTarget(),states=[];
  const link=new LoadConnection(device,hid,{onState:state=>states.push(state)});
  t.after(()=>link.close());await link.start();
  return{device,hid,link,states};
}
async function trip(t,device,link,reason){
  await link.arm();device.enabled=false;device.code=0;device.reason=reason;
  const failure=assert.rejects(link.nextSample(),/超过退出限值/);
  t.mock.timers.tick(500);await failure;
}

for(const [reason,name] of [[6,'current'],[7,'power'],[8,'voltage']]){
  test(`${name} protection permits fresh preflight samples and a new arm after a confirmed zero`,async t=>{
    const {device,link}=await connected(t);await trip(t,device,link,reason);
    const zero=await link.stop();assert.equal(zero.code,0);assert.equal(zero.enabled,false);
    device.sample();assert.equal((await link.nextSample()).uv[1],500000);
    await link.arm();assert.equal((await link.set(100)).code,100);
    await tripAgain();
    async function tripAgain(){
      device.enabled=false;device.code=0;device.reason=reason;
      const failure=assert.rejects(link.nextSample(),/超过退出限值/);
      t.mock.timers.tick(500);await failure;
    }
  });
}

test('an unconfirmed zero cannot clear the protection fault or permit rearming',async t=>{
  const {device,link}=await connected(t);await trip(t,device,link,7);
  device.known=false;await link.stop();
  await assert.rejects(link.nextSample(),/输入功率超过退出限值/);
  const arms=device.commands.filter(command=>command==='LOADARM').length;
  await assert.rejects(link.arm(),/输入功率超过退出限值/);
  assert.equal(device.commands.filter(command=>command==='LOADARM').length,arms);
  device.known=true;await link.stop();device.sample();await link.nextSample();
});

test('a device sequence reset still requires reconnecting after a confirmed zero',async t=>{
  const {device,link}=await connected(t);
  device.sample(100);await link.nextSample();device.sample(1);await link.stop();
  await assert.rejects(link.nextSample(),/设备序号重置/);
  await assert.rejects(link.arm(),/设备序号重置/);
});

test('a delayed heartbeat failure from the stopped scan cannot poison the next scan',async t=>{
  const {device,link,states}=await connected(t);await link.arm();
  device.enabled=false;device.reason=7;device.holdPing=true;
  t.mock.timers.tick(500);await setImmediate();assert.ok(device.releasePing);
  await link.stop();await link.arm();const lastState=states.at(-1);
  device.releasePing();await setImmediate();
  assert.equal(states.at(-1),lastState);assert.equal(link.fault,null);
  device.sample();await link.nextSample();assert.equal((await link.set(100)).enabled,true);
});
