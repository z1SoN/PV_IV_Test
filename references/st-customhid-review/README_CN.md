# ST CustomHID 原例程与本项目对照

先读根目录 [README_USB_HID_CN.md](../../README_USB_HID_CN.md)，再沿本目录的快照和补丁逐句比较。

| 文件 | 用法 |
| --- | --- |
| `../st-customhid-official/` | 官方原字节，34 文件，提交 `94cae6e8` |
| `../ST_CUSTOMHID_OFFICIAL_94cae6e8.zip` | 原版独立压缩包 |
| `st-interface.patch` | 原 LED/按键/ADC 接口文件 → ADS1115 自定义 HID 接口的逐行差异 |
| `st-class.patch` | 官方类驱动的少量本地补充，含长度校验和发送失败处理 |
| `migration-snapshot/` | 当前迁移版的独立源码副本，保持主项目目录结构 |
| `MIGRATION_MANIFEST.json` | 迁移版 SHA-256，可检查副本是否落后主项目 |
| `REFERENCE_CHECK.json` | 官方哈希、迁移副本、CDC 备份、最小网页的一致性结果 |
| `VALIDATION.md` | 哪些验证通过，哪些尚未用开发板验证 |
| `../../examples/hid-webhid/` | 去掉图表和数据库的独立网页通信例程 |

对照顺序：

1. 原 `Src/usbd_customhid_if.c` 的描述符与迁移版同名文件：从多个报告 ID 改为不带 ID 的 64 字节双向报告。
2. 原 `OutEvent(event_idx,state)` 与迁移版 `HID_OutEvent(report)`：ST 的类头文件已有整缓冲回调开关，本项目启用它读取完整指令。
3. 原按键回调中的 `USBD_CUSTOM_HID_SendReport` 与迁移版 `USB_HID_Queue/Poll`：理解“交地址”为什么要求缓冲区长期有效。
4. 对照 `Core/Src/hid_protocol.c` 与 `web/dist/hid-protocol.js`：同一字段必须在同一字节下标、同一字节序读取。
5. 对照旧 CDC `Core/Src/measurement_control.c` 与当前版本：CFG/GET/ACK 的语义基本保留，只有传输接口和跨连接回复保护改变。

原版是评估板演示，不可直接当成本板固件烧录。本项目保留 8 MHz 外部晶振、现有 USB 引脚、软件复位方式和 ADS1115 I²C 适配。原版中的板载 ADC/DMA、LED、按键和评估板 GPIO 没有迁入。

检查所有独立副本：`python tools/verify_hid_reference.py`。
主项目以后有意修改协议时，用 `--refresh` 更新迁移快照和最小网页协议副本；这不会改写官方原版。命令在项目根目录执行。
