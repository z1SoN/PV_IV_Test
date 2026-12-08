import test from 'node:test';
import assert from 'node:assert/strict';
import {scanProfile,physicalReading,collectFreshSamples,runHardwareScan,hardwareCsv,limitReason} from '../dist/hardware-scan.js';
import {parseLoadAck,parseLimitAck} from '../dist/load-protocol.js';
import {LoadConnection} from '../dist/load-connection.js';
const frame=(deviceMs,seq,diff=10000,v=500000)=>({deviceMs,seq,status:0,mask:3,mux:[0,6,7,8],uv:[diff,v,999999999,0]});
test('board mapping ignores NTC, preserves signed readings and validates input',()=>{
  const s=physicalReading(frame(1,1,-125,1000000));assert.equal(s.voltage,4);assert.equal(s.current,-0.00125);
  assert.throws(()=>physicalReading({...frame(1,1),mask:1}));
  for(const p of [{pointCount:1},{sampleCount:0},{maxDacVolts:2.6},{settleMs:0}])assert.throws(()=>scanProfile(p));
  assert.equal(parseLoadAck('LOAD,2,OK,1,123,4294967295,1,0\r\n').enabled,true);
  for(const text of ['LOAD,1,OK,2,1,1,1,0','LOAD,1,OK,1,65536,1,1,0','LOAD,1,OK,1,1,1,1,9'])assert.throws(()=>parseLoadAck(text));
});
test('discard pre-set queue, settle frames and barrier; average only fresh separated unique samples',async()=>{
  const p=scanProfile({settleMs:10,sampleCount:2,sampleIntervalMs:5,maxCurrentMa:1000,maxPowerMw:5000,maxVoltageMv:5000});
  const queue=[frame(99,1),frame(105,2),frame(110,3),frame(111,4),frame(111,4),frame(112,5),frame(116,6,30000,1000000)];
  const readings=await collectFreshSamples({next:async()=>queue.shift(),deviceMs:100,profile:p});
  assert.deepEqual(readings.map(s=>s.seq),[4,6]);
  const wrapped=[frame(0xfffffff5,1),frame(0xfffffff6,2),frame(1,3)];
  const r=await collectFreshSamples({next:async()=>wrapped.shift(),deviceMs:0xffffffeb,profile:p});
  assert.deepEqual(r.map(s=>s.seq),[2,3]);
});
function control(p,{zeroSecond=false,failSet=false,failStop=false,readAt}={}){
  const trace=[],c={queue:Array.from({length:5},(_,i)=>frame(20+i*10,i,0,500000)),n:0,enabled:false,code:0,
    async query(){return{enabled:this.enabled,code:this.code,known:true,deviceMs:0};},
    async configureLimits(){trace.push('limits');},
    async arm(){trace.push('arm');this.enabled=true;return{enabled:true,known:true};},
    async set(code){trace.push(['set',code]);if(failSet)throw new Error('SPI failed');this.code=code;const base=this.n++*1000;
      this.queue=Array.from({length:p.sampleCount+1},(_,i)=>frame(base+p.settleMs+i*p.sampleIntervalMs,i+base,
        ...(readAt?readAt(code,this.n):[i===2?30000:10000,zeroSecond&&this.n>1?1000:i===2?1000000:500000])));
      return{deviceMs:base,enabled:true,known:true,code};},
    async nextSample(){return this.queue.shift();},
    async stop(){trace.push('stop');this.enabled=false;this.code=0;if(failStop)throw new Error('stop unconfirmed');return{enabled:false,known:true,code:0,deviceMs:0};}};
  return{c,trace};
}
test('DAC scan sequences to limit, averages paired power, exports raw evidence and ends its session at zero',async()=>{
  const p=scanProfile({pointCount:3,maxDacVolts:0.5,settleMs:10,sampleCount:2,sampleIntervalMs:5,maxCurrentMa:1000,maxPowerMw:5000,maxVoltageMv:5000}),{c,trace}=control(p);
  const r=await runHardwareScan({control:c,profile:p});
  assert.equal(r.points.length,3);assert.deepEqual(trace,['stop','limits','arm',['set',0],['set',6554],['set',13107],'stop']);
  assert.ok(Math.abs(r.points[0].power-0.7)<1e-12);assert.notEqual(r.points[0].power,r.points[0].voltage*r.points[0].current);
  const csv=hardwareCsv(r.points,p,true,r.reason);assert.ok(csv.includes('HARDWARE_IV,true'));
  assert.equal(csv.trim().split('\r\n')[0].split(',').length,csv.trim().split('\r\n')[1].split(',').length);
});
test('DAC bounds reject non-finite, reversed, out-of-range and indistinguishable endpoints before any commands',async()=>{
  assert.equal(scanProfile().minDacVolts,0);
  assert.equal(scanProfile({minDacVolts:1,maxDacVolts:1.5}).maxDacVolts,1.5);
  for(const bounds of [
    {minDacVolts:NaN},{minDacVolts:Infinity},{minDacVolts:-0.01},
    {minDacVolts:0.05,maxDacVolts:0.05},{minDacVolts:0.06,maxDacVolts:0.05},
    {maxDacVolts:NaN},{maxDacVolts:1.50001},{minDacVolts:0.01,maxDacVolts:0.010001}
  ]){
    const {c,trace}=control(scanProfile());
    await assert.rejects(runHardwareScan({control:c,profile:bounds}),/DAC 扫描/);
    assert.deepEqual(trace,[]);
  }
});

