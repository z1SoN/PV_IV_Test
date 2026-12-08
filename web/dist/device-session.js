import { HID } from './hid-protocol.js';
import { HidConnection } from './hid-transport.js';

// Owns the USB handle for the lifetime of the workspace. Views only borrow it.
export class DeviceSession {
  transport = null;
  callbacks = null;
  closing = null;
  latest = null;

  get connected() { return !!this.transport?.active; }

  async connect() {
    if (this.connected) return true;
    if (!navigator.hid || !window.isSecureContext) {
      throw new Error('请在桌面版 Edge 或 Chrome 中打开本机网页并连接 USB 设备。');
    }
    const [device] = await navigator.hid.requestDevice({ filters: [{
      vendorId: HID.vendorId, productId: HID.productId, usagePage: HID.usagePage, usage: HID.usage
    }] });
    if (!device) return false;
    await this.closing;
    await device.open();
    const transport = new HidConnection(device, navigator.hid, {
      onSample: sample => {
        this.latest = sample;
        this.callbacks?.onSample(sample);
      },
      onAck: ack => this.callbacks?.onAck(ack),
      onInvalid: error => this.callbacks?.onInvalid(error),
      onDisconnect: error => {
        const callbacks = this.callbacks;
        this.disconnect();
        callbacks?.onDisconnect(error);
      }
    });
    this.transport = transport;
    try { await transport.start(); }
    catch (error) { await this.disconnect(); throw error; }
    return true;
  }

  attach(callbacks) {
    const transport = this.transport;
    if (!transport?.active || this.callbacks) throw new Error('USB 会话无法接入当前页面');
    this.callbacks = callbacks;
    const attached = () => this.callbacks === callbacks && transport.active;
    const sample = this.latest;
    if (sample) queueMicrotask(() => {
      if (attached() && sample === this.latest) callbacks.onSample(sample);
    });
    return {
      get active() { return attached(); },
      start: () => Promise.resolve(),
      sendCommand: command => attached() ? transport.sendCommand(command) : Promise.reject(new Error('页面会话已结束')),
      failed: error => { if (attached()) transport.failed(error); },
      close: () => { if (this.callbacks === callbacks) this.callbacks = null; }
    };
  }

  async reset() {
    const transport = this.transport;
    if (!transport?.active) return;
    this.latest = null;
    try { await transport.resetSession(); }
    catch (error) { transport.failed(error); throw error; }
  }

  disconnect() {
    const transport = this.transport;
    this.transport = null;
    this.callbacks = null;
    this.latest = null;
    if (transport) this.closing = transport.close();
    return this.closing;
  }
}
