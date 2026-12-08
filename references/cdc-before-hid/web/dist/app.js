import { CHANNELS, DEFAULT_MUX, MUX_LABELS, sampleMux, expectedMask, configCommand, STATUS, FrameDecoder, sequenceGap, csvRow, CSV_HEADER } from './protocol.js';
import { openDatabase, saveSession, saveSamples, listSessions, loadSamples, deleteSession } from './storage.js';

/* 页面负责三个节奏：串口逐帧接收、批量存数据库、较低频率刷新画面。
 * 接收快不要求每帧重画一次；把它们分开，减少 UI/存储开销对接收的影响。
 */
const $ = id => document.getElementById(id);
const colors = ['#168a7a', '#527bc6', '#c68b36', '#a06db7'];
const state = {
  db: null, mode: 'idle', session: null, samples: [], latest: null, enabled: [true, true, true, true],
  port: null, reader: null, readTask: null, stopping: false, busy: false, demoTimer: null,
  recording: false, writes: Promise.resolve(), previous: null, missing: 0, invalid: 0, errors: 0,
  arrivals: [], lastReceive: 0, startedClock: 0, saved: 0, storageFailed: false,
  deviceConfig: null, protocolVersion: null, pending: null, serialWrite: Promise.resolve(),
  commandId: 0, configMessage: '', demoConfig: { mux: [...DEFAULT_MUX], revision: 0 },
  pendingSamples: [], saveTimer: null
};
let toastTimer;
let renderTimer = null, lastRenderedAt = 0;
function requestRender() {
  // 最多约 10 Hz 刷新显示；这不会跳过 ingest 处理或主动减少被保存的数据帧。
  if (renderTimer !== null) return;
  renderTimer = setTimeout(() => { renderTimer = null; render(); }, Math.max(0, 100 - (performance.now() - lastRenderedAt)));
}

function flushSamples() {
  // 取走当前待写批次，交给 Promise 链按顺序提交；后来到达的帧进入新的数组。
  clearTimeout(state.saveTimer); state.saveTimer = null;
  if (!state.pendingSamples.length) return;
  const samples = state.pendingSamples; state.pendingSamples = [];
  const metadata = { ...state.session, errors: state.errors, missing: state.missing, invalid: state.invalid };
  state.writes = state.writes.then(async () => {
    if (state.storageFailed) return;
    await saveSamples(state.db, metadata, samples);
    state.saved = metadata.count;
  }).catch(error => {
    state.storageFailed = true; state.recording = false;
    state.pendingSamples = []; clearTimeout(state.saveTimer); state.saveTimer = null;
    state.session.count = state.saved;
    notice(`本地保存失败，已暂停记录：${error.message}。请先导出已保存记录。`, true);
    requestRender();
  });
}
function toast(message) { $('toast').textContent = message; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4000); }
function notice(message = '', error = false) { $('notice').textContent = message; $('notice').hidden = !message; $('notice').classList.toggle('error', error); }
function duration(ms) { const seconds = Math.max(0, Math.floor(ms / 1000)); return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':'); }
function timestamp(ms) { return new Date(ms).toLocaleTimeString('zh-CN', { hour12: false }) + '.' + String(ms % 1000).padStart(3, '0'); }
function create(tag, className, text) { const el = document.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = text; return el; }
function isActive() { return state.mode === 'live' || state.mode === 'demo'; }

