/* 数据解释层：字节 -> 按换行分帧 -> 校验字段 -> 带有效位/配置的测量对象。
 * 此处不操作串口或绘图，方便用相同输入单独检查协议行为。
 */
export const CHANNELS = Object.freeze(['AIN0−AIN1', 'AIN2', 'AIN3']);
export const DEFAULT_MUX = Object.freeze([0, 6, 7, 8]);
const LEGACY_DEFAULT_MUX = [4, 5, 6, 7];
export const isFixedMux = mux => Array.isArray(mux) && mux.length === 4 && mux.every((value, i) => value === DEFAULT_MUX[i]);
export const MUX_LABELS = ['AIN0−AIN1', 'AIN0−AIN3', 'AIN1−AIN3', 'AIN2−AIN3', 'AIN0−GND', 'AIN1−GND', 'AIN2−GND', 'AIN3−GND', '关闭'];
/* 与 MCU 的 ADS1115_Status 数值一一对应，不能只改其中一边的顺序。 */
export const STATUS = ['正常', '采集错误', '总线忙', '转换超时'];
export const sampleMux = sample => sample?.mux || (sample?.version === 1 ? LEGACY_DEFAULT_MUX : DEFAULT_MUX);
export const expectedMask = mux => mux.reduce((mask, value, ch) => mask | (value === 8 ? 0 : (1 << ch)), 0);

function integer(text, min, max) {
  if (!/^-?\d+$/.test(text)) throw new Error('字段必须为整数');
  const number = Number(text);
  if (!Number.isSafeInteger(number) || number < min || number > max) throw new Error('字段超出范围');
  return number;
}

export function parseFrame(line) {
  // 先确认协议版本和字段个数，再解释内容；v1 按旧的四路单端配置兼容。
  const f = line.trim().split(',');
  const version = Number(f[1]);
  if (f[0] !== 'ADS1115' || !((f[1] === '1' && f.length === 15) || (f[1] === '2' && f.length === 20))) throw new Error('不支持的数据格式或协议版本');
  const seq = integer(f[2], 0, 0xffffffff);
  const deviceMs = integer(f[3], 0, 0xffffffff);
  const status = integer(f[4], 0, 3);
  const mask = integer(f[5], 0, 15);
  const raw = f.slice(6, 10).map(value => integer(value, -32768, 32767));
  const uv = f.slice(10, 14).map(value => integer(value, -6144000, 6144000));
  const skipped = integer(f[14], 0, 0xffffffff);
  const configRevision = version === 2 ? integer(f[15], 0, 0xffffffff) : 0;
  const mux = version === 2 ? f.slice(16, 20).map(value => integer(value, 0, 8)) : [...LEGACY_DEFAULT_MUX];
  if (!expectedMask(mux) || (mask & ~expectedMask(mux))) throw new Error('有效位与输入配置不一致');
  // 无效位置转成 null，而不是 0 V；0 V 本身也可能是完全有效的测量。
  return { version, seq, deviceMs, status, mask, raw, uv, skipped, configRevision, mux,
    volts: uv.map((value, ch) => mask & (1 << ch) ? value / 1e6 : null) };
}

export function parseAck(line) {
  // ACK 带命令 id 和设备实际配置，主页面用它确认是哪次修改已被接受。
  const f = line.trim().split(',');
  if (f.length !== 8 || f[0] !== 'ACK' || !['OK', 'ERR_FIXED', 'ERR_FORMAT', 'ERR_RANGE', 'ERR_ALL_OFF', 'ERR_OVERFLOW'].includes(f[2])) throw new Error('无效配置回复');
  const id = integer(f[1], 0, 0xffffffff), revision = integer(f[3], 0, 0xffffffff);
  const mux = f.slice(4).map(value => integer(value, 0, 8));
  if (!expectedMask(mux)) throw new Error('无效配置回复');
  return { id, status: f[2], revision, mux };
}

