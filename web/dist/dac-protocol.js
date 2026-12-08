// 与 measurement_control.c 对照：码值是设置，电压按标称基准推算，不是回读。
export const DAC_REFERENCE_UV = 2500000;
export function voltsToCode(text, referenceUv = DAC_REFERENCE_UV) {
  const value = typeof text === 'string' && text.trim() === '' ? NaN : Number(text);
  if (!Number.isFinite(value) || value < 0 || value * 1e6 > referenceUv ||
      !Number.isInteger(referenceUv) || referenceUv <= 0 || referenceUv > 5500000) {
    throw new Error(`请输入 0～${referenceUv / 1e6} V 之间的电压`);
  }
  return Math.min(65535, Math.round(value * 1e6 * 65536 / referenceUv));
}
export function codeToVolts(code, referenceUv = DAC_REFERENCE_UV) {
  return code * referenceUv / 65536 / 1e6;
}
export function parseDacAck(text) {
  const fields = text.trim().split(',');
  if (fields.length !== 6 || fields[0] !== 'DAC' ||
      !/^(OK|ERR_FORMAT|ERR_RANGE|ERR_NOT_READY|ERR_BUSY|ERR_TIMEOUT|ERR_SPI|ERR_LOAD_BUSY)$/.test(fields[2]) ||
      ![fields[1], fields[3], fields[4], fields[5]].every(v => /^\d+$/.test(v))) {
    throw new Error('DAC 回复格式错误');
  }
  const [id, code, referenceUv, known] = [fields[1], fields[3], fields[4], fields[5]].map(Number);
  if (!Number.isInteger(id) || id < 0 || id > 0xffffffff || code > 65535 ||
      referenceUv !== DAC_REFERENCE_UV || known > 1) throw new Error('DAC 回复字段越界');
  return { kind: 'dac', id, status: fields[2], code, referenceUv, known: known === 1 };
}