CHANNELS.forEach((name, ch) => {
  const card = create('article', 'channel-card');
  card.innerHTML = `<div class="channel-top"><span class="channel-name"><i class="ch-dot c${ch}"></i>M${ch + 1}</span><span class="channel-state" id="chState${ch}">等待输入</span></div><div class="channel-value"><span id="volts${ch}">—</span><small>V</small></div><div class="channel-bottom"><span id="input${ch}">${MUX_LABELS[ch + 4]}</span><span id="raw${ch}">RAW —</span></div>`;
  $('channelCards').append(card);
  const label = create('label');
  label.innerHTML = `<input type="checkbox" checked aria-label="显示测量 M${ch + 1}"><i class="ch-dot c${ch}"></i><span id="legend${ch}">M${ch + 1} · ${name}</span>`;
  label.querySelector('input').addEventListener('change', event => { state.enabled[ch] = event.target.checked; drawChart(); });
  $('legend').append(label);
  const field = create('label', 'config-field');
  field.append(create('span', '', `测量 M${ch + 1}`));
  const select = document.createElement('select'); select.id = `mux${ch}`;
  for (const [groupName, indices] of [['单端输入', [4, 5, 6, 7]], ['原生硬件差分', [0, 1, 2, 3]], ['停用', [8]]]) {
    const group = document.createElement('optgroup'); group.label = groupName;
    for (const value of indices) { const option = create('option', '', MUX_LABELS[value]); option.value = value; group.append(option); }
    select.append(group);
  }
  select.value = ch + 4; select.addEventListener('change', () => { state.configMessage = '选择尚未下发，点击“应用配置”后生效。'; render(); });
  field.append(select); $('configFields').append(field);
});

function fillConfig(mux) { mux.forEach((value, ch) => { $('mux' + ch).value = value; }); }
function cancelCommand(message) {
  if (!state.pending) return;
  const pending = state.pending; state.pending = null; clearTimeout(pending.timer);
  pending.reject(new Error(message));
}
function handleAck(ack) {
  // id 匹配才结束本次等待，避免迟到的旧回复被当成刚发送的新配置确认。
  const pending = state.pending;
  if (!pending || ack.id !== pending.id) return;
  state.pending = null; clearTimeout(pending.timer);
  state.deviceConfig = { mux: ack.mux, revision: ack.revision };
  if (ack.status === 'OK') { fillConfig(ack.mux); pending.resolve(ack); }
  else pending.reject(new Error(({ ERR_ALL_OFF: '至少开启一个测量位置', ERR_RANGE: '设备拒绝了不支持的输入', ERR_FORMAT: '设备无法解析配置命令', ERR_OVERFLOW: '设备接收缓存已满，请重试' })[ack.status] || ack.status));
}
async function sendCommand(readOnly = false) {
  // 下拉框改变只代表本地选择；写出 CFG 后仍需等设备 ACK，才确认配置已应用。
  if (state.pending || state.busy) return;
  const mux = CHANNELS.map((_, ch) => Number($('mux' + ch).value));
  const id = state.commandId = state.commandId % 0xffffffff + 1;
  try {
    const command = readOnly ? `GET,${id}\n` : configCommand(id, mux);
    if (state.mode === 'demo') {
      if (!readOnly) state.demoConfig = { mux: [...mux], revision: state.demoConfig.revision + 1 };
      fillConfig(state.demoConfig.mux); state.configMessage = '演示配置已更新（网页模拟）。'; render(); return;
    }
    if (state.mode !== 'live' || state.protocolVersion !== 2 || !state.port) throw new Error('请先连接支持通道配置的 v2 固件');
    const port = state.port;
    const response = new Promise((resolve, reject) => {
      state.pending = { id, resolve, reject, timer: setTimeout(() => cancelCommand('等待设备确认超时；配置结果未知，请读取设备配置确认'), 6000) };
    });
    // 写串口期间等待回复也可能超时，先挂失败处理，避免 Promise 拒绝无人接收。
    response.catch(() => {});
    state.configMessage = ''; render();
    state.serialWrite = (async () => {
      const writer = port.writable.getWriter();
      try { await writer.write(new TextEncoder().encode(command)); }
      finally { writer.releaseLock(); }
    })();
    try { await state.serialWrite; } catch (error) { cancelCommand(`USB 配置发送失败：${error.message}`); }
    const ack = await response;
    state.configMessage = `${readOnly ? '已读取设备配置' : '设备已确认配置'} · 配置版本 ${ack.revision}`;
    toast(readOnly ? '已读取设备当前输入配置。' : '设备已确认，下一扫描按新配置采集。');
  } catch (error) { state.configMessage = error.message; toast(error.message); }
  finally { render(); }
}