export function configCommand(id, mux) {
  // 发送前也验证一次，但设备端仍独立验证；浏览器不是设备唯一可能的命令来源。
  integer(String(id), 1, 0xffffffff);
  if (!Array.isArray(mux) || mux.length !== 4 || mux.some(value => !Number.isInteger(value) || value < 0 || value > 8)) throw new Error('请选择有效的硬件输入');
  if (!expectedMask(mux)) throw new Error('至少开启一个测量位置');
  return `CFG,${id},${mux.join(',')}\n`;
}

/* 一次串口 read 可能收到半行或多行；buffer 保存未完成的尾巴，换行才交给解析器。 */
export class FrameDecoder {
  constructor(onFrame, onError = () => {}, onControl = () => {}) {
    this.onFrame = onFrame; this.onError = onError; this.onControl = onControl;
    this.decoder = new TextDecoder(); this.buffer = ''; this.dropping = false;
  }
  push(bytes) {
    const text = typeof bytes === 'string' ? bytes : this.decoder.decode(bytes, { stream: true });
    for (const char of text) {
      if (char === '\n') {
        if (!this.dropping && this.buffer.trim()) {
          try {
            if (this.buffer.startsWith('ACK,')) this.onControl(parseAck(this.buffer));
            else this.onFrame(parseFrame(this.buffer));
          } catch (error) { this.onError(error); }
        }
        this.buffer = ''; this.dropping = false;
      } else if (!this.dropping) {
        this.buffer += char;
        if (this.buffer.length > 512) {
          // 超长坏行丢弃到下个换行，避免截断内容被误认作另一条合法数据。
          this.buffer = ''; this.dropping = true; this.onError(new Error('数据行过长，已丢弃'));
        }
      }
    }
  }
}

export function sequenceGap(previous, current) {
  // >>> 0 模拟 uint32 回绕，0xFFFFFFFF -> 0 仍是连续一帧。
  // 大幅后退按重置处理，这是序号层面的判断，不能单凭它证明硬件为何重启。
  if (previous === null) return { missing: 0, reset: false };
  const delta = (current - previous) >>> 0;
  if (delta === 1) return { missing: 0, reset: false };
  if (delta === 0) return { missing: 0, reset: false, duplicate: true };
  if (delta > 0x7fffffff) return { missing: 0, reset: true };
  return { missing: delta - 1, reset: false };
}

export function csvRow(sample) {
  // 使用这一帧自己的 MUX，而非当前下拉框，配置切换前的历史数据才不会被重命名。
  return [new Date(sample.receivedAt).toISOString(), sample.seq, sample.deviceMs,
    sample.status, sample.mask, ...sample.raw, ...sample.uv.map((value, ch) =>
      sample.mask & (1 << ch) ? value : ''), sample.skipped, sample.configRevision || 0,
      ...sampleMux(sample).map(mux => MUX_LABELS[mux])].join(',');
}
export const CSV_HEADER = 'received_at,sequence,device_ms,status,valid_mask,raw0,raw1,raw2,raw3,m1_uv,m2_uv,m3_uv,m4_uv,usb_skipped,config_revision,m1_input,m2_input,m3_input,m4_input';

export const FIXED_CSV_HEADER = 'received_at,sequence,device_ms,status,valid_mask,diff01_raw,ain2_raw,ain3_raw,diff01_uv,ain2_uv,ain3_uv,usb_skipped,config_revision,diff01_input,ain2_input,ain3_input';
export function fixedCsvRow(sample) {
  if (!isFixedMux(sampleMux(sample))) throw new Error('此记录不是固定三路接法');
  return [new Date(sample.receivedAt).toISOString(), sample.seq, sample.deviceMs,
    sample.status, sample.mask, ...sample.raw.slice(0, 3),
    ...sample.uv.slice(0, 3).map((value, ch) => sample.mask & (1 << ch) ? value : ''),
    sample.skipped, sample.configRevision || 0,
    ...DEFAULT_MUX.slice(0, 3).map(mux => MUX_LABELS[mux])].join(',');
}