test('scan includes a nonzero lower bound and upper bound, exports the range and still finishes at zero',async()=>{
  const p=scanProfile({minDacVolts:0.2,maxDacVolts:0.5,pointCount:3,settleMs:10,sampleCount:2,sampleIntervalMs:5,
    maxCurrentMa:1000,maxPowerMw:5000,maxVoltageMv:5000}),{c,trace}=control(p);
  const r=await runHardwareScan({control:c,profile:p});
  assert.deepEqual(trace,['stop','limits','arm',['set',5243],['set',9175],['set',13107],'stop']);
  assert.equal(r.points.length,3);assert.equal(c.code,0);assert.equal(c.enabled,false);
  const [header,...rows]=hardwareCsv(r.points,p,true,r.reason).trim().split('\r\n').map(row=>row.split(','));
  for(const row of rows){
    assert.equal(row.length,header.length);
    assert.equal(row[header.indexOf('min_dac_v')],'0.2');
    assert.equal(row[header.indexOf('max_dac_v')],'0.5');
  }
});

test('user endpoint controls the scan; low voltage never silently ends scanning',async()=>{
  const p=scanProfile({pointCount:4,settleMs:10,sampleCount:1,sampleIntervalMs:5}),{c}=control(p,{zeroSecond:true});
  const r=await runHardwareScan({control:c,profile:p});assert.equal(r.points.length,4);assert.equal(r.reason,'endpoint');
});
test('automatic PV scan brackets the short endpoint and refines and verifies the power peak',async()=>{
  const p=scanProfile({autoRange:true,pointCount:7,maxDacVolts:0.05,settleMs:10,sampleCount:2,sampleIntervalMs:5});
  const {c,trace}=control(p,{readAt:code=>[code*12,Math.max(0,500000-625*code)]});
  const r=await runHardwareScan({control:c,profile:p});
  assert.equal(r.reason,'near_short');
  assert.equal(r.bounds.open.dacCode,0);
  assert.equal(r.bounds.short.dacCode,760);
  assert.equal(r.bounds.upper,760);
  assert.equal(r.points.filter(point=>point.dacCode===760&&point.scanStage==='search').length,2);
  assert.ok(r.points.filter(point=>point.scanStage!=='search').every(point=>point.dacCode<=760));
  assert.deepEqual([...new Set(r.points.filter(point=>point.scanStage==='refine').map(point=>point.scanRound))],[1,2,3]);
  assert.ok(Math.abs(r.mpp.dacCode-400)<=1);
  assert.ok(Math.abs(r.mpp.power-0.048)<0.00001);
  assert.equal(r.mpp.sampleCount,4);
  assert.equal(trace.at(-1),'stop');
  const [header,...rows]=hardwareCsv(r.points,p,true,r.reason,r.bounds,r.mpp).trim().split('\r\n').map(row=>row.split(','));
  assert.ok(rows.every(row=>row.length===header.length&&row[header.indexOf('near_short_dac_code')]==='760'));
  assert.equal(rows.filter(row=>row[header.indexOf('scan_stage')]==='verify'&&Number(row[header.indexOf('dac_code')])===r.mpp.dacCode).length,2);
});

