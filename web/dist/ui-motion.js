const preference = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
const activeAnimations = new Map();
const easing = 'cubic-bezier(0.22, 1, 0.36, 1)';

function animate(element, frames, duration = 240, delay = 0) {
  if (!element?.animate || preference?.matches) return;
  activeAnimations.get(element)?.cancel();
  const animation = element.animate(frames, { duration, delay, easing, fill: 'backwards' });
  activeAnimations.set(element, animation);
  const forget = () => {
    if (activeAnimations.get(element) === animation) activeAnimations.delete(element);
  };
  animation.onfinish = forget;
  animation.oncancel = forget;
}

export function visibleWaveFields(container) {
  return new Set(container.querySelectorAll('.wave-fields > label:not([hidden])'));
}

export function transitionWaveFields(container, previous) {
  if (preference?.matches) return;
  let index = 0;
  for (const field of visibleWaveFields(container)) {
    if (!previous.has(field)) {
      animate(field, [
        { opacity: 0.35, transform: 'translateY(5px)' },
        { opacity: 1, transform: 'none' }
      ], 220, index * 20);
      index++;
    }
  }
}

export function transitionContent(element) {
  animate(element, [{ opacity: 0.55, transform: 'translateY(2px)' }, { opacity: 1, transform: 'none' }], 220);
}

function slidingSelection(group, selector, attribute) {
  if (!group) return;
  group.classList.add('sliding-selection');
  const indicator = document.createElement('span');
  indicator.className = 'selection-indicator';
  indicator.setAttribute('aria-hidden', 'true');
  group.prepend(indicator);

  let queued = false;
  function update() {
    queued = false;
    const selected = group.querySelector(selector);
    if (!selected?.offsetWidth) {
      indicator.hidden = true;
      indicator.classList.remove('is-positioned');
      return;
    }
    const { offsetWidth, offsetHeight, offsetLeft, offsetTop } = selected;
    indicator.style.width = `${offsetWidth}px`;
    indicator.style.height = `${offsetHeight}px`;
    indicator.style.transform = `translate3d(${offsetLeft}px, ${offsetTop}px, 0)`;
    indicator.hidden = false;
    if (!indicator.classList.contains('is-positioned')) {
      requestAnimationFrame(() => {
        if (!indicator.hidden) indicator.classList.add('is-positioned');
      });
    }
  }

  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(update);
  }

  new ResizeObserver(schedule).observe(group);
  new MutationObserver(schedule).observe(group, { subtree: true, attributes: true, attributeFilter: [attribute] });
  document.fonts?.ready.then(schedule);
  update();
}

export function initWorkspaceMotion(tabs) {
  slidingSelection(document.querySelector('.sidebar-nav'), '[aria-current="page"]', 'aria-current');
  slidingSelection(tabs, '[aria-current="page"]', 'aria-current');
  preference?.addEventListener('change', event => {
    if (event.matches) for (const animation of activeAnimations.values()) animation.cancel();
  });
}

const entrance = [
  { opacity: 0.45, transform: 'translateY(6px)' },
  { opacity: 1, transform: 'none' }
];

export function animatePanelEntry(element) {
  animate(element, entrance, 500);
}

export function animatePageEntry(root) {
  animate(root.querySelector('.page-heading'), entrance, 280);
  root.querySelectorAll('.telemetry-hero, .debug-controls > .panel, .scan-layout .panel').forEach((element, index) => {
    animate(element, entrance, 320, 32 * index);
  });
}

export function initUI(root) {
  slidingSelection(root.querySelector('.wave-presets'), '[data-wave-preset][aria-pressed="true"]', 'aria-pressed');
}
