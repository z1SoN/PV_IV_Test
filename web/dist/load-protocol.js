export function parseLoadAck(text) {
  // The legacy wire field "enabled" now tracks a DAC scan session, never the board's EN pin.
  const f = text.trim().split(',');
  if (f.length !== 8 || f[0] !== 'LOAD' ||
      !/^(OK|ERR_FORMAT|ERR_RANGE|ERR_NOT_READY|ERR_BUSY|ERR_NOT_ARMED|ERR_ADC|ERR_SPI|ERR_PROTECT)$/.test(f[2]) ||
      ![1,3,4,5,6,7].every(i => /^\d+$/.test(f[i]))) throw new Error('负载回复格式错误');
  const [id, enabled, code, deviceMs, known, reason] = [1,3,4,5,6,7].map(i => Number(f[i]));
  if (id > 0xffffffff || enabled > 1 || code > 65535 || deviceMs > 0xffffffff ||
      known > 1 || reason > 8) throw new Error('负载回复字段越界');
  return {kind:'load',id,status:f[2],enabled:enabled===1,code,deviceMs,known:known===1,reason};
}
export const LOAD_ERRORS = Object.freeze({ERR_FORMAT:'命令格式不匹配，请更新固件',
  ERR_RANGE:'参数超出当前允许范围',ERR_NOT_READY:'负载控制未就绪，请检查固件和供电',
  ERR_BUSY:'DAC 扫描会话已在运行',ERR_NOT_ARMED:'DAC 扫描会话已结束，可能控制超时或断连',
  ERR_ADC:'ADC 采样未就绪，拒绝开始扫描',ERR_SPI:'SPI 失败，已终止 DAC 扫描会话',ERR_PROTECT:'已触发电流、电压或功率保护'});
export const LOAD_REASONS=Object.freeze({6:'电流超过退出限值',7:'输入功率超过退出限值',8:'输入电压超过退出限值'});
export const MAX_LOAD_POWER_MW = 5000;

export function parseLimitAck(text) {
  const f=text.trim().split(',');
  if(f.length!==6||f[0]!=='LIMIT'||!/^(OK|ERR_FORMAT|ERR_RANGE|ERR_BUSY)$/.test(f[2])||
    ![1,3,4,5].every(i=>/^\d+$/.test(f[i])))throw new Error('保护限值回复格式错误');
  const [id,maxCurrentMa,maxPowerMw,maxVoltageMv]=[1,3,4,5].map(i=>Number(f[i]));
  if(id>0xffffffff||maxCurrentMa<1||maxCurrentMa>1000||maxPowerMw<1||maxPowerMw>MAX_LOAD_POWER_MW||maxVoltageMv<100||maxVoltageMv>12000)throw new Error('保护限值回复越界');
  return{kind:'limit',id,status:f[2],maxCurrentMa,maxPowerMw,maxVoltageMv};
}
