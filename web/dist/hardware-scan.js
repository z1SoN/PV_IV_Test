import {voltsToCode,codeToVolts} from './dac-protocol.js';
import {averageReadings,maximumPowerPoint} from './pv-model.js';
import { MAX_LOAD_POWER_MW } from './load-protocol.js';

export const SCAN_DEFAULT = Object.freeze({pointCount:41,minDacVolts:0,maxDacVolts:0.05,settleMs:160,
  sampleCount:8,sampleIntervalMs:25,shuntOhms:0.1,voltageScale:4,
  maxCurrentMa:120,maxVoltageMv:2500,autoRange:false});
export const PV_SEARCH = Object.freeze({openCurrentA:0.0025,shortVoltageRatio:0.05,scoutStepV:0.005,
  refinementRounds:3,refinementPoints:7});
const checkAbort = signal => {if(signal?.aborted) throw new DOMException('扫描已停止','AbortError');};
export function scanProfile(options={}) {
  const p={...SCAN_DEFAULT,...options};
  if(p.autoRange)p.minDacVolts=0;
  for(const [key,min,max] of [['pointCount',2,101],['settleMs',10,5000],['sampleCount',1,64],['sampleIntervalMs',1,1000],['maxCurrentMa',1,1000],['maxVoltageMv',100,12000]]) {
    if(!Number.isInteger(p[key])||p[key]<min||p[key]>max) throw new Error('扫描参数越界');
  }
  if(!Number.isFinite(p.minDacVolts)||!Number.isFinite(p.maxDacVolts)||p.minDacVolts<0||p.maxDacVolts>1.5||p.minDacVolts>=p.maxDacVolts)
    throw new Error('DAC 扫描范围需满足 0 ≤ 下限 < 上限 ≤ 1.5 V');
  if(voltsToCode(p.minDacVolts)===upperCode(p))throw new Error('DAC 扫描上下限过于接近，请扩大范围');
  // User-confirmed board: AIN0-AIN1 across 0.1 ohm, AIN2 divider x4. AIN3 is NTC.
  if(p.shuntOhms!==0.1||p.voltageScale!==4) throw new Error('本板换算固定为 0.1Ω / ×4');
  // LIMITSET takes whole mW. Round up so quantization cannot trip below Imax × Vmax.
  p.maxPowerMw = Math.min(MAX_LOAD_POWER_MW, Math.ceil(p.maxCurrentMa * p.maxVoltageMv / 1000));
  return p;
}
function upperCode(profile) {
  const code=voltsToCode(profile.maxDacVolts);
  return profile.autoRange&&codeToVolts(code)>profile.maxDacVolts?code-1:code;
}
export function limitReason(sample,profile) {
  if(Math.abs(sample.current)*1000>profile.maxCurrentMa)return '电流超过退出限值';
  if(Math.abs(sample.voltage)*1000>profile.maxVoltageMv)return '输入电压超过退出限值';
  if(Math.abs(sample.voltage*sample.current)*1000>profile.maxPowerMw)return '输入功率超过退出限值';
  return '';
}
export function physicalReading(frame) {
  if(frame.status!==0||(frame.mask&3)!==3||frame.mux?.join(',')!=='0,6,7,8'||
      !Number.isFinite(frame.uv?.[0])||!Number.isFinite(frame.uv?.[1])) throw new Error('ADC 电流/电压采样无效');
  // Preserve signed zero/noise values; no invented offset or rectification.
  return {voltage:frame.uv[1]*4/1e6,current:frame.uv[0]/1e6/0.1,
    diffUv:frame.uv[0],voltageInputUv:frame.uv[1],deviceMs:frame.deviceMs,seq:frame.seq};
}
export async function collectFreshSamples({next,deviceMs,profile,signal,onProgress=()=>{},now=()=>performance.now()}) {
  const readings=[]; let barrier=false,lastMs=null,lastSeq=null;
  const started=now(),budget=profile.settleMs+(profile.sampleCount+2)*Math.max(profile.sampleIntervalMs,20)+3000;
  while(readings.length<profile.sampleCount) {
    checkAbort(signal);
    if(now()-started>budget)throw new Error('新样本不足，当前点采样超时');
    const frame=await next(signal);
    const elapsed=(frame.deviceMs-deviceMs)>>>0;
    if(elapsed>0x7fffffff||elapsed<profile.settleMs) continue; // old USB queue or still settling
    const sample=physicalReading(frame);
    const limit=limitReason(sample,profile);if(limit)throw new Error(limit);
    if(lastSeq!==null) {const delta=(frame.seq-lastSeq)>>>0;if(delta===0)continue;if(delta>0x7fffffff)throw new Error('设备序号重置，扫描已终止');}
    lastSeq=frame.seq;
    // A frame timestamp marks its END. Discard the first qualifying frame:
    // the next scan starts after this barrier, so even its first AIN conversion is fresh.
    if(!barrier) {barrier=true;onProgress(0);continue;}
    if(lastMs!==null&&((sample.deviceMs-lastMs)>>>0)<profile.sampleIntervalMs)continue;
    readings.push(sample);lastMs=sample.deviceMs;onProgress(readings.length);
  }
  return readings;
}
function spacedCodes(low,high,count) {
  return Array.from({length:count},(_,i)=>Math.round(low+(high-low)*i/(count-1)));
}

