# PV_IV_Test

基于 **STM32F411CEU6 + ADS1115 + DAC8560 + IRLZ44** 的光伏 / 直流电源 I–V 与 P–V 负载扫描测试平台，包含下位机固件、USB Custom HID + WebHID 上位机网页调试与扫描界面，以及完整的 Altium Designer 硬件设计文件。

> 注：本仓库对应原本地固件工程 `ADS1115_TestProject`，为保证 STM32CubeMX、CMake 与 IAR EWARM 工程配置兼容，内部 `.ioc` 与构建目标名称保持为 `ADS1115_TestProject`。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `Core/`、`Drivers/`、`Middlewares/`、`USB_DEVICE/` | STM32F411CEU6 固件源码与 HAL / USB Custom HID 驱动 |
| `cmake/`、`CMakeLists.txt`、`CMakePresets.json`、`EWARM/` | CMake/GCC 与 IAR EWARM 构建工程 |
| `web/` | 本机 WebHID 调试页与 I–V / P–V 负载扫描网页前端及测试 |
| `hardware/PV_TestBoard/` | Altium Designer 硬件设计文件（原理图、PCB、BOM、CAM、Gerber/钻孔/DRC 输出） |
| `tests/`、`tools/`、`examples/` | 固件单元测试、构建校验脚本与 WebHID 示例 |
| `references/`、`history/` | 官方参考资料与历史封存版本包 |

## 硬件设计（Altium Designer）

硬件工程位于 [`hardware/PV_TestBoard/`](hardware/PV_TestBoard/)：

- 工程文件：`PV_TestBoard.PrjPcb`
- 原理图：`Sheet1.SchDoc`
- PCB 文件：`PCB1.PcbDoc`
- BOM 文档：`PCB_Project_4.BomDoc`、`PCB_Project_4.PrjPcb And PCB_Project_4.XLS`
- 制板输出：`Project Outputs for PV_TestBoard/`（Gerber、钻孔文件、DRC 检查报告）

## 快速开始

1. **编译固件**：使用 VS Code 的 `STM32: Build firmware` 任务（或 CMake Presets / `EWARM/Project.eww`）构建固件，产物位于 `build/Debug/ADS1115_TestProject.elf`。
2. **启动上位机**：运行根目录的 `启动数据中心.cmd` 或执行 `node web/server.mjs`，然后在 Chrome/Edge 打开 `http://127.0.0.1:8765`。
3. **连接硬件**：通过 MCU 原生 USB 接口（PA11/PA12）连接电脑，在网页点击连接 `ADS1115 Custom HID (0483:5750)`。

## 详细文档

- [ADS1115 接线与驱动总览](README_ADS1115.md)
- [调试页面与手动 EN 控制](README_DEBUG_PAGE_CN.md)
- [真实负载扫描与 I–V / P–V 协议说明](README_LOAD_SCAN_CN.md)
- [USB 数据中心与记录说明](README_USB_DATA_CENTER.md)
- [DAC8560 驱动说明](README_DAC8560_CN.md)
- [负载波形发生器说明](README_WAVEFORM_CN.md)
- [STM32F411 移植说明](README_F411_PORT_CN.md)
- [USB Custom HID 协议详解](README_USB_HID_CN.md)
- [VS Code 调试指南](README_VSCODE_DEBUG.md)
