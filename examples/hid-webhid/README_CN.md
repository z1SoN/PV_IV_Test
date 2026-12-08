# 独立的 WebHID 最小学习例程

在本目录执行 `node server.mjs`，用桌面版 Edge/Chrome 打开 `http://127.0.0.1:8766`。
本页只显示真实采样对象、发送 GET/CFG、查看 ACK，不画曲线、不写数据库。先关闭数据中心对设备的连接，再连接本页。

先读 `main.js`：选择设备 → open → 安装 Input 监听 → START → 显示采样 → 发 CFG → 等 ACK → STOP/close。
再读 `hid-transport.js` 与 `hid-protocol.js`，它们是项目迁移版的独立快照；无需从这个目录引用主网页，也没有 npm 依赖。

固件仍使用主工程编译出来的 HID ELF。这个网页不是 ST 官方网页例程；ST 官方设备端例程单独保存在 `references/st-customhid-official`。详细原版/迁移版对照见项目根目录 `README_USB_HID_CN.md`。

协议文件若随主项目修改，执行 `python tools/verify_hid_reference.py --refresh` 更新快照与差异，再执行不带参数的同一命令校验。
