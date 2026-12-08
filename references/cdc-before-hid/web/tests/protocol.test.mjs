import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFrame, parseAck, configCommand, expectedMask, FrameDecoder, sequenceGap, csvRow, CSV_HEADER } from '../dist/protocol.js';

const frame = 'ADS1115,1,42,5000,0,15,10000,20000,-1,-32768,1250000,2500000,-125,-4096000,3';
test('decode firmware v1 field order, signed codes and integer microvolts', () => {
  const sample = parseFrame(frame);
  assert.equal(sample.seq, 42); assert.equal(sample.deviceMs, 5000);
  assert.deepEqual(sample.volts, [1.25, 2.5, -.000125, -4.096]);
  assert.equal(sample.skipped, 3);
});
test('invalid channels never display retained old measurements', () => {
  const sample = parseFrame(frame.replace(',0,15,', ',1,1,'));
  assert.deepEqual(sample.volts, [1.25, null, null, null]);
  const columns = csvRow({ ...sample, receivedAt: 0 }).split(',');
  assert.deepEqual(columns.slice(9, 13), ['1250000', '', '', '']);
});
test('stream handles one-byte fragments, CRLF, joined frames and empty lines', () => {
  const samples = [], errors = [];
  const decoder = new FrameDecoder(s => samples.push(s), e => errors.push(e));
  for (const byte of new TextEncoder().encode(frame + '\r\n')) decoder.push(new Uint8Array([byte]));
  decoder.push('\n' + frame + '\n' + frame + '\r\n');
  assert.equal(samples.length, 3); assert.equal(errors.length, 0);
});
test('overlong and malformed input is bounded; parser recovers at next newline', () => {
  const samples = [], errors = [];
  const decoder = new FrameDecoder(s => samples.push(s), e => errors.push(e));
  decoder.push('X'.repeat(100000) + '\nBAD\n' + frame + '\n');
  assert.equal(errors.length, 2); assert.equal(samples.length, 1); assert.equal(decoder.buffer, '');
});
test('reject bad versions, partial frames, floats, overflow and invalid masks', () => {
  for (const bad of [frame.replace('ADS1115,1,', 'ADS1115,2,'), frame + ',0', frame.replace(',42,', ',42.5,'), frame.replace(',15,', ',16,'), frame.replace(',10000,', ',32768,'), frame.replace(',42,', ',4294967296,')]) assert.throws(() => parseFrame(bad));
});
test('sequence gaps distinguish missing packets, wraparound, duplicate and reset', () => {
  assert.deepEqual(sequenceGap(null, 90), { missing: 0, reset: false });
  assert.deepEqual(sequenceGap(10, 14), { missing: 3, reset: false });
  assert.deepEqual(sequenceGap(0xffffffff, 0), { missing: 0, reset: false });
  assert.equal(sequenceGap(100, 0).reset, true); assert.equal(sequenceGap(10, 10).duplicate, true);
});

const differential = frame.replace('ADS1115,1,', 'ADS1115,2,').replace(',0,15,', ',0,5,') + ',7,0,8,3,8';
test('v2 tracks per-sample inputs, signed differential values and disabled slots', () => {
  const sample = parseFrame(differential);
  assert.equal(sample.version, 2); assert.equal(sample.configRevision, 7);
  assert.deepEqual(sample.mux, [0, 8, 3, 8]);
  assert.deepEqual(sample.volts, [1.25, null, -.000125, null]);
  assert.equal(expectedMask(sample.mux), 5);
  const row = csvRow({ ...sample, receivedAt: 0 }).split(',');
  assert.equal(row.length, CSV_HEADER.split(',').length);
  assert.deepEqual(row.slice(14), ['7', 'AIN0−AIN1', '关闭', 'AIN2−AIN3', '关闭']);
  assert.deepEqual(csvRow({ ...parseFrame(frame), receivedAt: 0, mux: undefined }).split(',').slice(15), ['AIN0−GND', 'AIN1−GND', 'AIN2−GND', 'AIN3−GND']);
});
test('commands only allow native MUX values, four slots and at least one enabled', () => {
  assert.equal(configCommand(3, [0, 1, 2, 3]), 'CFG,3,0,1,2,3\n');
  assert.equal(configCommand(4, [8, 8, 7, 8]), 'CFG,4,8,8,7,8\n');
  for (const mux of [[8, 8, 8, 8], [0, 1, 2, 9], [0, 1], [0, 1, 2, 3.5]]) assert.throws(() => configCommand(1, mux));
  assert.throws(() => configCommand(0, [4, 5, 6, 7]));
  for (const bad of [differential.replace(',0,5,', ',0,15,'), differential.replace(',7,0,8,3,8', ',7,0,8,9,8'), differential.replace(',7,0,8,3,8', ',7,8,8,8,8')]) assert.throws(() => parseFrame(bad));
});
test('fragmented ACK replies and telemetry share one stream without counting ACK as invalid', () => {
  const samples = [], acks = [], errors = [];
  const decoder = new FrameDecoder(s => samples.push(s), e => errors.push(e), a => acks.push(a));
  for (const byte of new TextEncoder().encode('ACK,3,OK,7,0,8,3,8\r\n' + differential + '\nACK,4,ERR_RANGE,7,0,8,3,8\n')) decoder.push(new Uint8Array([byte]));
  assert.equal(samples.length, 1); assert.equal(errors.length, 0); assert.equal(acks.length, 2);
  assert.deepEqual(acks[0], { id: 3, status: 'OK', revision: 7, mux: [0, 8, 3, 8] });
  assert.equal(acks[1].status, 'ERR_RANGE');
  assert.throws(() => parseAck('ACK,1,UNKNOWN,0,4,5,6,7'));
  assert.throws(() => parseAck('ACK,1,OK,0,8,8,8,8'));
});
