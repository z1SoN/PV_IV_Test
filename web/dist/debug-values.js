import { isFixedMux } from './protocol.js';

// Board wiring: R17 = 0.1 ohm, AIN2 divider = 3k / 1k. Preserve signed readings.
export function debugValues(sample) {
  const valid = sample?.status === 0 && isFixedMux(sample?.mux);
  const volts = [0, 1, 2].map(i => valid && (sample.mask & (1 << i)) &&
    Number.isFinite(sample.uv?.[i]) ? sample.uv[i] / 1e6 : null);
  const current = volts[0] === null ? null : volts[0] / 0.1;
  const voltage = volts[1] === null ? null : volts[1] * 4;
  return { volts, current, voltage, power: current === null || voltage === null ? null : current * voltage };
}
