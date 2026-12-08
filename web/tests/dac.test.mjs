import test from 'node:test';
import assert from 'node:assert/strict';
import { voltsToCode, codeToVolts, parseDacAck } from '../dist/dac-protocol.js';
import { HID, parseHidReport, controlReport } from '../dist/hid-protocol.js';

test('DAC voltage codes use 65536, round correctly and reject unsafe input', () => {
  for (const [volts,code] of [[0,0],[0.625,16384],[1.25,32768],[1.875,49152],[2.5,65535]]) {
    assert.equal(voltsToCode(String(volts)),code);
    assert.ok(Math.abs(codeToVolts(code)-volts)<=2.5/65536);
  }
  for (const value of ['', ' ', '-0.001','2.50001','NaN','Infinity','1V']) assert.throws(()=>voltsToCode(value));
  assert.throws(()=>voltsToCode(1,0));
});
test('DAC ACKs have distinct type, request identity and uncertainty', () => {
  assert.deepEqual(parseDacAck('DAC,23,OK,32768,2500000,1\r\n'),
    {kind:'dac',id:23,status:'OK',code:32768,referenceUv:2500000,known:true});
  const text='DAC,4294967295,ERR_TIMEOUT,32768,2500000,0\r\n';
  const bytes=controlReport(HID.start,123),payload=new TextEncoder().encode(text);
  bytes[0]=HID.ack;bytes[2]=payload.length;bytes.set(payload,3);
  assert.equal(parseHidReport(bytes).ack.known,false);
  assert.equal(parseHidReport(bytes).ack.id,4294967295);
  for (const bad of ['DAC,1,OK,65536,2500000,1','DAC,1,OK,1,2500000,2',
    'DAC,1,OK,1,0,1','DAC,1,YES,1,2500000,1','DAC,-1,OK,1,2500000,1',
    'DAC,4294967296,OK,1,2500000,1','DAC,1,OK,1,2500000,1,extra']) assert.throws(()=>parseDacAck(bad));
});
