import { PV_DEMO, previewPoints, maximumPowerPoint, runDemoScan, demoCsv } from './pv-model.js';

// This module intentionally has no HID/USB connection or ADC data dependency.
const $ = id => document.getElementById(id);
const view = { mode: 'preview', phase: 'preview', points: previewPoints(),
  target: null, collected: 0, controller: null, hovered: null, error: '' };
const steps = ['setting', 'settling', 'averaging', 'recorded'];
const phaseNames = { setting: '变更 DAC 输出', settling: '等待负载稳定',
  averaging: '记录并平均', recorded: '保存扫描点', complete: '扫描完成', stopped: '已停止', preview: '示例预览' };

function plot(canvas, key, color, unit) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(devicePixelRatio || 1, 2), w = rect.width, h = rect.height;
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const m = { l: 49, r: 20, t: 32, b: 39 }, pw = w - m.l - m.r, ph = h - m.t - m.b;
  const ymax = key === 'current' ? 0.75 : 3.5;
  const x = voltage => m.l + voltage / PV_DEMO.voc * pw;
  const y = value => m.t + ph - value / ymax * ph;
  ctx.font = '10px "Segoe UI", "Microsoft YaHei", sans-serif';
  for (let n = 0; n <= 5; n++) {
    const yy = m.t + ph * n / 5;
    ctx.strokeStyle = '#eaf0ed'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(m.l, yy); ctx.lineTo(w - m.r, yy); ctx.stroke();
    ctx.textAlign = 'right'; ctx.fillStyle = '#7b8e85';
    ctx.fillText((ymax * (1 - n / 5)).toFixed(key === 'current' ? 2 : 1), m.l - 10, yy + 4);
    const xx = m.l + pw * n / 5;
    ctx.beginPath(); ctx.moveTo(xx, m.t); ctx.lineTo(xx, m.t + ph); ctx.stroke();
    ctx.textAlign = 'center'; ctx.fillText((PV_DEMO.voc * n / 5).toFixed(1), xx, h - 18);
  }
  ctx.textAlign = 'left'; ctx.fillStyle = color; ctx.fillText(unit, m.l, 17);
  ctx.textAlign = 'right'; ctx.fillStyle = '#7b8e85'; ctx.fillText('电压 / V', w - m.r, h - 3);
  const points = [...view.points].sort((a, b) => a.voltage - b.voltage);
  if (!points.length) {
    ctx.fillStyle = '#8b9b92'; ctx.textAlign = 'center';
    ctx.fillText('等待首个平均后的扫描点', m.l + pw / 2, m.t + ph / 2); return;
  }
  ctx.save(); ctx.beginPath(); ctx.rect(m.l, m.t, pw, ph); ctx.clip();
  ctx.beginPath(); ctx.moveTo(x(points[0].voltage), y(0));
  for (const point of points) ctx.lineTo(x(point.voltage), y(point[key]));
  ctx.lineTo(x(points.at(-1).voltage), y(0)); ctx.closePath();
  const gradient = ctx.createLinearGradient(0, m.t, 0, m.t + ph);
  gradient.addColorStop(0, color + '24'); gradient.addColorStop(1, color + '02');
  ctx.fillStyle = gradient; ctx.fill();
  ctx.strokeStyle = color; ctx.lineWidth = 2.2; ctx.lineJoin = 'round';
  ctx.setLineDash(view.mode === 'preview' ? [5, 4] : []); ctx.beginPath();
  points.forEach((point, index) => {
    if (index === 0) ctx.moveTo(x(point.voltage), y(point[key]));
    else ctx.lineTo(x(point.voltage), y(point[key]));
  });
  ctx.stroke(); ctx.setLineDash([]);
  for (const point of points) {
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x(point.voltage), y(point[key]), 2.2, 0, Math.PI * 2); ctx.fill();
  }
  const mpp = maximumPowerPoint(points);
  if (mpp && points.length > 1) {
    ctx.fillStyle = '#c47b3c'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x(mpp.voltage), y(mpp[key]), 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  const selected = view.points.find(point => point.index === view.hovered) || (view.mode === 'running' ? view.points.at(-1) : null);
  if (selected) {
    ctx.strokeStyle = '#839b8d'; ctx.lineWidth = 1; ctx.setLineDash([3, 4]);
    ctx.beginPath(); ctx.moveTo(x(selected.voltage), m.t); ctx.lineTo(x(selected.voltage), m.t + ph); ctx.stroke();
    ctx.setLineDash([]); ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x(selected.voltage), y(selected[key]), 4.5, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

function draw() {
  plot($('pvIvChart'), 'current', '#168a7a', '电流 / A');
  plot($('pvPvChart'), 'power', '#527bc6', '功率 / W');
}

function render() {
  const preview = view.mode === 'preview', running = view.mode === 'running';
  const completed = view.phase === 'complete';
  $('pvStart').disabled = running;
  $('pvStart').textContent = preview ? '▷ 播放扫描演示' : '↻ 重新演示';
  $('pvStop').disabled = !running;
  $('pvExport').disabled = preview || running || !view.points.length;
  $('pvSource').textContent = preview ? '示例预览 · 模拟数据' : running ? '扫描演示中 · 模拟数据' : completed ? '演示完成 · 模拟数据' : '演示已停止 · 不完整扫描';
  $('pvStatus').textContent = view.error || (preview ? '示例曲线已就绪，播放可查看逐点扫描过程。' : completed ? `已完成 ${view.points.length} 个点，每点 ${PV_DEMO.sampleCount} 次平均。` : running ?
    `第 ${view.target.index + 1} / ${PV_DEMO.pointCount} 点 · ${phaseNames[view.phase]}${view.phase === 'averaging' ? ` ${view.collected}/${PV_DEMO.sampleCount}` : ''}` : `保留 ${view.points.length} 个已完成平均的点，可重新演示。`);
  $('pvProgress').value = preview ? 0 : view.points.length;
  $('pvProgressText').textContent = preview ? '0 / 41 点 · 尚未播放' : `${view.points.length} / ${PV_DEMO.pointCount} 点`;
  const displayTarget = view.target || (completed ? view.points.at(-1) : null);
  $('pvDac').textContent = displayTarget ? `${displayTarget.dacVolts.toFixed(4)} V · ${displayTarget.dacCode}` : '—';
  $('pvReadingCount').textContent = `${completed ? PV_DEMO.sampleCount : view.collected} / ${PV_DEMO.sampleCount}`;
  const mpp = maximumPowerPoint(view.points), first = view.points[0], last = view.points.at(-1);
  $('pvOpen').textContent = first ? first.voltage.toFixed(3) : '—';
  // A partial sweep's last point is not a near-short-circuit measurement.
  $('pvShort').textContent = last?.index === PV_DEMO.pointCount - 1 ? last.current.toFixed(4) : '—';
  $('pvMpp').textContent = mpp ? mpp.power.toFixed(3) : '—';
  $('pvMppDetail').textContent = mpp ? `${mpp.voltage.toFixed(3)} V × ${mpp.current.toFixed(4)} A · ${preview ? '示例点' : completed ? '扫描点最大值' : '当前已记录点最大值'}` : '等待扫描点';
  $('pvMetricSource').textContent = preview ? '示例值' : completed ? '完整演示' : '部分扫描';
  document.querySelectorAll('[data-pv-step]').forEach((element, index) => {
    const current = running && steps[index] === view.phase;
    element.classList.toggle('is-current', current);
    element.classList.toggle('is-done', completed || (running && index < steps.indexOf(view.phase)));
    if (current) element.setAttribute('aria-current', 'step'); else element.removeAttribute('aria-current');
  });
  $('pvTableSource').textContent = preview ? '示例预览 · 尚未执行取样' : '每行对应一个完整平均窗口';
  const fragment = document.createDocumentFragment();
  for (const point of view.points) {
    const row = document.createElement('tr');
    const boundary = point.index === 0 ? '近似开路' : point.index === PV_DEMO.pointCount - 1 ? '近似短路' : point.index === mpp?.index ? '最大功率点' : '扫描点';
    [point.index + 1, point.dacVolts.toFixed(4), point.voltage.toFixed(4), point.current.toFixed(5), point.power.toFixed(4),
      preview ? '预览' : `${point.sampleCount} 次`, boundary].forEach(value => {
      const cell = document.createElement('td'); cell.textContent = value; row.append(cell);
    });
    if (point.index === mpp?.index) row.className = 'pv-mpp-row';
    fragment.append(row);
  }
  if (!view.points.length) {
    const row = document.createElement('tr'), cell = document.createElement('td');
    cell.colSpan = 7; cell.className = 'empty-cell'; cell.textContent = '完成稳定等待和全部取样后，才记录扫描点。'; row.append(cell); fragment.append(row);
  }
  $('pvRows').replaceChildren(fragment);
  const selected = view.points.find(point => point.index === view.hovered);
  $('pvInspect').textContent = selected ? `点 ${selected.index + 1} · ${selected.voltage.toFixed(3)} V · ${selected.current.toFixed(4)} A · ${selected.power.toFixed(3)} W` : '移动到曲线上查看同一扫描点的电压、电流与功率';
  draw();
}

async function start() {
  if (view.controller) return;
  const controller = new AbortController(); view.controller = controller;
  Object.assign(view, { mode: 'running', phase: 'setting', points: [],
    target: { index: 0, dacVolts: 0, dacCode: 0 }, collected: 0, hovered: null, error: '' });
  render();
  try {
    await runDemoScan({ signal: controller.signal, onUpdate(update) {
      Object.assign(view, update);
      if (update.phase === 'complete') view.mode = 'complete';
      render();
    } });
  } catch (error) {
    view.mode = 'stopped'; view.phase = 'stopped';
    if (error.name !== 'AbortError') view.error = `演示失败：${error.message}`;
  } finally {
    view.controller = null; render();
  }
}

$('pvStart').addEventListener('click', start);
$('pvStop').addEventListener('click', () => view.controller?.abort());
$('pvExport').addEventListener('click', () => {
  const blob = new Blob([demoCsv(view.points, PV_DEMO, view.phase === 'complete')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = `PV_DEMO_${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
  link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});
for (const id of ['pvIvChart', 'pvPvChart']) {
  const canvas = $(id);
  canvas.addEventListener('pointermove', event => {
    const rect = canvas.getBoundingClientRect(), voltage = (event.clientX - rect.left - 49) / (rect.width - 69) * PV_DEMO.voc;
    const nearest = view.points.reduce((best, point) => !best || Math.abs(point.voltage - voltage) < Math.abs(best.voltage - voltage) ? point : best, null);
    if (view.hovered !== nearest?.index) { view.hovered = nearest?.index ?? null; render(); }
  });
  canvas.addEventListener('pointerleave', () => { view.hovered = null; render(); });
  new ResizeObserver(draw).observe(canvas.parentElement);
}
render();