test('automatic PV scan reports an unconfirmed endpoint at the DAC ceiling and never raises protection',async()=>{
  const p=scanProfile({autoRange:true,maxDacVolts:0.02,pointCount:3,settleMs:10,sampleCount:1,sampleIntervalMs:5});
  const reached=control(p,{readAt:code=>[code*10,500000]});
  const r=await runHardwareScan({control:reached.c,profile:p});
  assert.equal(r.reason,'search_ceiling');
  assert.equal(r.bounds.short,null);
  assert.equal(r.bounds.upper,524);
  assert.ok(r.points.every(point=>point.dacVolts<=p.maxDacVolts));
  assert.equal(r.mpp.dacCode,524);
  const trip=control(p,{readAt:code=>[code?13000:0,500000]});
  let configured;
  trip.c.configureLimits=async profile=>{configured=profile;};
  await assert.rejects(runHardwareScan({control:trip.c,profile:p}),/电流超过退出限值/);
  assert.equal(configured.maxCurrentMa,120);
  assert.equal(trip.trace.at(-1),'stop');
  assert.equal(trip.trace.filter(item=>item[0]==='set').length,2);
});
test('abort/error drops incomplete point and always requests shutdown; stop failure never says complete',async()=>{
  const p=scanProfile({pointCount:3,settleMs:10,sampleCount:2,sampleIntervalMs:5,maxCurrentMa:1000,maxPowerMw:5000,maxVoltageMv:5000}),abort=new AbortController(),{c,trace}=control(p);
  const events=[];
  await assert.rejects(runHardwareScan({control:c,signal:abort.signal,profile:p,onUpdate:e=>{events.push(e);if(e.phase==='averaging'&&e.collected===1)abort.abort();}}),{name:'AbortError'});
  assert.equal(trace.at(-1),'stop');assert.ok(events.every(e=>e.points.length===0));
  const error=control(p,{failSet:true});await assert.rejects(runHardwareScan({control:error.c,profile:p}),/SPI failed/);assert.equal(error.trace.at(-1),'stop');
  const stop=control(p,{failStop:true});await assert.rejects(runHardwareScan({control:stop.c,profile:p}),/stop unconfirmed/);
});
test('preflight rejects missing source before ARM; guards identify I, V and P limits',async()=>{
  const p=scanProfile(),{c,trace}=control(p);c.queue=Array.from({length:5},(_,i)=>frame(20+i*10,i,0,0));
  await assert.rejects(runHardwareScan({control:c,profile:p}),/未检测到被测电源/);
  assert.ok(!trace.includes('arm'));assert.equal(trace.at(-1),'stop');
  assert.equal(limitReason({voltage:2,current:0.13},p),'电流超过退出限值');
  assert.equal(limitReason({voltage:2.6,current:0.01},p),'输入电压超过退出限值');
  assert.equal(p.maxPowerMw,300);
  assert.equal(limitReason({voltage:2.4,current:0.11},p),'');
  assert.equal(scanProfile({maxCurrentMa:1,maxVoltageMv:100}).maxPowerMw,1);
  const capped=scanProfile({maxCurrentMa:1000,maxVoltageMv:7000});
  assert.equal(capped.maxPowerMw,5000);
  assert.equal(limitReason({voltage:6,current:0.9},capped),'输入功率超过退出限值');
  assert.equal(parseLimitAck('LIMIT,1,OK,120,250,2500').maxCurrentMa,120);
});
test('a protection shutdown during averaging cannot commit a mixed on/off point',async()=>{
  const p=scanProfile({pointCount:2,settleMs:10,sampleCount:1,sampleIntervalMs:5}),{c}=control(p);
  const query=c.query.bind(c);let calls=0;const events=[];
  c.query=async()=>{calls++;return calls===1?query():{enabled:false,known:true,reason:6};};
  await assert.rejects(runHardwareScan({control:c,profile:p,onUpdate:e=>events.push(e)}),/电流超过退出限值/);
  assert.ok(events.every(e=>e.points.length===0));
});

test('concurrent stop shares one request, but subsequent scans require a new zero ACK',async()=>{
  const link=Object.create(LoadConnection.prototype);let requests=0;
  link.stopping=null;
  link.request=async command=>{assert.equal(command,'LOADSTOP');return{id:++requests,code:0,known:true,enabled:false};};
  const [first,shared]=await Promise.all([link.stop(),link.stop()]);
  assert.equal(first.id,shared.id);assert.equal(requests,1);
  const next=await link.stop();assert.equal(next.id,2);
});