// Keep each measurement window in the export. Use sample-weighted means to
// compare repeated readings at the same DAC setting.
export function averageScanPoints(points) {
  const byCode=new Map();
  for(const point of points) {
    const group=byCode.get(point.dacCode)||[];
    group.push(point);
    byCode.set(point.dacCode,group);
  }
  return [...byCode.values()].map(group=>{
    const sampleCount=group.reduce((sum,p)=>sum+p.sampleCount,0);
    const mean=key=>group.reduce((sum,p)=>sum+p[key]*p.sampleCount,0)/sampleCount;
    return {...group.at(-1),voltage:mean('voltage'),current:mean('current'),power:mean('power'),sampleCount};
  }).sort((a,b)=>a.dacCode-b.dacCode);
}

async function searchShort(measure,maxCode,openVoltage) {
  const shortVoltage=openVoltage*PV_SEARCH.shortVoltageRatio;
  const nearShort=p=>p.voltage>=0&&p.voltage<=shortVoltage&&p.current>=PV_SEARCH.openCurrentA;
  const confirmed=async point=>nearShort(point)&&nearShort(await measure(point.dacCode,'search'));
  const step=Math.min(voltsToCode(PV_SEARCH.scoutStepV)-1,Math.ceil(maxCode/10));
  let low=0;
  for(let code=Math.min(step,maxCode);;code=Math.min(code+step,maxCode)) {
    const point=await measure(code,'search');
    if(await confirmed(point)) {
      let high=code,short=point;
      while(high-low>1) {
        const probe=await measure(Math.floor((low+high)/2),'search');
        if(await confirmed(probe)) {high=probe.dacCode;short=probe;}
        else low=probe.dacCode;
      }
      return short;
    }
    if(code===maxCode)return null;
    low=code;
  }
}

function peakNeighborhood(points) {
  const peak=maximumPowerPoint(points.filter(p=>p.voltage>0&&p.current>0&&p.power>0));
  if(!peak)return [];
  const index=points.indexOf(peak);
  return points.slice(Math.max(0,index-1),index+2);
}

async function refinePeak(measure,points,maxCode) {
  let neighborhood=peakNeighborhood(averageScanPoints(points.filter(p=>p.dacCode<=maxCode)));
  for(let round=1;round<=PV_SEARCH.refinementRounds;round++) {
    if(!neighborhood.length)return null;
    const low=neighborhood[0].dacCode,high=neighborhood.at(-1).dacCode;
    const codes=new Set([...spacedCodes(low,high,PV_SEARCH.refinementPoints),...neighborhood.map(p=>p.dacCode)]);
    for(const code of [...codes].sort((a,b)=>a-b))await measure(code,'refine',round);
    neighborhood=peakNeighborhood(averageScanPoints(points.filter(p=>p.dacCode>=low&&p.dacCode<=high)));
  }
  const verification=[];
  for(let round=1;round<=2;round++) {
    for(const point of neighborhood)verification.push(await measure(point.dacCode,'verify',round));
  }
  return maximumPowerPoint(averageScanPoints(verification).filter(p=>p.voltage>0&&p.current>0&&p.power>0));
}

