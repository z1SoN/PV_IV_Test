import { DeviceSession } from './device-session.js';
import { mountDebugPage } from './debug-page.js';
import { mountScanPage } from './scan-page.js';
import { initUI, initWorkspaceMotion, animatePageEntry } from './ui-motion.js';

const device = new DeviceSession();
const workspace = document.querySelector('.workspace');
const connectionButton = document.getElementById('connect');
const connectionLabel = connectionButton.querySelector('.usb-label');
const tabs = workspace.querySelector('.page-tabs');
const debugUrl = new URL('./', location.href);
const scanUrl = new URL('./scan.html', debugUrl);
const indexUrl = new URL('./index.html', debugUrl);
const pages = new Map();
let switching = false;
let current;

function syncConnectionButton() {
  const label = device.connected ? '断开 USB 连接' : '连接 USB 设备';
  if (connectionLabel.textContent !== label) {
    connectionLabel.textContent = label;
    connectionButton.setAttribute('aria-label', label);
    connectionButton.title = label;
  }
  connectionButton.dataset.connected = String(device.connected);
  connectionButton.disabled = switching || !!current?.controller.connectionLocked;
}

function route(url) {
  if (url.origin !== location.origin) return null;
  if (url.pathname === scanUrl.pathname) return 'scan';
  if ([debugUrl.pathname, indexUrl.pathname].includes(url.pathname)) return 'debug';
  return null;
}

function mount(name, source, root = source.querySelector('main')) {
  const onConnectionChange = () => {
    if (current?.root === root) syncConnectionButton();
  };
  const page = {
    name, root, title: source.title,
    breadcrumb: source.querySelector('.breadcrumb strong').textContent,
    controller: name === 'scan'
      ? mountScanPage(root, device, onConnectionChange)
      : mountDebugPage(root, device, onConnectionChange)
  };
  pages.set(name, page);
  initUI(root);
  return page;
}

initWorkspaceMotion(tabs);
current = mount(route(new URL(location.href)) || 'debug', document);
let currentUrl = location.href;
connectionButton.addEventListener('click', () => {
  if (switching || current.controller.connectionLocked) return;
  current.controller.toggleConnection().catch(showError);
});
current.controller.enter();
animatePageEntry(current.root);

async function loadPage(name) {
  if (pages.has(name)) return pages.get(name);
  const response = await fetch(name === 'scan' ? scanUrl : debugUrl);
  if (!response.ok) throw new Error('页面加载失败，请重试。');
  const source = new DOMParser().parseFromString(await response.text(), 'text/html');
  const root = source.querySelector('main');
  if (!root) throw new Error('页面内容不完整，请重试。');
  root.querySelector('.page-tabs')?.remove();
  root.hidden = true;
  workspace.append(root);
  return mount(name, source, root);
}

function highlight(name) {
  for (const link of document.querySelectorAll('.sidebar-nav a, .page-tabs a')) {
    const selected = route(new URL(link.href)) === name;
    link.classList.toggle('active', selected);
    if (selected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

function showError(error) {
  const notice = document.createElement('p');
  notice.className = 'notice error';
  notice.setAttribute('role', 'alert');
  notice.dataset.navigationError = '';
  notice.textContent = error.message;
  current.root.querySelector('[data-navigation-error]')?.remove();
  current.root.prepend(notice);
}

async function navigate(url, push) {
  const name = route(url);
  if (!name || name === current.name) return;
  if (switching || current.controller.busy) {
    if (!push) history.replaceState(null, '', currentUrl);
    return;
  }
  switching = true;
  syncConnectionButton();
  const previous = current;
  previous.root.inert = true;
  try {
    const next = await loadPage(name);
    await previous.controller.leave();
    let resetError;
    try { await device.reset(); }
    catch (error) { resetError = error; }
    previous.root.hidden = true;
    current = next;
    currentUrl = url.href;
    if (push) history.pushState(null, '', currentUrl);
    document.querySelector('.breadcrumb strong').textContent = current.breadcrumb;
    document.title = current.title;
    current.root.prepend(tabs);
    highlight(name);
    current.root.hidden = false;
    current.root.querySelector('[data-navigation-error]')?.remove();
    if (resetError) showError(resetError);
    window.scrollTo({ top: 0, behavior: 'instant' });
    animatePageEntry(current.root);
    await current.controller.enter();
  } catch (error) {
    if (!push && current === previous) history.replaceState(null, '', currentUrl);
    showError(error);
  } finally {
    previous.root.inert = false;
    switching = false;
    syncConnectionButton();
  }
}

document.addEventListener('click', event => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target.closest('a[href]');
  if (!link || link.target || link.hasAttribute('download')) return;
  const url = new URL(link.href);
  if (!route(url) || url.hash) return;
  event.preventDefault();
  void navigate(url, true);
});
window.addEventListener('popstate', () => { void navigate(new URL(location.href), false); });
let pageExit;
window.addEventListener('pagehide', () => {
  pageExit = Promise.all([current.controller.leave(), device.disconnect()]);
});
window.addEventListener('pageshow', async event => {
  if (!event.persisted) return;
  await pageExit;
  await current.controller.enter();
});