function resetDisplay() {
  state.samples = []; state.latest = null; state.previous = null; state.missing = 0;
  state.invalid = 0; state.errors = 0; state.arrivals = []; state.lastReceive = 0;
  state.saved = 0; state.storageFailed = false;
  state.deviceConfig = null; state.protocolVersion = null; state.configMessage = ''; fillConfig(DEFAULT_MUX);
}

async function beginSession(source) {
  if (!state.db) throw new Error('本地存储未就绪，无法开始记录。');
  flushSamples();
  await state.writes;
  resetDisplay();
  state.session = { id: crypto.randomUUID(), source, startedAt: Date.now(), endedAt: null, count: 0, errors: 0, missing: 0, invalid: 0 };
  state.startedClock = Date.now();
  state.recording = true;
  await saveSession(state.db, { ...state.session });
  await refreshHistoryCount();
}

async function finishSession() {
  state.recording = false;
  flushSamples();
  await state.writes;
  if (state.session && !state.session.endedAt && state.mode !== 'history') {
    state.session.endedAt = Date.now();
    try { await saveSession(state.db, { ...state.session, errors: state.errors, missing: state.missing, invalid: state.invalid }); }
    catch (error) { notice(`记录结束信息未能保存：${error.message}`, true); }
  }
  await refreshHistoryCount();
}

function ingest(frame) {
  // 一帧进入一次：检查序号 -> 更新最新读数 -> 加入显示缓存 -> 按需加入存储批次。
  const sample = { ...frame, receivedAt: Date.now() };
  const gap = sequenceGap(state.previous, frame.seq);
  if (gap.duplicate) return;
  if (gap.reset) toast('检测到设备序号重置，可能发生了复位。');
  state.previous = frame.seq; state.missing += gap.missing;
  if (frame.status !== 0 || frame.mask !== expectedMask(sampleMux(frame))) state.errors++;
  state.protocolVersion = frame.version || 1;
  if (frame.version === 2) {
    if (!state.deviceConfig) fillConfig(frame.mux);
    state.deviceConfig = { mux: [...frame.mux], revision: frame.configRevision };
  }
  state.latest = sample; state.lastReceive = Date.now(); state.arrivals.push(state.lastReceive);
  state.samples.push(sample);
  // 内存只留近 6000 帧供显示；已排队写入的记录不依赖这个数组长期保留。
  if (state.samples.length > 6000) state.samples.shift();
  if (state.recording && !state.storageFailed) {
    if (state.session.count >= 100000) {
      state.recording = false;
      notice('本次记录已达到 100,000 帧，已暂停保存。请断开后导出，再连接创建新记录。');
    } else {
      state.session.count++;
      state.pendingSamples.push(sample);
      // 满 100 帧或等待约 100 ms 就提交，避免每一帧都开启数据库事务。
      if (state.pendingSamples.length >= 100) flushSamples();
      else if (state.saveTimer === null) state.saveTimer = setTimeout(flushSamples, 100);
    }
  }
  requestRender();
}

