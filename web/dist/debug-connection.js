import { HidConnection } from './hid-transport.js';

export class DebugConnection {
  constructor(device, hid, callbacks, timeout = 2500, session = null) {
    this.callbacks = callbacks; this.timeout = timeout; this.nextId = 1; this.pending = new Map();
    const listeners = {
      onSample: sample => callbacks.onSample(sample),
      onInvalid: error => callbacks.onInvalid(error),
      onAck: ack => {
        callbacks.onLog('回复', JSON.stringify(ack));
        const pending = this.pending.get(ack.id);
        if (!pending || pending.kind !== ack.kind) return;
        clearTimeout(pending.timer); this.pending.delete(ack.id); pending.resolve(ack);
      },
      onDisconnect: error => { this.cancel(error.message); callbacks.onDisconnect(error); }
    };
    this.transport = session ? session.attach(listeners) : new HidConnection(device, hid, listeners);
  }
  start() { return this.transport.start(); }
  request(kind, value) {
    return this.requestCommand(kind, `${kind.toUpperCase()}${value === undefined ? 'GET' : 'SET'}`, value === undefined ? [] : [value]);
  }
  requestCommand(kind, command, args = []) {
    const id = this.nextId++;
    const text = `${command},${id}${args.length ? ',' + args.join(',') : ''}\n`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`未收到 ${kind.toUpperCase()} 确认，请检查连接和固件版本并重新读取状态`));
      }, this.timeout);
      this.pending.set(id, { kind, resolve, reject, timer });
      this.callbacks.onLog('发送', text.trim());
      this.transport.sendCommand(text).catch(error => {
        const pending = this.pending.get(id);
        if (pending) { clearTimeout(timer); this.pending.delete(id); reject(error); }
        this.transport.failed(error);
      });
    });
  }
  cancel(message) {
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(message)); }
    this.pending.clear();
  }
  close() { this.cancel('连接已结束'); return this.transport.close(); }
}
