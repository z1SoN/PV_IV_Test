# HID 迁移验证记录（2026-10-29）

当前已完成源码迁移和软件验证，**本次没有烧录开发板**。ELF 的 SHA-256 和结构化结果在 [VALIDATION.json](VALIDATION.json)。

| 检查 | 结果与范围 |
| --- | --- |
| ST 原版与 ZIP | 34 个文件 SHA-256 校验通过，固定官方提交 94cae6e8 |
| CDC 备份/迁移快照/最小网页 | 独立副本一致性通过，见 REFERENCE_CHECK.json |
| CMake Debug | 完整编译、最终链接通过，输出 build/Debug/ADS1115_TestProject.elf |
| 固件占用 | Flash 26164 字节；RAM 9720 字节 |
| ARM 严格检查 | IAR 工程列表中的 35 个 C 文件编译通过；合并目标文件无重复强符号 |
| 最终 ELF 符号 | 存在 Custom HID 类与编码器；未链接 CDC 类/发送接口 |
| 本机 C 测试 | 编译实际 ST 类、项目接口、命令解析、遥测与编码，仅模拟硬件，全部通过 |
| C/JS 字节对照 | C 编码器生成 64 字节样本，JS 逐字节解码；新生成文件与保存样本相同 |
| 网页自动测试 | 19 项通过，0 失败、0 跳过，覆盖 HID/旧记录协议/两个静态服务器 |
| 真实 Chrome 页面 | 模拟 HID 的连接、采样显示、CFG/ACK、GET/ACK、关闭位置、IndexedDB、CSV 内容、拔出清理通过 |
| ADS1115/I²C 源码 | 与修改前备份逐字节相同 |
| ST-Link 调试/下载任务 | 与修改前备份逐字节相同，仍使用软件系统复位 |

C 测试覆盖发送缓冲寿命、队列满/忙/失败重试、跨连接队列清理、旧 ACK 隔离、最长请求编号/版本、原生差分配置验证、分段/合并命令、短包和控制报告校验、心跳超时、毫秒回绕。源码和运行入口为 `tests/test_usb_hid.c`、`tests/run_hid.ps1`。

浏览器证据位于 `build/hid-review/WEB_UI_RESULT.json`、`webhid-ui.png`、`mock-hid-export.csv`。这些来自模拟 HID，不能用来证明实际 USB 设备已经枚举或模拟电压准确。自动化沙箱中的 Chrome 原生文件下载出现 canceled；已核对网页生成的 CSV Blob 内容并保存供检查，原生下载落盘不列为本次通过项。

尚未完成：新固件的实际烧录/校验、Windows 实际 HID 枚举、真实板卡双向传输/长期接收/吞吐、IAR 编译器最终链接、模拟精度与交流性能。原 CDC 版历史实测结果保留在独立备份中，不挪用为新 HID 的验证结论。

使用现有“STM32: 只烧录并运行”写入新 ELF 后，重新插拔 MCU USB，再重启本地网页服务器并刷新页面，选择 **ADS1115 Custom HID**。完整接线与运行步骤见根目录 README_USB_HID_CN.md。
