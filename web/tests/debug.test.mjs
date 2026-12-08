import test from 'node:test';
import assert from 'node:assert/strict';
import { debugValues } from '../dist/debug-values.js';
import { parseEnAck } from '../dist/en-protocol.js';
import { DebugConnection } from '../dist/debug-connection.js';

test('board conversions preserve polarity, use both channels for power, and reject invalid data', () => {
  const sample = { status: 0, mask: 7, mux: [0,6,7,8], uv: [10000,500000,1234567,0] };
  const values = debugValues(sample);
  assert.deepEqual(values.volts, [.01,.5,1.234567]); assert.equal(values.voltage, 2);
  assert.ok(Math.abs(values.current - .1) < 1e-12); assert.ok(Math.abs(values.power - .2) < 1e-12);
  assert.ok(Math.abs(debugValues({ ...sample, uv: [-10000,500000,1234567,0] }).power + .2) < 1e-12);
  const partial = debugValues({ ...sample, mask: 6 });
  assert.equal(partial.current, null); assert.equal(partial.power, null); assert.equal(partial.voltage, 2);
  for (const bad of [null, { ...sample, status: 1 }, { ...sample, mux: [4,5,6,7] }]) {
    assert.deepEqual(debugValues(bad), { volts: [null,null,null], current: null, voltage: null, power: null });
  }
});
test('EN replies distinguish output latch, pad level, and known state', () => {
  assert.deepEqual(parseEnAck('EN,3,OK,0,1,1\r\n'), { kind:'en',id:3,status:'OK',level:0,pin:1,known:true });
  for (const invalid of ['EN,1,OK,2,0,1','EN,1,OK,0,2,1','EN,1,OK,0,0,2','EN,4294967296,OK,0,0,1', 'EN,1,OK,0,1'])
    assert.throws(() => parseEnAck(invalid));
});
class Device extends EventTarget {
  opened = true; reports = [];
  async sendReport(id, bytes) { this.reports.push(bytes); }
  async close() { this.opened = false; }
  ack(text, token) {
    const bytes = new Uint8Array(64), encoded = new TextEncoder().encode(text);
    bytes[0] = 2; bytes[1] = 1; bytes[2] = encoded.length; bytes.set(encoded, 3);
    new DataView(bytes.buffer).setUint32(60, token, true);
    const event = new Event('inputreport');
    Object.assign(event, { device:this,reportId:0,data:new DataView(bytes.buffer) }); this.dispatchEvent(event);
  }
}
function fixture(timeout = 60) {
  const device = new Device(), hid = new EventTarget(), disconnected = [];
  const connection = new DebugConnection(device,hid,{onSample(){},onLog(){},onInvalid(){},onDisconnect:e=>disconnected.push(e)},timeout);
  return { device,hid,connection,disconnected };
}
test('debug connects without setting outputs; ignores wrong token, ID, kind and late replies', async () => {
  const {device,connection:c} = fixture();
  try {
    await c.start(); assert.deepEqual(device.reports.map(b=>b[0]),[0x10]);
    let done = false;
    const request = c.request('en').then(ack=>{done=true;return ack;});
    device.ack('EN,1,OK,1,1,1',c.transport.token ^ 1);
    device.ack('EN,2,OK,1,1,1',c.transport.token);
    device.ack('DAC,1,OK,0,2500000,1',c.transport.token);
    await Promise.resolve(); assert.equal(done,false);
    device.ack('EN,1,OK,0,0,1',c.transport.token);
    assert.equal((await request).level,0);
    const expired = assert.rejects(c.request('en',1), /未收到 EN 确认/); await expired;
    device.ack('EN,2,OK,1,1,1',c.transport.token);
    const current = c.request('en');
    device.ack('EN,3,OK,0,0,1',c.transport.token);
    assert.equal((await current).level,0);
  } finally { await c.close(); }
});
test('reset, disconnect and write failure reject pending commands', async () => {
  const {device,hid,connection:c,disconnected} = fixture(500);
  try {
    await c.start();
    const reset = assert.rejects(c.request('en',0), /设备复位/); c.cancel('设备复位'); await reset;
    const unplug = assert.rejects(c.request('dac'), /拔出/);
    const event = new Event('disconnect'); Object.assign(event,{device}); hid.dispatchEvent(event);
    await unplug; assert.equal(disconnected.length,1);
  } finally { await c.close(); }
  const second = fixture(500);
  try {
    await second.connection.start(); second.device.sendReport = async()=>{throw new Error('写入失败');};
    await assert.rejects(second.connection.request('en',1),/写入失败/);
    assert.equal(second.disconnected.length,1);
  } finally { await second.connection.close(); }
});
