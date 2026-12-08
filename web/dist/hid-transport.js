import { HID, controlReport, commandReport, parseHidReport } from './hid-protocol.js';

/* 浏览器访问层：只负责 HID 的打开、收发、关闭，不操作图表和数据库。
 * device/hid 从外部传入，所以测试时可换成假设备，不用连接真实开发板。
 */
export class HidConnection {
  constructor(device, hid, { onSample, onAck, onInvalid, onDisconnect }, token) {
    this.device = device; this.hid = hid;
    this.callbacks = { onSample, onAck, onInvalid, onDisconnect };
    this.token = token || crypto.getRandomValues(new Uint32Array(1))[0] || 1;
    this.writes = Promise.resolve(); this.active = false; this.timer = null; this.closeTask = null;
    this.onInput = event => {
      if (!this.active || event.device !== this.device) return;
      try {
        if (event.reportId !== 0) throw new Error('本接口不使用 Report ID');
        const message = parseHidReport(event.data);
        // 上次连接已提交的报告可能迟到，连接编号不匹配就丢弃，不能写入新记录。
        if (message.token !== this.token) return;
        if (message.kind === 'sample') this.callbacks.onSample(message.sample);
        else this.callbacks.onAck(message.ack);
      } catch (error) { this.callbacks.onInvalid(error); }
    };
    this.onUnplug = event => { if (event.device === this.device) this.failed(new Error('USB 设备已拔出')); };
  }

  async start() {
    if (this.active || this.closeTask) throw new Error('HID 连接不能重复启动');
    this.active = true;
    // 先安装接收监听再发送 START，防止设备的第一帧比监听器更早到达。
    this.device.addEventListener('inputreport', this.onInput);
    this.hid.addEventListener('disconnect', this.onUnplug);
    await this.write(controlReport(HID.start, this.token));
    if (!this.active) throw new Error('HID 设备在启动时断开');
    this.timer = setInterval(() => {
      this.write(controlReport(HID.keepalive, this.token)).catch(error => this.failed(error));
    }, 1000);
  }

  write(bytes) {
    if (!this.active) return Promise.reject(new Error('HID 连接已结束'));
    // Promise 链保证心跳和用户命令逐个发送，避免两个控制传输同时写缓冲。
    const task = this.writes.then(() => {
      if (!this.active) throw new Error('HID 连接已结束');
      return this.device.sendReport(0, bytes);
    });
    this.writes = task.catch(() => {});
    return task;
  }

  sendCommand(text) { return this.write(commandReport(text, this.token)); }

  resetSession() {
    // START clears the firmware's queues and active output session on the same USB handle.
    this.token = this.token % 0xffffffff + 1;
    return this.write(controlReport(HID.start, this.token));
  }

  failed(error) {
    if (!this.active) return;
    clearInterval(this.timer); this.active = false;
    this.callbacks.onDisconnect(error);
  }

  close() {
    // 重复点击断开、USB 拔出和发送失败可能同时发生；只执行一次真正的关闭。
    if (this.closeTask) return this.closeTask;
    this.active = false; clearInterval(this.timer);
    this.device.removeEventListener('inputreport', this.onInput);
    this.hid.removeEventListener('disconnect', this.onUnplug);
    this.closeTask = (async () => {
      await this.writes;
      if (this.device.opened) {
        try { await this.device.sendReport(0, controlReport(HID.stop, this.token)); } catch {}
        try { await this.device.close(); } catch {}
      }
    })();
    return this.closeTask;
  }
}