async function connect() {
  if (state.busy) return;
  if (state.mode === 'live') { await disconnect(); return; }
  if (!navigator.serial || !window.isSecureContext) { notice('请在桌面版 Edge 或 Chrome 中打开 http://127.0.0.1:8765。当前浏览器不提供串口连接。', true); return; }
  if (state.mode === 'demo') await stopDemo();
  state.busy = true; render(); notice();
  let selected;
  try {
    // 由用户选择设备，兼容不同 VID/PID 的 CDC 端口。
    selected = await navigator.serial.requestPort();
    await selected.open({ baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none', bufferSize: 16384 });
    // 原生 USB CDC 的 115200 是线编码参数，不是 USB 总线的实际吞吐率。
    // MCU 用 DTR 判断主机是否开始接收，因此打开端口后还要设置控制线。
    await selected.setSignals({ dataTerminalReady: true, requestToSend: true });
    await beginSession('usb');
    state.port = selected; state.mode = 'live'; state.stopping = false;
    state.reader = selected.readable.getReader();
    const decoder = new FrameDecoder(ingest, () => { state.invalid++; }, handleAck);
    state.readTask = readLoop(decoder);
    toast('设备已连接，正在接收并保存数据。');
  } catch (error) {
    if (selected) { try { await selected.close(); } catch {} }
    if (error.name !== 'NotFoundError') notice(`连接失败：${error.message}。请确认固件已烧录，并关闭占用串口的软件。`, true);
  } finally { state.busy = false; render(); }
}

async function readLoop(decoder) {
  // readable 提供流片段，decoder 负责拼完整行；不要把一次 read 当一帧测量。
  try {
    while (true) {
      const { value, done } = await state.reader.read();
      if (done) break;
      decoder.push(value);
    }
  } catch (error) {
    if (!state.stopping) notice(`USB 数据流已中断：${error.message}。已接收的数据保留在采集记录中。`, true);
  } finally {
    cancelCommand('设备连接已断开，未收到配置确认');
    await state.serialWrite.catch(() => {});
    state.reader.releaseLock(); state.reader = null;
    const port = state.port; state.port = null;
    try { await port.close(); } catch {}
    await finishSession(); state.mode = 'idle'; state.busy = false;
    render();
  }
}

async function disconnect() {
  state.busy = true; state.stopping = true; render();
  cancelCommand('连接已结束，未收到配置确认');
  try { await state.reader?.cancel(); await state.readTask; }
  catch (error) { notice(`断开连接时发生错误：${error.message}`, true); }
  finally { state.busy = false; render(); }
}

async function toggleDemo() {
  // 演示直接生成测量对象，绕过物理串口和 ADC，适合看界面，不作为硬件测量证据。
  if (state.busy || state.mode === 'live') return;
  if (state.mode === 'demo') { await stopDemo(); return; }
  state.busy = true; render();
  try {
    await beginSession('demo');
    state.mode = 'demo';
    state.demoConfig = { mux: [...DEFAULT_MUX], revision: 0 };
    // Initialize before enabling controls so the first timer frame cannot
    // overwrite selections made immediately after starting the demo.
    state.deviceConfig = { mux: [...DEFAULT_MUX], revision: 0 };
    state.protocolVersion = 2;
    notice('演示模式：以下信号由网页生成，用于检查显示和导出功能，不代表硬件测量。');
    let seq = 0;
    const start = performance.now();
    state.demoTimer = setInterval(() => {
      // Exercise the same full-rate receive/storage path as the fast firmware.
      // Bound each callback so a background-tab stall cannot freeze the UI.
      const target = Math.floor((performance.now() - start) * 860 / 1000);
      for (let generated = 0; seq < target && generated < 100; generated++) {
      const elapsed = seq * 1000 / 860;
      const inputs = [1.22 + .13 * Math.sin(elapsed / 2700), 2.48 + .08 * Math.sin(elapsed / 3400 + 1), .64 + .06 * Math.cos(elapsed / 2100), 1.79 + .1 * Math.sin(elapsed / 4300 + 2)].map(v => Math.round(v / .000125));
      const pairs = [[0, 1], [0, 3], [1, 3], [2, 3]], mux = [...state.demoConfig.mux];
      const raw = mux.map(m => m === 8 ? 0 : m >= 4 ? inputs[m - 4] : inputs[pairs[m][0]] - inputs[pairs[m][1]]);
      const uv = raw.map(v => v * 125);
      const mask = expectedMask(mux);
      ingest({ version: 2, seq: seq++, deviceMs: Math.round(elapsed), status: 0, mask, raw, uv, volts: uv.map((v, ch) => mask & (1 << ch) ? v / 1e6 : null), skipped: 0, mux, configRevision: state.demoConfig.revision });
      }
    }, 20);
  } catch (error) { notice(error.message, true); }
  finally { state.busy = false; render(); }
}

async function stopDemo() {
  state.busy = true; render();
  clearInterval(state.demoTimer); state.demoTimer = null;
  try { await finishSession(); state.mode = 'idle'; notice(); }
  finally { state.busy = false; render(); }
}

function render() {
  lastRenderedAt = performance.now();
  const active = isActive();
  $('connect').disabled = state.busy || !state.db;
  $('connect').textContent = state.busy ? '正在处理…' : state.mode === 'live' ? '断开 USB 连接' : '⌁ 连接 USB 设备';
  $('demo').disabled = state.busy || state.mode === 'live' || !state.db;
  $('demo').textContent = state.mode === 'demo' ? '结束演示 ↗' : '试用演示 ↗';
  $('statusDot').className = 'status-dot' + (state.mode === 'live' ? ' connected' : state.mode === 'demo' ? ' demo' : '');
  const stalled = state.mode === 'live' && Date.now() - (state.lastReceive || state.startedClock) > 2500;
  $('connectionTitle').textContent = state.mode === 'live' ? (stalled ? '已连接 · 等待有效数据' : 'USB 设备已连接') : state.mode === 'demo' ? '演示信号正在运行' : state.mode === 'history' ? '正在查看历史记录' : state.session ? '连接已结束 · 记录已保留' : '等待连接设备';
  const info = state.port?.getInfo();
  $('connectionDetail').textContent = state.mode === 'live' ? (stalled ? '暂未收到有效 ADS1115 数据，请检查固件、DTR 和 USB 数据口。' : `USB CDC · VID ${info?.usbVendorId?.toString(16).toUpperCase() || '—'} / PID ${info?.usbProductId?.toString(16).toUpperCase() || '—'} · ${state.recording ? '正在自动保存' : '保存已暂停'}`) : state.mode === 'demo' ? '网页生成的模拟信号，与真实 USB 数据分开保存。' : state.mode === 'history' ? '当前显示已保存的数据，连接设备会创建新的采集记录。' : '将 STM32 USB FS 接口连接电脑，然后选择对应的串口。';
  const canConfigure = active && !state.busy && !state.pending && (state.mode === 'demo' || state.protocolVersion === 2);
  ['applyConfig', 'readConfig', 'defaultConfig', ...CHANNELS.map((_, ch) => 'mux' + ch)].forEach(id => { $(id).disabled = !canConfigure; });
  $('applyConfig').textContent = state.pending ? '等待设备确认…' : state.mode === 'demo' ? '应用到演示' : '应用配置';
  $('configStatus').textContent = state.mode === 'history' ? '历史记录：此处显示末帧输入，逐帧配置保存在数据流和 CSV 中。' : state.pending ? '正在下发，等待设备返回实际配置…' : state.configMessage || (state.mode === 'live' && state.protocolVersion === 1 ? '当前为 v1 固件，只能接收；请烧录新版固件以启用通道选择。' : state.deviceConfig && active ? `当前${state.mode === 'demo' ? '演示' : '设备'}配置版本 ${state.deviceConfig.revision} · 选择后点击应用配置。` : '连接新版固件后可配置；演示模式可试用。');
  $('sourceTag').textContent = state.session ? state.session.source === 'demo' ? '演示记录' : '真实采集' : '未开始';
  $('sourceTag').classList.toggle('demo-tag', state.session?.source === 'demo');
  $('chartMode').textContent = state.mode === 'demo' ? 'DEMO' : state.mode === 'live' ? 'LIVE' : state.samples.length ? '已保存' : '等待数据';
  $('pause').disabled = !active || state.storageFailed;
  $('pause').textContent = state.recording ? 'Ⅱ 暂停记录' : '▷ 继续记录';
  $('export').disabled = !state.session || state.saved === 0;
  $('savedCount').textContent = state.saved.toLocaleString();
  $('errorCount').textContent = state.errors.toLocaleString();
  $('missingCount').textContent = state.missing.toLocaleString();
  $('invalidCount').textContent = state.invalid.toLocaleString();
  const end = active ? Date.now() : state.session?.endedAt || state.samples.at(-1)?.receivedAt || state.session?.startedAt || 0;
  $('duration').textContent = state.session ? duration(end - state.session.startedAt) : '00:00:00';
  $('storageStatus').textContent = state.storageFailed ? '存储失败 · 已暂停保存' : !state.db ? '本地存储不可用' : active ? state.recording ? '已启用浏览器本地保存' : '已暂停保存 · 实时接收继续' : '记录保存在当前浏览器';
  state.arrivals = state.arrivals.filter(t => Date.now() - t < 3000);
  const rate = state.arrivals.length > 1 ? (state.arrivals.length - 1) / Math.max((Date.now() - state.arrivals[0]) / 1000, .001) : 0;
  $('sampleRate').textContent = active ? rate.toFixed(1) : '0.0';
  $('tableState').textContent = state.mode === 'demo' ? '● 演示数据' : state.mode === 'live' ? '● 实时接收中' : state.samples.length ? '采集已结束' : '尚未接收';
  const latest = state.latest;
  const mux = sampleMux(latest);
  CHANNELS.forEach((_, ch) => {
    const valid = latest && (latest.mask & (1 << ch));
    $('volts' + ch).textContent = valid ? latest.volts[ch].toFixed(5) : '—';
    $('raw' + ch).textContent = 'RAW ' + (valid ? latest.raw[ch] : '—');
    $('input' + ch).textContent = MUX_LABELS[mux[ch]];
    $('legend' + ch).textContent = `M${ch + 1} · ${MUX_LABELS[mux[ch]]}`;
    $('chState' + ch).textContent = !latest ? '等待输入' : mux[ch] === 8 ? '已关闭' : !valid ? '本帧无效' : state.mode === 'demo' ? '演示输入' : active ? stalled ? '等待更新' : '有效输入' : '记录值';
  });
  renderTable(); drawChart();
}

function renderTable() {
  const samples = state.samples.slice(-50).reverse();
  $('rowCount').textContent = samples.length;
  if (!samples.length) {
    const row = document.createElement('tr'), cell = create('td', 'empty-cell', '连接设备后，采集数据会自动出现在这里。');
    cell.colSpan = 9; row.append(cell); $('rows').replaceChildren(row); return;
  }
  const fragment = document.createDocumentFragment();
  for (const sample of samples) {
    const row = document.createElement('tr');
    [timestamp(sample.receivedAt), sample.seq, sample.deviceMs, ...sample.volts.map(v => v === null ? '—' : v.toFixed(5))].forEach(value => row.append(create('td', '', value)));
    row.append(create('td', '', sampleMux(sample).map((m, ch) => `M${ch + 1}:${MUX_LABELS[m]}`).join(' / ')));
    const complete = sample.mask === expectedMask(sampleMux(sample));
    const status = create('td'); status.append(create('span', sample.status === 0 && complete ? 'good-status' : 'bad-status', sample.status === 0 && !complete ? '通道不完整' : STATUS[sample.status]));
    row.append(status); fragment.append(row);
  }
  $('rows').replaceChildren(fragment);
}

function drawChart() {
  // 横轴使用浏览器收到该帧的时间；USB 批次会造成到达时间聚集，
  // 这不是逐通道的精确 ADC 采样时间，不能据此做严谨的相位测量。
  const canvas = $('chart'), rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = rect.width, h = rect.height;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const ctx = canvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
  const margin = { l: 43, r: 13, t: 14, b: 30 }, pw = w - margin.l - margin.r, ph = h - margin.t - margin.b;
  const period = Number($('window').value) * 1000;
  const end = state.latest?.receivedAt || Date.now();
  const begin = end - period;
  const points = state.samples.filter(s => s.receivedAt >= begin);
  let min = 0, max = 3.3;
  for (const sample of points) for (let ch = 0; ch < 4; ch++) if (state.enabled[ch] && sample.volts[ch] !== null) { min = Math.min(min, sample.volts[ch]); max = Math.max(max, sample.volts[ch]); }
  if (min < 0) min *= 1.1; max = Math.max(3.3, max * 1.05);
  const x = t => margin.l + (t - begin) / period * pw;
  const y = v => margin.t + ph - (v - min) / (max - min) * ph;
  ctx.font = '9px "Segoe UI", sans-serif'; ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const py = margin.t + ph * i / 4;
    ctx.strokeStyle = '#edf1ed'; ctx.beginPath(); ctx.moveTo(margin.l, py); ctx.lineTo(w - margin.r, py); ctx.stroke();
    ctx.fillStyle = '#a1b09e'; ctx.textAlign = 'right'; ctx.fillText((max - (max - min) * i / 4).toFixed(2), margin.l - 10, py + 3);
  }
  for (let i = 0; i <= 4; i++) {
    const px = margin.l + pw * i / 4;
    ctx.strokeStyle = '#f3f5f0'; ctx.beginPath(); ctx.moveTo(px, margin.t); ctx.lineTo(px, h - margin.b); ctx.stroke();
    ctx.fillStyle = '#a1b09e'; ctx.textAlign = 'center';
    ctx.fillText(state.latest ? new Date(begin + period * i / 4).toLocaleTimeString('zh-CN', { hour12: false }) : `−${Math.round(period / 1000 * (1 - i / 4))}s`, px, h - 9);
  }
  ctx.save(); ctx.beginPath(); ctx.rect(margin.l, margin.t, pw, ph); ctx.clip();
  for (let ch = 0; ch < 4; ch++) {
    if (!state.enabled[ch]) continue;
    ctx.strokeStyle = colors[ch]; ctx.lineWidth = 1.65; ctx.lineJoin = 'round'; ctx.beginPath();
    let prev = null;
    for (const sample of points) {
      const value = sample.volts[ch];
      if (value === null) { prev = null; continue; }
      // 输入组合或配置版本改变时断开连线，避免把两种测量接法画成一条连续信号。
      if (!prev || sample.receivedAt - prev.receivedAt > 1000 || sampleMux(sample)[ch] !== sampleMux(prev)[ch] || sample.configRevision !== prev.configRevision) ctx.moveTo(x(sample.receivedAt), y(value));
      else ctx.lineTo(x(sample.receivedAt), y(value));
      prev = sample;
    }
    ctx.stroke();
    const last = points.at(-1);
    if (last?.volts[ch] !== null && last?.volts[ch] !== undefined) { ctx.fillStyle = colors[ch]; ctx.beginPath(); ctx.arc(x(last.receivedAt), y(last.volts[ch]), 2.5, 0, 2 * Math.PI); ctx.fill(); }
  }
  ctx.restore();
  $('chartEmpty').hidden = points.length > 0;
  $('chartRange').textContent = points.length ? `${timestamp(points[0].receivedAt).slice(0, 8)} — ${timestamp(end).slice(0, 8)} · 自动量程` : '等待首帧数据';
}

async function refreshHistoryCount() { if (state.db) $('historyCount').textContent = (await listSessions(state.db)).length; }

async function showHistory() {
  if (!state.db) { toast('本地存储尚未就绪'); return; }
  flushSamples();
  await state.writes;
  const sessions = await listSessions(state.db);
  const list = $('sessionList'); list.replaceChildren();
  if (!sessions.length) list.append(create('p', 'empty-cell', '还没有采集记录。连接设备或试用演示，开始第一份记录。'));
  for (const session of sessions) {
    const item = create('div', 'session-item'), description = create('div');
    description.append(create('strong', '', `${session.source === 'demo' ? '演示' : '真实采集'} · ${new Date(session.startedAt).toLocaleString('zh-CN', { hour12: false })}`));
    description.append(create('p', '', `${session.count.toLocaleString()} 帧 · ${session.endedAt ? '已结束' : state.session?.id === session.id && isActive() ? '进行中' : '上次页面关闭前记录'}`));
    const actions = create('div', 'session-actions');
    const view = create('button', 'text-button', '查看'); view.disabled = isActive() || state.busy;
    view.title = view.disabled ? '请先结束当前连接或演示' : '查看此记录';
    view.addEventListener('click', () => viewSession(session).catch(error => toast(error.message)));
    const download = create('button', 'text-button', '导出 CSV'); download.addEventListener('click', () => exportSession(session).catch(error => toast(error.message)));
    const remove = create('button', 'danger-button', '删除'); remove.disabled = isActive() && state.session?.id === session.id;
    remove.addEventListener('click', async () => {
      if (!window.confirm('删除这份记录及其全部采集数据？此操作无法撤销。')) return;
      try { await deleteSession(state.db, session.id); if (state.session?.id === session.id) { state.session = null; resetDisplay(); state.mode = 'idle'; render(); } await refreshHistoryCount(); await showHistory(); }
      catch (error) { toast(`删除失败：${error.message}`); }
    });
    actions.append(view, download, remove); item.append(description, actions); list.append(item);
  }
  if (!$('historyDialog').open) $('historyDialog').showModal();
}

async function viewSession(session) {
  if (isActive()) return;
  const samples = await loadSamples(state.db, session.id);
  resetDisplay(); state.mode = 'history'; state.session = session; state.saved = samples.length;
  state.samples = samples.slice(-6000); state.latest = state.samples.at(-1) || null;
  if (state.latest) fillConfig(sampleMux(state.latest));
  state.errors = session.errors || 0; state.missing = session.missing || 0; state.invalid = session.invalid || 0;
  if (!session.endedAt) state.session = { ...session, endedAt: samples.at(-1)?.receivedAt || session.startedAt };
  $('historyDialog').close();
  notice(session.source === 'demo' ? '历史演示记录：这些信号由网页生成，不代表硬件测量。' : '历史采集记录：当前未连接设备。'); render();
}

async function exportSession(session) {
  if (!session || !state.db) return;
  flushSamples();
  await state.writes;
  const samples = await loadSamples(state.db, session.id);
  if (!samples.length) { toast('该记录中还没有已保存数据。'); return; }
  const blob = new Blob(['\uFEFF', CSV_HEADER + '\r\n', ...samples.map(sample => csvRow(sample) + '\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = `ADS1115_${session.source === 'demo' ? 'DEMO' : 'USB'}_${new Date(session.startedAt).toISOString().replace(/[:.]/g, '-')}.csv`;
  link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); toast(`已导出 ${samples.length.toLocaleString()} 帧。`);
}

$('connect').addEventListener('click', () => connect().catch(error => notice(error.message, true)));
$('applyConfig').addEventListener('click', () => sendCommand());
$('readConfig').addEventListener('click', () => sendCommand(true));
$('defaultConfig').addEventListener('click', () => { fillConfig(DEFAULT_MUX); state.configMessage = '已选默认四路单端，点击“应用配置”后生效。'; render(); });
$('demo').addEventListener('click', () => toggleDemo().catch(error => notice(error.message, true)));
$('pause').addEventListener('click', () => { state.recording = !state.recording; if (!state.recording) flushSamples(); toast(state.recording ? '已继续保存采集数据。' : '已暂停保存，实时显示继续。'); render(); });
$('export').addEventListener('click', () => exportSession(state.session).catch(error => notice(`导出失败：${error.message}`, true)));
['history', 'historyNav'].forEach(id => $(id).addEventListener('click', () => showHistory().catch(error => toast(error.message))));
['helpNav', 'footerHelp'].forEach(id => $(id).addEventListener('click', () => $('helpDialog').showModal()));
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => $(button.dataset.close).close()));
$('window').addEventListener('change', drawChart);
new ResizeObserver(drawChart).observe($('chart').parentElement);
window.addEventListener('beforeunload', event => { if (isActive()) { event.preventDefault(); event.returnValue = ''; } });
setInterval(() => { if (isActive()) requestRender(); }, 500);

try {
  state.db = await openDatabase(); await refreshHistoryCount();
  if (!navigator.serial) notice('当前浏览器不支持 USB 串口。演示、历史记录和 CSV 导出可用；连接硬件请使用桌面版 Edge 或 Chrome。');
} catch (error) { notice(`无法打开本地存储：${error.message}。请允许此网站存储数据后刷新页面。`, true); }
render();
