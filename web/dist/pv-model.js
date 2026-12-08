// Illustrative PV source + constant-current load. This is not a calibrated
// panel model, an ADS1115 conversion, or a hardware DAC command generator.
export const PV_DEMO = Object.freeze({
  voc: 6.5, isc: 0.62, knee: 10, shunt: 0.04,
  dacFullScale: 2.5, loadFullScale: 0.75,
  pointCount: 41, commandMs: 60, settleMs: 160,
  sampleCount: 8, sampleIntervalMs: 25, timeConstantMs: 30
});

export function panelCurrent(voltage, profile = PV_DEMO) {
  const x = Math.min(1, Math.max(0, voltage / profile.voc));
  return profile.isc * (1 - (1 - profile.shunt) * x ** profile.knee - profile.shunt * x);
}

export function operatingPoint(dacCode, profile = PV_DEMO) {
  const demand = dacCode / 65535 * profile.loadFullScale;
  const current = Math.min(profile.isc, Math.max(0, demand));
  let low = 0, high = profile.voc;
  for (let n = 0; n < 48; n++) {
    const middle = (low + high) / 2;
    if (panelCurrent(middle, profile) > current) low = middle;
    else high = middle;
  }
  return { voltage: (low + high) / 2, current };
}

export function scanTargets(profile = PV_DEMO) {
  // Space the desired operating voltages evenly; the resulting DAC steps are
  // intentionally nonuniform, giving the nearly flat I–V region enough points.
  // This scheduling uses knowledge of this demo model, not a hardware algorithm.
  return Array.from({ length: profile.pointCount }, (_, index) => {
    const voltage = profile.voc * (0.999 - 0.994 * index / (profile.pointCount - 1));
    const dacCode = Math.round(panelCurrent(voltage, profile) / profile.loadFullScale * 65535);
    return { index, dacCode, dacVolts: dacCode / 65535 * profile.dacFullScale,
      ...operatingPoint(dacCode, profile) };
  });
}

export function averageReadings(readings) {
  if (!readings.length || readings.some(s => !Number.isFinite(s.voltage) || !Number.isFinite(s.current))) {
    throw new Error('需要有效的电压、电流样本');
  }
  const mean = key => readings.reduce((sum, s) => sum + s[key], 0) / readings.length;
  return { voltage: mean('voltage'), current: mean('current'),
    // Average instantaneous power, preserving correlation between V and I.
    power: readings.reduce((sum, s) => sum + s.voltage * s.current, 0) / readings.length,
    sampleCount: readings.length };
}

export function maximumPowerPoint(points) {
  return points.reduce((best, point) => !best || point.power > best.power ? point : best, null);
}

function simulatedReading(target, previous, sampleIndex, profile) {
  const elapsed = profile.settleMs + (sampleIndex + 1) * profile.sampleIntervalMs;
  const remainder = Math.exp(-elapsed / profile.timeConstantMs);
  // Deterministic small ripple makes repeat sampling visible and reproducible.
  const phase = (target.index + 1) * 2.399 + sampleIndex * 1.71;
  return {
    voltage: Math.max(0, target.voltage + (previous.voltage - target.voltage) * remainder + 0.006 * Math.sin(phase)),
    current: Math.max(0, target.current + (previous.current - target.current) * remainder + 0.0007 * Math.cos(phase * 1.3))
  };
}

export function previewPoints(profile = PV_DEMO) {
  return scanTargets(profile).map(target => ({ ...target,
    power: target.voltage * target.current, sampleCount: 0 }));
}

function aborted(signal) {
  if (signal?.aborted) throw new DOMException('演示已停止', 'AbortError');
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('演示已停止', 'AbortError')); return; }
    const stop = () => { clearTimeout(timer); reject(new DOMException('演示已停止', 'AbortError')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

export async function runDemoScan({ signal, onUpdate = () => {}, wait = sleep, profile = PV_DEMO } = {}) {
  const points = [];
  let previous = { voltage: profile.voc, current: 0 };
  const emit = (phase, target, collected = 0) => {
    aborted(signal);
    onUpdate({ phase, target, collected, points: [...points] });
  };
  for (const target of scanTargets(profile)) {
    emit('setting', target);
    await wait(profile.commandMs, signal);
    emit('settling', target);
    await wait(profile.settleMs, signal);
    const readings = [];
    emit('averaging', target);
    for (let n = 0; n < profile.sampleCount; n++) {
      await wait(profile.sampleIntervalMs, signal);
      aborted(signal);
      readings.push(simulatedReading(target, previous, n, profile));
      emit('averaging', target, readings.length);
    }
    // Only a complete averaging window becomes an accepted sweep point.
    points.push({ ...target, ...averageReadings(readings) });
    previous = target;
    emit('recorded', target, readings.length);
  }
  emit('complete', null);
  return points;
}

export function demoCsv(points, profile = PV_DEMO, complete = false) {
  const header = 'source,scan_complete,point,boundary,dac_code,dac_v,voltage_v,current_a,power_w,samples,settle_ms,sample_interval_ms';
  const rows = points.map(point => [
    'DEMO_SIMULATED', complete, point.index + 1,
    point.index === 0 ? 'near_open_circuit' : point.index === profile.pointCount - 1 ? 'near_short_circuit' : '',
    point.dacCode, point.dacVolts.toFixed(6), point.voltage.toFixed(6), point.current.toFixed(6),
    point.power.toFixed(6), point.sampleCount, profile.settleMs, profile.sampleIntervalMs
  ].join(','));
  return '\uFEFF' + [header, ...rows].join('\r\n') + '\r\n';
}
