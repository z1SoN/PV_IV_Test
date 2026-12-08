import { expectedMask, parseAck } from './protocol.js';
import { parseDacAck } from './dac-protocol.js';
import { parseEnAck } from './en-protocol.js';
import { parseWaveAck } from './waveform.js';
import { parseLoadAck, parseLimitAck } from './load-protocol.js';

/* 与 Core/Inc/hid_protocol.h 对照阅读。这个文件只处理字节，不弹设备选择框。
 * DataView 是“用不同整数类型查看同一块内存”的工具，不会自己复制整块内存。
 */
export const HID = Object.freeze({ size: 64, version: 1, sample: 1, ack: 2, command: 3,
  start: 0x10, stop: 0x11, keepalive: 0x12, textMax: 57, tokenOffset: 60,
  vendorId: 0x0483, productId: 0x5750, usagePage: 0xff00, usage: 1 });

export function controlReport(type, token) {
  if (![HID.start, HID.stop, HID.keepalive].includes(type)) throw new Error('无效连接指令');
  if (!Number.isInteger(token) || token < 1 || token > 0xffffffff) throw new Error('无效连接编号');
  const bytes = new Uint8Array(HID.size); // 自动初始化为 0，预留字节不带旧数据。
  bytes[0] = type; bytes[1] = HID.version;
  new DataView(bytes.buffer).setUint32(HID.tokenOffset, token, true);
  return bytes;
}

export function commandReport(text, token) {
  if (typeof text !== 'string' || !/^[\x20-\x7e]+\n$/.test(text)) throw new Error('命令必须是 ASCII 并以换行结束');
  const payload = new TextEncoder().encode(text);
  if (payload.length > HID.textMax) throw new Error('命令超出 HID 信封容量');
  const bytes = controlReport(HID.start, token);
  bytes[0] = HID.command; bytes[2] = payload.length;
  bytes.set(payload, 3); // 从下标 3 开始复制字符字节，后面仍保留连接编号。
  return bytes;
}

export function parseHidReport(data) {
  const view = data instanceof DataView ? data : new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.byteLength !== HID.size || view.getUint8(1) !== HID.version) throw new Error('HID 长度或版本不匹配');
  const token = view.getUint32(HID.tokenOffset, true);
  // true 表示小端，必须和 MCU 的 HID_WriteU32 使用相同的排列顺序。
  if (view.getUint8(0) === HID.ack) {
    const length = view.getUint8(2);
    if (!length || length > HID.textMax) throw new Error('HID ACK 长度错误');
    const bytes = new Uint8Array(view.buffer, view.byteOffset + 3, length);
    if ([...bytes].some(b => b !== 10 && b !== 13 && (b < 32 || b > 126))) throw new Error('HID ACK 字符错误');
    const text = new TextDecoder().decode(bytes);
    return { kind: 'ack', token, ack: text.startsWith('WAVE,') ? parseWaveAck(text) : text.startsWith('EN,') ? parseEnAck(text) : text.startsWith('LIMIT,') ? parseLimitAck(text) : text.startsWith('LOAD,') ? parseLoadAck(text) : text.startsWith('DAC,') ? parseDacAck(text) : parseAck(text) };
  }
  if (view.getUint8(0) !== HID.sample) throw new Error('未知 HID 报告类型');
  const status = view.getUint8(2), mask = view.getUint8(3);
  const mux = Array.from({ length: 4 }, (_, i) => view.getUint8(20 + i));
  const raw = Array.from({ length: 4 }, (_, i) => view.getInt16(24 + i * 2, true));
  const uv = Array.from({ length: 4 }, (_, i) => view.getInt32(32 + i * 4, true));
  if (status > 3 || mask > 15 || mux.some(m => m > 8) || !expectedMask(mux) || (mask & ~expectedMask(mux)) || uv.some(v => Math.abs(v) > 6144000)) throw new Error('HID 采样字段错误');
  for (let i = 48; i < HID.tokenOffset; i++) if (view.getUint8(i)) throw new Error('HID 预留字段非零');
  return { kind: 'sample', token, sample: {
    // version=2 是页面测量对象的版本，wire version=1 是外层 HID 信封的版本。
    // 保留同一种测量对象，现有曲线、CSV 和 IndexedDB 历史记录就无需迁移。
    version: 2, transport: 'hid', seq: view.getUint32(4, true), deviceMs: view.getUint32(8, true),
    skipped: view.getUint32(12, true), configRevision: view.getUint32(16, true),
    status, mask, mux, raw, uv, volts: uv.map((v, i) => mask & (1 << i) ? v / 1e6 : null)
  } };
}
