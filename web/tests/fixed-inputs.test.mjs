import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CHANNELS, DEFAULT_MUX, isFixedMux, expectedMask, fixedCsvRow, FIXED_CSV_HEADER, parseAck, parseFrame } from '../dist/protocol.js';
import { parseHidReport, HID } from '../dist/hid-protocol.js';

test('fixed hardware map is one native differential plus two single-ended results', () => {
  assert.deepEqual(CHANNELS, ['AIN0−AIN1', 'AIN2', 'AIN3']);
  assert.deepEqual(DEFAULT_MUX, [0, 6, 7, 8]);
  assert.equal(expectedMask(DEFAULT_MUX), 7);
  assert.ok(isFixedMux([0, 6, 7, 8]));
  assert.ok(!isFixedMux([4, 5, 6, 7]));
  assert.throws(() => { DEFAULT_MUX[0] = 4; });
});

test('signed differential data and reserved slot are interpreted and exported correctly', () => {
  const bytes = new Uint8Array(HID.size), view = new DataView(bytes.buffer);
  bytes[0] = HID.sample; bytes[1] = HID.version; bytes[3] = 7;
  bytes.set(DEFAULT_MUX, 20);
  for (const [i, raw] of [-8192, 8192, 16000, 0].entries()) {
    view.setInt16(24 + i * 2, raw, true); view.setInt32(32 + i * 4, raw * 125, true);
  }
  const sample = { ...parseHidReport(bytes).sample, receivedAt: 0 };
  assert.deepEqual(sample.volts, [-1.024, 1.024, 2, null]);
  const header = FIXED_CSV_HEADER.split(','), row = fixedCsvRow(sample).split(',');
  assert.equal(row.length, header.length);
  assert.deepEqual(row.slice(5, 11), ['-8192','8192','16000','-1024000','1024000','2000000']);
  assert.deepEqual(row.slice(-3), ['AIN0−AIN1','AIN2−GND','AIN3−GND']);
  assert.ok(!header.includes('raw3'));
  assert.deepEqual(parseAck('ACK,2,ERR_FIXED,0,0,6,7,8').mux, DEFAULT_MUX);
  assert.throws(() => fixedCsvRow({ ...sample, mux: [4,5,6,7] }));
});

test('legacy records retain their original input mapping', () => {
  const old = parseFrame('ADS1115,1,1,1,0,15,1,2,3,4,125,250,375,500,0');
  assert.deepEqual(old.mux, [4,5,6,7]);
});

test('current web interface has three result columns and no input-changing controls', async () => {
  const html = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('固定测量接法'));
  assert.ok(html.includes('AIN0 (+) − AIN1 (−)'));
  assert.ok(html.includes('id="column2"'));
  assert.ok(!html.includes('id="column3"'));
  assert.ok(!html.includes('id="applyConfig"'));
  assert.ok(!html.includes('id="defaultConfig"'));
});

test('debug and load sweep have distinct views and share the workspace entry', async () => {
  const root = new URL('../dist/', import.meta.url);
  const [monitor, scan, app] = await Promise.all(['index.html', 'scan.html', 'debug-page.js'].map(name => readFile(new URL(name, root), 'utf8')));
  assert.ok(monitor.includes('src="./workspace.js"'));
  assert.ok(monitor.includes('href="./scan.html"'));
  assert.ok(!monitor.includes('id="pvStart"'));
  assert.ok(scan.includes('src="./workspace.js"'));
  assert.ok(!scan.includes('src="./app.js"'));
  assert.ok(scan.includes('id="pvStart"'));
  assert.ok(!scan.includes('id="channelCards"'));
  assert.ok(!app.includes("import './pv-demo.js'"));
  assert.ok(!monitor.includes('monitor-history.html'));
  assert.ok(monitor.includes('id="trendChart"'));
});
