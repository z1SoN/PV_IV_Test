import { DebugConnection } from './debug-connection.js';
import { debugValues } from './debug-values.js';
import { codeToVolts, voltsToCode } from './dac-protocol.js';
import { STATUS, isFixedMux, sequenceGap } from './protocol.js';
import { RealtimeTrend } from './realtime-trend.js';
import { WavePanel } from './wave-panel.js';

export function mountDebugPage(root, device, onConnectionChange) {
  const $ = id => root.querySelector("#" + id) || document.getElementById(id);
  const trend = new RealtimeTrend(root);
  let wave;
  const state = { active: false, connection: null, connecting: false, epoch: 0, latest: null, previous: null,
    received: 0, dac: null, en: null, busy: new Set(), log: [], invalid: 0 };
  const errors = { ERR_FORMAT: '指令格式不匹配，请更新固件', ERR_RANGE: '参数超出允许范围',
    ERR_NOT_READY: '控制接口尚未就绪，请检查固件版本', ERR_BUSY: '扫描正在进行，请先停止扫描',
    ERR_LOAD_BUSY: '扫描正在进行，请先停止扫描', ERR_SPI: 'SPI 发送失败',
    ERR_TIMEOUT: '设备操作超时', ERR_GPIO: 'EN 输出与引脚读回不一致，请检查接线' };
  function log(kind, message) {
    state.log.unshift(`${new Date().toLocaleTimeString()}  ${kind}  ${message}`);
    state.log.length = Math.min(state.log.length, 40);
    $('commandLog').textContent = state.log.join('\n');
  }
  function notice(message) { $('notice').hidden = !message; $('notice').textContent = message; }
  function controls() {
    const connected = !!state.connection && state.connection.transport.active;
    trend.setConnected(connected);
    wave?.setEnabled(connected, state.en);
    onConnectionChange();
    for (const kind of ['dac', 'en']) {
      const ready = connected && !state.busy.has(kind);
      $(kind + 'Read').disabled = !ready;
      $(kind === 'dac' ? 'dacZero' : 'enDisable').disabled = !ready;
      $(kind === 'dac' ? 'dacApply' : 'enEnable').disabled = !ready || !state[kind]?.known;
    }
    if (wave?.locked) {
      $('dacApply').disabled = true; $('dacZero').disabled = true; $('enEnable').disabled = true;
    }
    if ($('dacSlider')) $('dacSlider').disabled = $('dacApply').disabled;
    if (state.active) $('statusDot').classList.toggle('connected', connected);
    $('dacOutput').textContent = state.dac?.known ? codeToVolts(state.dac.code).toFixed(5) : '—';
    $('dacCode').textContent = state.dac?.known ? `CODE 0x${state.dac.code.toString(16).padStart(4, '0').toUpperCase()}` : '码值未知';
    const en = state.en?.known ? state.en : null;
    $('enOutput').textContent = en ? String(en.level) : '—';
    $('enLabel').textContent = en ? (en.level ? '关断电平' : '使能电平') : '状态未知';
    $('enReadback').textContent = en ? `输出寄存器 ${en.level} · 引脚读回 ${en.pin}${en.level !== en.pin ? ' · 电平不一致' : ''}` : '输出寄存器 — · 引脚读回 —';
  }
  function readings() {
    const fresh = state.latest && Date.now() - state.received <= 2000;
    const sample = fresh ? state.latest : null, values = debugValues(sample);
    const display = (id, value, digits = 4) => { $(id).textContent = value === null ? '—' : value.toFixed(digits); };
    display('inputVoltage', values.voltage);
    display('loadCurrent', values.current === null ? null : values.current * 1000, 3);
    display('inputPower', values.power === null ? null : values.power * 1000, 3);
    display('ain3Voltage', values.volts[2], 5);
    for (let i = 0; i < 3; i++) {
      const valid = values.volts[i] !== null;
      $('raw' + i).textContent = valid ? sample.raw[i] : '—';
      $('uv' + i).textContent = valid ? sample.uv[i] : '—';
      display('volts' + i, values.volts[i], 5);
    }
    if (state.active) $('sampleStatus').textContent = !state.latest ? '尚无采样' : !fresh ? '采样已过期' :
      !isFixedMux(sample.mux) ? '输入接法不匹配' : sample.status !== 0 ? STATUS[sample.status] : sample.mask !== 7 ? '采样不完整' : '采样正常';
    $('frameInfo').textContent = sample ? `帧 ${sample.seq} · ${sample.deviceMs} ms · 无效报告 ${state.invalid}` : '等待有效采样';
  }
  function onSample(sample) {
    const gap = sequenceGap(state.previous, sample.seq);
    if (gap.duplicate) return;
    if (gap.reset) {
      wave?.reset();
      trend.clear();
      state.epoch++; state.dac = null; state.en = null; state.busy.clear();
      state.connection?.cancel('检测到设备序号重置，请重新读取状态');
      $('dacStatus').textContent = $('enStatus').textContent = '设备可能已复位，请重新读取状态。';
      notice('检测到设备序号重置，DAC 和 EN 状态已作废，请重新读取。');
      log('状态', '设备序号重置'); controls();
    }
    state.previous = sample.seq; state.latest = sample; state.received = Date.now();
    trend.append(sample, state.received, gap.missing > 0); readings();
  }
  async function command(kind, value) {
    const connection = state.connection, epoch = state.epoch;
    if (!connection || state.busy.has(kind)) return;
    state.busy.add(kind); $(kind + 'Status').textContent = '等待设备确认…'; controls();
    try {
      const ack = await connection.request(kind, value);
      if (connection !== state.connection || epoch !== state.epoch) return;
      if (ack.status !== 'OK') throw new Error(errors[ack.status] || ack.status);
      if (!ack.known) throw new Error('设备尚未确认当前状态，请检查固件和供电');
      state[kind] = ack;
      if (kind === 'en' && ack.level === 1 && wave?.locked) await wave.read();
      if (state.dac?.known && state.en?.known) notice('');
      $(kind + 'Status').textContent = kind === 'dac' ? '设备已确认 DAC 码值；显示值为理论电压。' :
        ack.level !== ack.pin ? '输出寄存器与引脚读回不一致，请检查接线。' : `设备已确认 PA9 = ${ack.level}（${ack.level ? '关断' : '使能'}电平）。`;
    } catch (error) {
      if (connection !== state.connection || epoch !== state.epoch) return;
      state[kind] = null; $(kind + 'Status').textContent = error.message;
      log('错误', error.message);
    } finally {
      if (epoch === state.epoch) { state.busy.delete(kind); controls(); }
    }
  }
  async function disconnect(message) {
    message ??= wave?.locked ? '已断开；固件结束波形并请求 DAC 归零，EN 保留手动电平。' : '已断开；设备保留手动 EN 电平与 DAC 设定。';
    const connection = state.connection; state.connection = null; state.epoch++;
    wave?.reset();
    state.dac = null; state.en = null; state.latest = null; state.previous = null;
    state.busy.clear(); controls(); readings();
    if (state.active) {
      $('connectionTitle').textContent = '设备已断开'; $('connectionDetail').textContent = message;
    }
    $('dacStatus').textContent = $('enStatus').textContent = '未连接，当前状态未知。';
    if (connection) await connection.close();
  }
  async function refreshDevice() {
    if (!device.connected) return;
    const connection = new DebugConnection(null, null, {
      onSample, onLog: log,
      onInvalid: error => { state.invalid++; log('无效报告', error.message); },
      onDisconnect: error => { disconnect(error.message).catch(e => notice(e.message)); }
    }, undefined, device);
    state.connection = connection;
    trend.clear();
    state.log = [];
    state.invalid = 0;
    $('connectionTitle').textContent = 'USB 设备已连接';
    $('connectionDetail').textContent = '正在读取当前页面所需的设备状态。';
    controls();
    await command('dac');
    await command('en');
    await wave.read();
    if (state.connection === connection) $('connectionDetail').textContent = '当前页面已接入共享 USB 连接。';
  }
  async function connect() {
    if (state.connecting) return;
    state.connecting = true;
    controls();
    notice('');
    try {
      if (device.connected) {
        await disconnect();
        await device.disconnect();
      } else if (await device.connect()) {
        await refreshDevice();
      }
    } catch (error) {
      await disconnect(error.message);
      notice(error.message);
    } finally {
      state.connecting = false;
      controls();
    }
  }
  $('dacApply').addEventListener('click', () => {
    try { command('dac', voltsToCode($('dacVoltage').value)); }
    catch (error) { $('dacStatus').textContent = error.message; }
  });
  $('dacSlider')?.addEventListener('input', () => {
    $('dacVoltage').value = Number($('dacSlider').value).toFixed(2);
  });
  $('dacVoltage').addEventListener('input', () => {
    const val = Number($('dacVoltage').value);
    if ($('dacSlider') && Number.isFinite(val)) $('dacSlider').value = String(Math.min(2.5, Math.max(0, val)));
  });
  $('dacZero').addEventListener('click', () => command('dac', 0));
  $('dacRead').addEventListener('click', () => command('dac'));
  $('enEnable').addEventListener('click', () => command('en', 0));
  $('enDisable').addEventListener('click', () => command('en', 1));
  $('enRead').addEventListener('click', () => command('en'));
  $('clearLog').addEventListener('click', () => { state.log = []; $('commandLog').textContent = '尚无指令'; });
  wave = new WavePanel({root,connection:()=>state.connection,onChange:ack=>{
    if (ack) {
      state.dac = ack.known ? {known:true,code:ack.code} : null;
      $('dacStatus').textContent = ack.running ? '波形发生器正在控制 DAC；显示最近确认的码值。' : '波形接口状态已更新，可重新读取 DAC 设定。';
    } else if (wave.uncertain) { state.dac = null; }
    controls();
  }});
  let readingsTimer;
  return {
    get busy() { return state.connecting; },
    get connectionLocked() { return state.connecting; },
    toggleConnection: connect,
    async enter() {
      state.active = true;
      readingsTimer = setInterval(readings, 400);
      state.connecting = true;
      if (!device.connected) {
        $('connectionTitle').textContent = '等待连接设备';
        $('connectionDetail').textContent = '选择 ADS1115 Custom HID。';
      }
      controls();
      readings();
      try { await refreshDevice(); }
      catch (error) { notice(error.message); }
      finally { state.connecting = false; controls(); }
    },
    async leave() {
      state.active = false;
      clearInterval(readingsTimer);
      await disconnect();
      trend.clear();
      state.log = [];
      state.invalid = 0;
      $('commandLog').textContent = '尚无指令';
      notice('');
    }
  };
}
