import test from 'node:test';
import assert from 'node:assert/strict';
import {waveProfile,waveCodeAt,waveArgs,parseWaveAck,waveOptions} from '../dist/waveform.js';
import {commandReport,HID,parseHidReport} from '../dist/hid-protocol.js';
const input={shape:0,low:'0',high:'0.05',frequency:'1',duty:'50',cycles:'0',edge:'10',delay:'900',width:'100',duration:'1000'};
test('wave profiles, modes, quantized period, and transport boundaries',()=>{
  for(let shape=0;shape<7;shape++){
    const c=waveProfile({...input,shape});
    for(let t=0;t<c.period*2;t++)assert.ok(waveCodeAt(c,t)>=c.low&&waveCodeAt(c,t)<=c.high);
    const command=`WAVESTART,4294967295,${waveArgs(c).join(',')}\n`;
    assert.equal(commandReport(command,1).length,HID.size);
  }
  const c=waveProfile({...input,frequency:3});assert.equal(c.period,333);assert.equal(c.frequency,1000/333);
  assert.equal(waveCodeAt(c,0),c.low);assert.equal(waveCodeAt(c,332),c.high);
  for(const overrides of [{low:''},{low:.05},{high:1.6},{frequency:0},{frequency:NaN},{shape:7},{duty:0},{cycles:-1},{cycles:1.5},{shape:5,frequency:11},{shape:0,frequency:100,duty:1},{shape:6,edge:0},{shape:6,edge:251}])
    assert.throws(()=>waveProfile({...input,...overrides}));
});
test('WAVE replies have separate correlation and propagate running, protection and completion',()=>{
  const text='WAVE,42,ERR_PROTECT,0,0,1,7,4\r\n',b=new Uint8Array(64),payload=new TextEncoder().encode(text);
  b[0]=2;b[1]=1;b[2]=payload.length;b.set(payload,3);
  assert.deepEqual(parseHidReport(b).ack,{kind:'wave',id:42,status:'ERR_PROTECT',running:false,code:0,known:true,reason:7,completed:4,version:1});
  assert.equal(parseWaveAck('WAVE,1,OK,0,0,1,10,1').reason,10);
  for(const bad of ['WAVE,1,OK,2,0,1,0,0','WAVE,1,OK,0,65536,1,0,0','WAVE,1,OK,0,0,1,11,0','WAVE,1,OK,0,0,1,0,4294967296'])assert.throws(()=>parseWaveAck(bad));
});
test('each waveform accepts only its meaningful options; hidden stale inputs cannot alter it',()=>{
  assert.deepEqual(Object.entries(waveOptions(5)).filter(([,v])=>v).map(([k])=>k),['frequency','cycles']);
  for(const shape of [2,3,4,5]){
    const valid=waveProfile({...input,shape});
    const stale=waveProfile({...input,shape,duty:'',edge:'invalid'});
    assert.deepEqual(stale,valid);assert.equal(valid.duty,0);assert.equal(valid.edge,0);
  }
  const pulse=waveProfile({...input,shape:1,frequency:'',duty:'',cycles:'',edge:'',delay:100,width:37});
  assert.equal(pulse.period,137);assert.equal(pulse.edge,37);assert.equal(pulse.cycles,1);
  assert.equal(waveCodeAt(pulse,99),pulse.low);assert.equal(waveCodeAt(pulse,100),pulse.high);assert.equal(waveCodeAt(pulse,136),pulse.high);
  assert.equal(waveArgs(pulse)[4],0);
  assert.equal(waveProfile({...input,shape:3,frequency:'',duration:1234}).period,1234);
  for(const overrides of [{delay:1,width:100},{delay:100,width:1},{delay:1.1,width:100},{delay:30000,width:30001}])assert.throws(()=>waveProfile({...input,shape:1,...overrides}));
  assert.equal(parseWaveAck('WAVE,1,OK,0,0,1,10,1,2').version,2);
  assert.equal(parseWaveAck('WAVE,1,OK,1,1311,1,0,100,3').version,3);
});
