import { debugValues } from './debug-values.js';
import { chartPalette, resizeCanvas, withAlpha } from './chart-style.js';
import { transitionContent } from './ui-motion.js';

const views = {
  adc: { labels: ['AIN0−AIN1', 'AIN2', 'AIN3'], unit: 'V' },
  voltage: { labels: ['输入电压'], unit: 'V' },
  current: { labels: ['负载电流'], unit: 'mA' },
  power: { labels: ['输入功率'], unit: 'mW' }
};
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
export function trendValues(sample, view) {
  const values = debugValues(sample);
  if (view === 'adc') return values.volts;
  const value = values[view];
  return [value == null ? null : value * (view === 'current' || view === 'power' ? 1000 : 1)];
}
export class TrendBuffer {
  points = [];
  append(sample, receivedAt, breakBefore = false) {
    if (this.points.at(-1)?.sample.seq === sample.seq) return;
    this.points.push({ sample, receivedAt, breakBefore });
    // Bound memory even when the page stays connected for hours.
    while (this.points.length > 6000 || this.points[0].receivedAt < receivedAt - 120000) this.points.shift();
  }
  clear() { this.points = []; }
}

export class RealtimeTrend {
  constructor(root) {
    this.buffer = new TrendBuffer(); this.frozen = null; this.enabled = [true,true,true];
    this.$ = id => root.querySelector('#' + id);
    this.canvas = this.$('trendChart');
    this.palette = chartPalette();
    this.colors = [this.palette.current, this.palette.power, this.palette.peak];
    this.$('trendView').addEventListener('change', () => {
      this.legend();
      this.schedule();
      transitionContent(this.$('trendLegend'));
    });
    this.$('trendWindow').addEventListener('change', () => this.schedule());
    this.$('trendPause').addEventListener('click', () => {
      this.frozen = this.frozen ? null : [...this.buffer.points];
      this.$('trendPause').textContent = this.frozen ? '继续曲线' : '暂停曲线';
      this.$('trendPause').setAttribute('aria-pressed', String(!!this.frozen)); this.schedule();
    });
    this.$('trendClear').addEventListener('click', () => this.clear());
    new ResizeObserver(() => this.schedule()).observe(this.canvas.parentElement);
    this.legend(); this.schedule();
  }
  append(sample, receivedAt, breakBefore) {
    this.buffer.append(sample, receivedAt, breakBefore);
    if (!this.frozen) this.schedule();
  }
  setConnected(connected) { this.connected = connected; this.schedule(); }
  clear() {
    this.buffer.clear(); this.frozen = null;
    this.$('trendPause').textContent = '暂停曲线';
    this.$('trendPause').setAttribute('aria-pressed', 'false'); this.schedule();
  }
  legend() {
    const view = this.$('trendView').value, spec = views[view];
    this.$('trendLegend').replaceChildren();
    spec.labels.forEach((text, index) => {
      const label = document.createElement('label'), input = document.createElement('input');
      input.type = 'checkbox'; input.checked = view !== 'adc' || this.enabled[index];
      input.disabled = view !== 'adc';
      input.addEventListener('change', () => { this.enabled[index] = input.checked; this.schedule(); });
      const dot = document.createElement('i'); dot.style.backgroundColor = this.colors[index];
      label.append(input, dot, document.createTextNode(`${text} / ${spec.unit}`));
      this.$('trendLegend').append(label);
    });
    this.canvas.setAttribute('aria-label', `${spec.labels.join('、')}随时间变化曲线，单位 ${spec.unit}`);
  }
  schedule() {
    if (this.queued) return;
    this.queued = true;
    // Rendering is capped at 20 Hz; every sample still enters the data buffer.
    const delay = Math.max(0, (this.lastDrawAt ?? -Infinity) + 50 - performance.now());
    const frame = () => requestAnimationFrame(now => {
      this.queued = false; this.lastDrawAt = now; this.draw();
    });
    if (delay > 0) setTimeout(frame, delay); else frame();
  }
  draw() {
    const plot = resizeCanvas(this.canvas);
    if (!plot) return;
    const { context: ctx, width: w, height: h } = plot;
    const view = this.$('trendView').value, spec = views[view];
    const source = this.frozen || this.buffer.points;
    const end = source.at(-1)?.receivedAt || Date.now(), period = Number(this.$('trendWindow').value) * 1000, begin = end - period;
    const points = source.filter(p => p.receivedAt >= begin).map(p => ({ ...p, values: trendValues(p.sample, view) }));
    const enabled = i => view !== 'adc' || this.enabled[i];
    const values = points.flatMap(p => p.values.filter((v,i) => enabled(i) && v !== null));
    let min = Math.min(0, ...values), max = Math.max(0, ...values);
    const pad = Math.max((max-min) * .08, view === 'adc' || view === 'voltage' ? .01 : .1);
    min -= pad; max += pad;
    const m = { l: w < 480 ? 48 : 66, r: 27, t: 18, b: 28 }, pw = w-m.l-m.r, ph = h-m.t-m.b;
    const x = t => m.l + (t-begin)/period*pw, y = v => m.t + ph - (v-min)/(max-min)*ph;
    const divisions = w < 380 ? 3 : 4;
    ctx.lineWidth = 1;
    ctx.strokeStyle = this.palette.grid;
    ctx.fillStyle = this.palette.text;
    for (let i=0; i<=divisions; i++) {
      const fraction = i / divisions, py = m.t + ph*fraction, px = m.l + pw*fraction;
      ctx.save();
      ctx.setLineDash(i === divisions ? [] : [3, 4]);
      ctx.beginPath(); ctx.moveTo(m.l,py); ctx.lineTo(w-m.r,py); ctx.stroke();
      ctx.restore();
      ctx.textAlign = 'right';
      const value = max-(max-min)*fraction;
      ctx.fillText(Math.abs(value) >= 10000 ? value.toExponential(1) : value.toFixed(2),m.l-9,py+3);
      if (i > 0 && i < divisions) {
        ctx.save();
        ctx.setLineDash([3, 4]);
        ctx.beginPath(); ctx.moveTo(px,m.t); ctx.lineTo(px,h-m.b); ctx.stroke();
        ctx.restore();
      }
      ctx.textAlign = 'center';
      ctx.fillText(source.length ? clock.format(begin+period*fraction) : `−${Math.round(period/1000*(1-fraction))}s`,px,h-9);
    }
    ctx.save(); ctx.beginPath(); ctx.rect(m.l,m.t,pw,ph); ctx.clip();
    spec.labels.forEach((label,index) => {
      if (!enabled(index)) return;
      const color = this.colors[index];
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath();
      let previous = null;
      for (const point of points) {
        const value = point.values[index];
        if (value === null) { previous = null; continue; }
        if (!previous || point.breakBefore || point.receivedAt-previous.receivedAt > 1000) ctx.moveTo(x(point.receivedAt),y(value));
        else ctx.lineTo(x(point.receivedAt),y(value));
        previous = point;
      }
      ctx.stroke();
      const last = points.at(-1);
      if (last?.values[index] != null) {
        const lx = x(last.receivedAt), ly = y(last.values[index]);
        ctx.fillStyle = withAlpha(color, 0.22); ctx.beginPath(); ctx.arc(lx, ly, 5.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = color; ctx.beginPath(); ctx.arc(lx, ly, 2.8, 0, Math.PI * 2); ctx.fill();
      }
    });
    ctx.restore();
    this.$('trendEmpty').hidden = values.length > 0;
    this.$('trendEmpty').querySelector('strong').textContent = view === 'adc' && !this.enabled.some(Boolean) ? '请选择要显示的曲线' : '等待有效实时数据';
    this.$('trendCount').textContent = String(points.length);
    this.$('trendMode').textContent = this.frozen ? '已暂停曲线' : !source.length ? '等待数据' : this.connected ? '实时曲线' : '采集已结束';
    this.$('trendMode').classList.toggle('is-live', !this.frozen && !!source.length && this.connected);
    this.$('trendRange').textContent = points.length ? `${clock.format(points[0].receivedAt)} — ${clock.format(end)} · ${spec.unit} · 自动量程` : '等待首帧数据';
  }
}
