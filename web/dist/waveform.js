import { voltsToCode, codeToVolts } from './dac-protocol.js';
export const WAVE_SHAPES = ['方波 / 周期阶跃','单次脉冲','三角波','上升锯齿 / 斜坡','下降锯齿 / 斜坡','正弦波','梯形波'];
export function waveOptions(shape) {
  return {frequency:[0,2,5,6].includes(shape),duty:[0,6].includes(shape),
    cycles:shape!==1,edge:shape===6,delay:shape===1,width:shape===1,duration:[3,4].includes(shape)};
}
export function waveProfile(input) {
  const number = key => input[key] === '' ? NaN : Number(input[key]);
  const shape=number('shape'),low=voltsToCode(input.low),high=voltsToCode(input.high);
  if(!Number.isInteger(shape)||shape<0||shape>6||low>=high||high>39322)throw new Error('请检查波形与幅度：0 ≤ 最小电压 < 最大电压 ≤ 1.5 V。');
  const options=waveOptions(shape),frequency=options.frequency?number('frequency'):null;
  const duty=options.duty?number('duty'):0,cycles=options.cycles?number('cycles'):1;
  const edge=shape===1?number('width'):options.edge?number('edge'):0;
  const delay=shape===1?number('delay'):0;
  const period=shape===1?delay+edge:options.duration?number('duration'):Math.round(1000/frequency);
  if(options.frequency&&(!Number.isFinite(frequency)||frequency<=0))throw new Error('频率必须为正数。');
  if(!Number.isInteger(period)||period<10||period>60000)throw new Error('周期或总时长须为 10～60000 ms 的整数。');
  if(!Number.isInteger(cycles)||cycles<0||cycles>65535)throw new Error('周期数须为 0～65535 的整数；0 表示连续。');
  if(options.duty&&(!Number.isInteger(duty)||duty<1||duty>99))throw new Error('占空比须为 1～99% 的整数。');
  if(shape===1&&(!Number.isInteger(delay)||delay<2||!Number.isInteger(edge)||edge<2))throw new Error('脉冲延迟和宽度均须为至少 2 ms 的整数。');
  if(options.edge&&(!Number.isInteger(edge)||edge<1||edge>10000))throw new Error('梯形波上升/下降时间须为 1～10000 ms 的整数。');
  if([3,4].includes(shape)&&period<100)throw new Error('斜坡单程时长至少为 100 ms。');
  if([2,5].includes(shape)&&period<100)throw new Error('三角和正弦波频率最高 10 Hz。');
  const highTime=Math.floor(period*duty/100);
  if(options.duty&&(highTime<2||period-highTime<2))throw new Error('脉冲段和低电平保持时间均须至少 2 ms，请降低频率或调整占比。');
  if(shape===6&&(edge<1||2*edge>highTime))throw new Error('梯形波的上升和下降时间之和不能超过高电平时间。');
  return {shape,low,high,period,duty,cycles,edge,frequency:1000/period};
}
export function waveCodeAt(c,elapsed) {
  const t=((elapsed%c.period)+c.period)%c.period,range=c.high-c.low,highTime=Math.floor(c.period*c.duty/100),lowTime=c.period-highTime;
  let value=0;
  if(c.shape===0)value=t<lowTime?0:1;
  else if(c.shape===1)value=t<c.period-c.edge?0:1;
  else if(c.shape===2){const half=Math.floor(c.period/2);value=t<=half?t/half:(c.period-t)/(c.period-half);}
  else if(c.shape===3)value=t/(c.period-1);
  else if(c.shape===4)value=(c.period-1-t)/(c.period-1);
  else if(c.shape===5)value=(1-Math.cos(2*Math.PI*t/c.period))/2;
  else value=t<lowTime?0:t<lowTime+c.edge?(t-lowTime)/c.edge:t<=c.period-c.edge?1:(c.period-t)/c.edge;
  return Math.round(c.low+range*value);
}
export function waveArgs(profile) { return ['shape','low','high','period','duty','cycles','edge'].map(k=>profile[k]); }
export function parseWaveAck(text) {
  const f=text.trim().split(',');
  if(![8,9].includes(f.length)||f[0]!=='WAVE'||(f.length===9&&!['2','3'].includes(f[8]))||!/^(OK|ERR_FORMAT|ERR_RANGE|ERR_BUSY|ERR_NOT_READY|ERR_ADC|ERR_EN|ERR_SPI|ERR_PROTECT)$/.test(f[2])||
    ![1,3,4,5,6,7].every(i=>/^\d+$/.test(f[i])))throw new Error('波形回复格式错误');
  const [id,running,code,known,reason,completed]=[1,3,4,5,6,7].map(i=>Number(f[i]));
  if(id>0xffffffff||running>1||code>65535||known>1||reason>10||completed>0xffffffff)throw new Error('波形回复字段越界');
  return {kind:'wave',id,status:f[2],running:!!running,code,known:!!known,reason,completed,version:f.length===9?Number(f[8]):1};
}
export {codeToVolts};
