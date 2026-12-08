export function parseEnAck(text) {
  const f = text.trim().split(',');
  if (f.length !== 6 || f[0] !== 'EN' ||
      !/^(OK|ERR_FORMAT|ERR_RANGE|ERR_NOT_READY|ERR_BUSY|ERR_GPIO)$/.test(f[2]) ||
      ![1, 3, 4, 5].every(i => /^\d+$/.test(f[i]))) throw new Error('EN 回复格式错误');
  const [id, level, pin, known] = [1, 3, 4, 5].map(i => Number(f[i]));
  if (id > 0xffffffff || level > 1 || pin > 1 || known > 1) throw new Error('EN 回复字段越界');
  return { kind: 'en', id, status: f[2], level, pin, known: known === 1 };
}