export async function runHardwareScan({control,signal,profile:options,onUpdate=()=>{}}) {
  const profile=scanProfile(options),points=[],minCode=voltsToCode(profile.minDacVolts),maxCode=upperCode(profile);
  let reason='endpoint',shutdown=null,baseline=null,bounds=null,mpp=null;
  const emit=(phase,target,collected=0)=>onUpdate({phase,target,collected,points:[...points],bounds,mpp});
  async function measure(dacCode,scanStage,scanRound=0) {
    checkAbort(signal);
    const target={index:points.length,dacCode,dacVolts:codeToVolts(dacCode),scanStage,scanRound};
    emit('setting',target);
    const ack=await control.set(dacCode,signal);
    if(!ack.enabled||!ack.known||ack.code!==dacCode) throw new Error('DAC 扫描会话或目标码未经确认，扫描已终止');
    emit('settling',target);
    const readings=await collectFreshSamples({next:s=>control.nextSample(s),deviceMs:ack.deviceMs,
      profile,signal,onProgress:n=>emit('averaging',target,n)});
    checkAbort(signal);
    const active=await control.query(signal);
    checkAbort(signal);
    if(!active.enabled||!active.known||active.code!==dacCode)throw new Error(({6:'电流超过退出限值',7:'输入功率超过退出限值',8:'输入电压超过退出限值'})[active.reason]||'采样窗口结束时 DAC 会话或目标码已改变，丢弃当前点');
    const point={...target,...averageReadings(readings),
      diffUv:readings.reduce((s,r)=>s+r.diffUv,0)/readings.length,
      voltageInputUv:readings.reduce((s,r)=>s+r.voltageInputUv,0)/readings.length,
      firstDeviceMs:readings[0].deviceMs,lastDeviceMs:readings.at(-1).deviceMs,
      firstSeq:readings[0].seq,lastSeq:readings.at(-1).seq};
    points.push(point);emit('recorded',target,readings.length);
    return point;
  }
  try {
    checkAbort(signal); emit('checking',null);
    // Wire enabled means a DAC scan session; this board never drives op amp EN.
    const before=await control.query(signal);
    if(before.enabled)throw new Error('DAC 扫描会话正在运行，请先停止后再扫描');
    const zero=await control.stop();
    if(zero.enabled||!zero.known||zero.code!==0)throw new Error('未确认 DAC 零码，扫描未开始');
    await control.configureLimits(profile,signal);
    const samples=await collectFreshSamples({next:s=>control.nextSample(s),deviceMs:zero.deviceMs,
      profile:{...profile,settleMs:20,sampleCount:4,sampleIntervalMs:10},signal});
    baseline=averageReadings(samples);
    if(baseline.voltage<0.1)throw new Error('未检测到被测电源电压，请打开电源并检查负载输入接线');
    if(Math.abs(baseline.current)>0.01)throw new Error('DAC 零码时电流大于 10 mA，请检查测量接法与负载状态');
    emit('arming',null);
    await control.arm(signal);
    if(profile.autoRange) {
      const zeroPoint=await measure(0,'search');
      if(zeroPoint.voltage<0.1||Math.abs(zeroPoint.current)>0.01)throw new Error('零码工作点异常，请检查电源与负载接线');
      const open=Math.abs(zeroPoint.current)<=PV_SEARCH.openCurrentA?zeroPoint:null;
      bounds={open,short:null,upper:null};
      const short=await searchShort(measure,maxCode,zeroPoint.voltage);
      const upper=short?.dacCode??maxCode;
      bounds={open,short,upper};
      reason=short?'near_short':'search_ceiling';
      const measured=new Set(points.map(p=>p.dacCode));
      for(const code of new Set(spacedCodes(0,upper,profile.pointCount))) {
        if(!measured.has(code))await measure(code,'coarse');
      }
      mpp=await refinePeak(measure,points,upper);
    } else {
      for(const code of spacedCodes(minCode,maxCode,profile.pointCount))await measure(code,'manual');
    }
    checkAbort(signal);
  } finally {
    emit('disarming',points.at(-1)||null);
    shutdown=await control.stop(); // End DAC session and require a zero-code ACK; EN is untouched.
    if(shutdown.enabled||!shutdown.known||shutdown.code!==0) throw new Error('未确认 DAC 会话结束和零码，请核对硬件状态');
  }
  emit('complete',points.at(-1)||null);
  return {points,reason,shutdown,profile,baseline,bounds,mpp};
}
export function hardwareCsv(points,profile,complete=false,reason='partial',bounds=null,mpp=null) {
  const header='source,scan_complete,finish_reason,point,dac_code,dac_theory_v,voltage_v,current_a,power_w,samples,diff_uv,ain2_uv,first_device_ms,last_device_ms,first_seq,last_seq,shunt_ohms,voltage_scale,settle_ms,sample_interval_ms,max_current_ma,max_power_mw,max_voltage_mv,min_dac_v,max_dac_v,scan_stage,scan_round,near_open_dac_code,near_short_dac_code,scan_upper_dac_code,mpp_dac_code';
  const rows=points.map(p=>['HARDWARE_IV',complete,reason,
    p.index+1,p.dacCode,p.dacVolts.toFixed(6),p.voltage.toFixed(6),p.current.toFixed(6),p.power.toFixed(6),
    p.sampleCount,p.diffUv,p.voltageInputUv,p.firstDeviceMs,p.lastDeviceMs,p.firstSeq,p.lastSeq,
    profile.shuntOhms,profile.voltageScale,profile.settleMs,profile.sampleIntervalMs,profile.maxCurrentMa,profile.maxPowerMw,profile.maxVoltageMv,profile.minDacVolts,profile.maxDacVolts,
    p.scanStage,p.scanRound||'',bounds?.open?.dacCode,bounds?.short?.dacCode,bounds?.upper,mpp?.dacCode].join(','));
  return '\uFEFF'+[header,...rows].join('\r\n')+'\r\n';
}
