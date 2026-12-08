const palette = {
  grid: '--plot-grid',
  text: '--plot-text',
  current: '--iv',
  power: '--pv',
  peak: '--peak'
};

export function chartPalette() {
  const style = getComputedStyle(document.documentElement);
  return Object.fromEntries(Object.entries(palette).map(([key, variable]) => [key, style.getPropertyValue(variable).trim()]));
}

export function withAlpha(hex, alpha) {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function areaGradient(context, top, bottom, color, topAlpha = 0.14, bottomAlpha = 0.01) {
  const gradient = context.createLinearGradient(0, top, 0, bottom);
  gradient.addColorStop(0, withAlpha(color, topAlpha));
  gradient.addColorStop(1, withAlpha(color, bottomAlpha));
  return gradient;
}

export function resizeCanvas(canvas) {
  const { clientWidth: width, clientHeight: height } = canvas;
  if (!width || !height) return null;
  const ratio = Math.min(devicePixelRatio || 1, 2);
  const pixelsWide = Math.round(width * ratio);
  const pixelsHigh = Math.round(height * ratio);
  if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
  if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
  const context = canvas.getContext('2d');
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  context.font = '10.5px "Segoe UI", "PingFang SC", sans-serif';
  return { context, width, height };
}
