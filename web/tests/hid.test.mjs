import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { HID, commandReport, controlReport, parseHidReport } from '../dist/hid-protocol.js';
import { HidConnection } from '../dist/hid-transport.js';

const golden = new Uint8Array(await readFile(new URL('./fixtures/hid-sample.bin', import.meta.url)));
const token = 0x12345678;

test('C encoded binary report decodes signed values, little endian, mux, errors and invalid slots', () => {
  const { sample, kind, token: received } = parseHidReport(golden);
  assert.equal(kind, 'sample'); assert.equal(received, token);
  assert.deepEqual(sample, { version: 2, transport: 'hid', seq: 0x89abcdef, deviceMs: 2500,
    skipped: 7, configRevision: 0x1234, status: 3, mask: 13, mux: [0, 8, 3, 7],
    raw: [-32768, -1, 8192, 32767], uv: [-4096000, -125, 1024000, 4095875],
    volts: [-4.096, null, 1.024, 4.095875] });
  // DataView 可能指向较大缓冲的一部分，不能误从 backing buffer 的起点解析。
  const padded = new Uint8Array(80); padded.set(golden, 7);
  assert.deepEqual(parseHidReport(new DataView(padded.buffer, 7, 64)).sample, sample);
});

test('fresh native C encoder output agrees byte-for-byte with the saved teaching fixture', async t => {
  let fresh;
  try { fresh = await readFile(new URL('../../build/hid-tests/golden-report.bin', import.meta.url)); }
  catch (error) { if (error.code === 'ENOENT') { t.skip('Run tests/run_hid.ps1 for live C/JS comparison'); return; } throw error; }
  assert.deepEqual(new Uint8Array(fresh), golden);
});

test('reject truncated/oversize/version/type/status/mask/mux/voltage/reserved malformed reports', () => {
  assert.throws(() => parseHidReport(golden.slice(0, 63)));
  assert.throws(() => parseHidReport(new Uint8Array(65)));
  for (const [offset, value] of [[0,99],[1,2],[2,4],[3,16],[3,15],[20,9],[48,1]]) {
    const broken = golden.slice(); broken[offset] = value; assert.throws(() => parseHidReport(broken));
  }
  const broken = golden.slice(); new DataView(broken.buffer).setInt32(32, 7000000, true);
  assert.throws(() => parseHidReport(broken));
});

test('Output command is one complete padded report with isolated session token', () => {
  const text = 'CFG,4294967295,3,8,8,8\n', bytes = commandReport(text, token);
  assert.equal(bytes.length, 64); assert.deepEqual([...bytes.slice(0,3)], [3,1,text.length]);
  assert.equal(new TextDecoder().decode(bytes.slice(3,3+text.length)), text);
  assert.equal(new DataView(bytes.buffer).getUint32(60,true), token);
  assert.ok(bytes.slice(3+text.length,60).every(b => !b));
  for (const bad of ['GET,1', '中\n', 'A'.repeat(58)+'\n', 'GET,1\nGET,2\n']) assert.throws(() => commandReport(bad,token));
  for (const bad of [0,-1,0x100000000,NaN]) assert.throws(() => controlReport(HID.start,bad));
});

function ackReport(text) {
  const bytes = controlReport(HID.start, token), payload = new TextEncoder().encode(text);
  bytes[0] = HID.ack; bytes[2] = payload.length; bytes.set(payload,3); return bytes;
}
test('ACK report preserves request correlation; reject oversized and malformed replies', () => {
  assert.deepEqual(parseHidReport(ackReport('ACK,3,OK,9,3,8,8,8\r\n')).ack,
    { id:3,status:'OK',revision:9,mux:[3,8,8,8] });
  assert.throws(() => parseHidReport(ackReport('ACK,3,OK,9,8,8,8,8\n')));
  const bad=ackReport('ACK,3,OK,9,3,8,8,8\n'); bad[2]=58; assert.throws(() => parseHidReport(bad));
});

class FakeDevice extends EventTarget {
  constructor() { super(); this.opened=true; this.sent=[]; this.closed=0; this.writeHook=null; }
  async sendReport(id, data) { assert.equal(id,0); this.sent.push(data.slice()); await this.writeHook?.(data); }
  async close() { this.opened=false; this.closed++; }
  input(bytes, reportId=0) {
    const event = new Event('inputreport');
    Object.assign(event, { device:this, reportId, data:new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) });
    this.dispatchEvent(event);
  }
}
function harness() {
  const device=new FakeDevice(), hid=new EventTarget(), samples=[], acks=[], errors=[], disconnects=[];
  const link=new HidConnection(device,hid,{
    onSample:s=>samples.push(s),onAck:a=>acks.push(a),onInvalid:e=>errors.push(e),onDisconnect:e=>disconnects.push(e)
  },token);
  return { device,hid,samples,acks,errors,disconnects,link };
}

test('install listener before START; filter old session reports, route sample/ACK and detach on close', async () => {
  const h=harness(); h.device.writeHook = data => { if(data[0]===HID.start) h.device.input(golden); };
  try {
    await h.link.start(); assert.equal(h.samples.length,1);
    const old=golden.slice(); new DataView(old.buffer).setUint32(60,token-1,true); h.device.input(old);
    assert.equal(h.samples.length,1);
    h.device.input(ackReport('ACK,1,OK,0,4,5,6,7\n')); assert.equal(h.acks.length,1);
    h.device.input(golden,1); assert.equal(h.errors.length,1);
    await h.link.sendCommand('GET,1\n'); assert.equal(h.device.sent.at(-1)[0], HID.command);
  } finally { await h.link.close(); }
  assert.equal(h.device.sent.at(-1)[0],HID.stop); assert.equal(h.device.closed,1);
  await h.link.close(); assert.equal(h.device.closed,1);
  h.device.input(golden); assert.equal(h.samples.length,1);
  await assert.rejects(h.link.sendCommand('GET,2\n'));
});

test('serialize pending writes and handle physical unplug once', async () => {
  const h=harness(); let release;
  try {
    await h.link.start();
    h.device.writeHook = data => data[0]===HID.command && !release ? new Promise(resolve=>{release=resolve;}) : undefined;
    const first=h.link.sendCommand('GET,1\n'), second=h.link.sendCommand('GET,2\n');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(h.device.sent.length,2); release(); await first; await second;
    assert.equal(h.device.sent.length,3);
    const unplug=new Event('disconnect'); Object.assign(unplug,{device:h.device});
    h.hid.dispatchEvent(unplug); h.hid.dispatchEvent(unplug);
    assert.equal(h.disconnects.length,1);
  } finally { await h.link.close(); }
});

test('START failure cleans up; disconnect during START cannot leave a heartbeat timer running', async () => {
  const h=harness(); h.device.writeHook = () => { throw new Error('start failed'); };
  await assert.rejects(h.link.start(),/start failed/); await h.link.close(); assert.equal(h.device.closed,1);
  const k=harness(); k.device.writeHook = data => { if(data[0]===HID.start) k.link.failed(new Error('unplug')); };
  await assert.rejects(k.link.start(),/启动时断开/); assert.equal(k.link.timer,null); await k.link.close();
});
