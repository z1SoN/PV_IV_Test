import { HID } from './hid-protocol.js';
import { HidConnection } from './hid-transport.js';
import { MUX_LABELS, configCommand } from './protocol.js';

/* 这份小页面把图表/数据库移走，只留下通信。三个协议模块是迁移源码快照，
 * 刷新快照的方法见 tools/verify_hid_reference.py --refresh。
 * 它们不依赖第三方 npm 包，可以用同目录 server.mjs 单独运行。
 */
const $ = id => document.getElementById(id);
let link = null, id = 0, pending = null, busy = false;
for (let i = 0; i < MUX_LABELS.length - 1; i++) {
  const option = document.createElement('option'); option.value = i;
  option.textContent = MUX_LABELS[i]; $('mux').append(option);
}
$('mux').value = 3;
function log(text) { $('log').textContent = (text + '\n' + $('log').textContent).slice(0, 5000); }
function update() {
  $('connect').disabled = busy;
  $('connect').textContent = link ? '断开 HID' : '选择并连接 HID';
  $('get').disabled = $('apply').disabled = !link || !!pending || busy;
}
async function close(error) {
  const old = link; link = null;
  if (pending) { clearTimeout(pending.timer); pending = null; }
  await old?.close(); $('status').textContent = error?.message || '连接已结束'; update();
}
async function connect() {
  if (busy) return;
  if (link) { await close(); return; }
  if (!navigator.hid) throw new Error('请使用支持 WebHID 的桌面版 Edge/Chrome');
  busy = true; update();
  let device;
  try {
    [device] = await navigator.hid.requestDevice({ filters: [{ vendorId: HID.vendorId,
      productId: HID.productId, usagePage: HID.usagePage, usage: HID.usage }] });
    if (!device) return;
    await device.open();
    link = new HidConnection(device, navigator.hid, {
      onSample: sample => { $('sample').textContent = JSON.stringify(sample, null, 2); },
      onAck: ack => {
        log('收到 ACK：' + JSON.stringify(ack));
        if (pending?.id === ack.id) { clearTimeout(pending.timer); pending = null; update(); }
      },
      onInvalid: error => log('坏报告：' + error.message),
      onDisconnect: error => close(error)
    });
    await link.start(); $('status').textContent = 'HID 已连接；下方显示真实设备报告';
  } catch (error) {
    if (link) await close(error);
    else if (device?.opened) { try { await device.close(); } catch {} }
    throw error;
  } finally { busy = false; update(); }
}
async function command(readOnly) {
  if (!link || pending) return;
  id = id % 0xffffffff + 1;
  const text = readOnly ? `GET,${id}\n` : configCommand(id, [Number($('mux').value), 8, 8, 8]);
  // 先登记正在等的 id，再发命令；否则极快的 ACK 可能赶在登记之前到达。
  pending = { id, timer: setTimeout(() => { pending = null; log('ACK 超时，配置结果未知，可 GET 核实'); update(); }, 6000) };
  update(); log('发送：' + text.trim());
  try { await link.sendCommand(text); }
  catch (error) { if (pending) clearTimeout(pending.timer); pending = null; update(); throw error; }
}
const reportError = error => { $('status').textContent = error.message; };
$('connect').onclick = () => connect().catch(reportError);
$('get').onclick = () => command(true).catch(reportError);
$('apply').onclick = () => command(false).catch(reportError);
update();
