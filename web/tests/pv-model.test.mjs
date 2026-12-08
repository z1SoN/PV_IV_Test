import test from 'node:test';
import assert from 'node:assert/strict';
import { PV_DEMO, panelCurrent, operatingPoint, scanTargets, averageReadings,
  maximumPowerPoint, previewPoints, runDemoScan, demoCsv } from '../dist/pv-model.js';

test('PV sweep traverses near open to near short with increasing DAC and a power maximum between them', () => {
  const points = previewPoints();
  assert.equal(points.length, 41);
  assert.ok(points[0].voltage > PV_DEMO.voc * 0.99);
  assert.ok(points[0].current < PV_DEMO.isc * 0.02);
  assert.ok(points.at(-1).voltage < PV_DEMO.voc * 0.01);
  assert.ok(points.at(-1).current > PV_DEMO.isc * 0.99);
  for (let n = 1; n < points.length; n++) {
    assert.ok(points[n].dacCode > points[n - 1].dacCode);
    assert.ok(points[n].voltage < points[n - 1].voltage);
    assert.ok(points[n].current > points[n - 1].current);
  }
  for (const point of points) {
    assert.ok(Math.abs(panelCurrent(point.voltage) - point.current) < 1e-10);
    assert.ok(point.dacCode >= 0 && point.dacCode <= 65535);
  }
  const mpp = maximumPowerPoint(points);
  assert.ok(mpp.index > 0 && mpp.index < points.length - 1);
  assert.ok(mpp.power > 2.5 && mpp.power < 4);
  assert.equal(maximumPowerPoint([]), null);
  assert.ok(operatingPoint(65535).voltage < 1e-10);
});

test('power is the average of paired sample products, not product of separate averages', () => {
  const result = averageReadings([{ voltage: 2, current: 1 }, { voltage: 4, current: 3 }]);
  assert.equal(result.voltage, 3); assert.equal(result.current, 2);
  assert.equal(result.power, 7); assert.equal(result.sampleCount, 2);
  assert.notEqual(result.power, result.voltage * result.current);
  assert.throws(() => averageReadings([]));
  assert.throws(() => averageReadings([{ voltage: NaN, current: 0 }]));
});

test('each point waits for setting and settling, then completes its sampling window before recording', async () => {
  const profile = { ...PV_DEMO, pointCount: 3, sampleCount: 2 };
  const events = [], waits = [];
  const points = await runDemoScan({ profile, wait: async ms => { waits.push(ms); },
    onUpdate: event => events.push(event) });
  assert.equal(points.length, 3);
  assert.equal(events.at(-1).phase, 'complete');
  for (let n = 0; n < 3; n++) {
    const phases = events.filter(event => event.target?.index === n);
    assert.deepEqual(phases.map(event => event.phase), ['setting', 'settling', 'averaging', 'averaging', 'averaging', 'recorded']);
    assert.deepEqual(phases.map(event => event.points.length), [n, n, n, n, n, n + 1]);
    assert.equal(points[n].sampleCount, 2);
    assert.ok(Number.isFinite(points[n].power));
    assert.deepEqual(waits.slice(n * 4, n * 4 + 4), [profile.commandMs, profile.settleMs, profile.sampleIntervalMs, profile.sampleIntervalMs]);
  }
  const csv = demoCsv(points, profile, true).trim().split('\r\n');
  assert.equal(csv.length, 4);
  assert.ok(csv[1].startsWith('DEMO_SIMULATED,true,1,near_open_circuit,'));
  assert.ok(csv[3].includes('near_short_circuit'));
  assert.equal(csv[0].replace('\uFEFF', '').split(',').length, csv[1].split(',').length);
  assert.ok(demoCsv(points.slice(0, 1), profile, false).includes('DEMO_SIMULATED,false,'));
});

test('stop during an averaging window does not commit a partial point or report completion', async () => {
  const controller = new AbortController(), events = [];
  await assert.rejects(runDemoScan({ signal: controller.signal, wait: async () => {},
    onUpdate: event => {
      events.push(event);
      if (event.phase === 'averaging' && event.collected === 2) controller.abort();
    } }), { name: 'AbortError' });
  assert.ok(events.every(event => event.points.length === 0));
  assert.ok(!events.some(event => event.phase === 'recorded' || event.phase === 'complete'));
  assert.equal(scanTargets().length, PV_DEMO.pointCount);
});
