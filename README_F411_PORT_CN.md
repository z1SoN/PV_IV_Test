# STM32F411CEU6 移植说明

**当前版本：固定 AIN0−AIN1 差分、AIN2 与 AIN3 单端，完整帧有效位 0x07。旧可配置固件与上位机已封存。见 [固定接法与历史包](README_FIXED_INPUTS_CN.md)。**

2026-10-31：项目目标由 STM32F407VGT6 改为 **STM32F411CEU6 / UFQFPN48**。初次移植包含 ADS1115 和 USB；2026-11-01 已新增 DAC8560 的 SPI1 驱动，接法、注释阅读路线和验证边界见 [DAC8560 说明](README_DAC8560_CN.md)。

**2026-11-01 最新实板更新：** 用户确认 ADDR 已接 GND，重新探测确认 `0x48` 应答、`0x49` 无应答，主程序已恢复 `ADS1115_ADDRESS_GND` 并重新烧录。详见 [当前通信检查记录](build/ads1115-gnd-check-20261101/RESULT.md)。此前 [0x49 检查记录](build/ads1115-check-20261101/RESULT.md) 与 [首次实板记录](build/f411-validation-20261101/RESULT.md) 保留为当时状态的历史资料。

## 引脚与功能

按用户提供的原理图配置；封装引脚号已与本机 CubeMX 的 `STM32F411C(C-E)Ux.xml` 核对。

| 功能 | MCU 引脚 | UFQFPN48 引脚号 | 本次配置 |
| --- | --- | --- | --- |
| I²C SCL | PB6 | 42 | I2C1 AF4、开漏、400 kHz、无内部上拉 |
| I²C SDA | PB7 | 43 | I2C1 AF4、开漏、无内部上拉 |
| USB D− | PA11 | 32 | USB OTG FS DM、AF10 |
| USB D+ | PA12 | 33 | USB OTG FS DP、AF10 |
| SWDIO | PA13 | 34 | 保留 SWD 调试 |
| SWCLK | PA14 | 37 | 保留 SWD 调试 |
| EN | PA9 | 30 | 推挽输出，上电默认 0 使能；调试页可置 1 关断 |
| DAC SCLK | PB3 | 39 | SPI1 AF5，mode 1，750 kHz |
| DAC DIN | PB5 | 41 | SPI1 AF5，单线发送 |
| DAC /SYNC | PB9 | 46 | 推挽输出，空闲高 |
| RDY | PB1 | 19 | 无上下拉输入，预留，不启用 EXTI |

PA9 经 Q2 控制两路 OPA2334 的 EN。按当前用户要求，PA9 上电默认推挽输出 0（使能），调试页手动置 1 关断。扫描 LOADARM/LOADSTOP 不改写 PA9。USB 的 VBUS 检测保持关闭，PA9 不用作 VBUS 检测。

ADS1115 仍采用 I²C 轮询配置寄存器 OS 位判断转换完成，比较器关闭，不依赖 PB1/RDY。四个测量位置依次转换，网页仍可选择单端、原生差分或关闭。

PB3/PB5/PB9 已用于 DAC；PB12～PB15 的外部 Flash 尚未新增驱动。PB10 和 PB2 不新增应用控制。图中的 PB2 下拉由硬件实现。I²C 使用图中连接到 3.3 V 的 4.7 kΩ 外部上拉。

## 时钟和存储器

用户已确认外部高速晶振为 **8 MHz**。主 PLL 使用 `M=8, N=192, P=2, Q=4`：

- PLL VCO：8 / 8 × 192 = 192 MHz。
- CPU/AHB：192 / 2 = **96 MHz**。
- APB1：48 MHz，APB2：96 MHz。
- USB：192 / 4 = **48 MHz**。
- 电压缩放 Scale 1，Flash 等待周期为 3；按 3.3 V 供电配置。

F411CE 的 Flash 配置为 `0x08000000～0x0807FFFF`（512 KiB），SRAM 为 `0x20000000～0x2001FFFF`（128 KiB），初始栈顶为 `0x20020000`。已删除原 F407 链接布局中的 CCMRAM 区域。器件规格依据 [ST 数据手册](https://www.st.com/resource/en/datasheet/stm32f411ce.pdf)。

器件宏为 `STM32F411xE`。新增的器件头文件以及 GCC/IAR 启动文件直接取自本机 **STM32Cube FW_F4 V1.28.3**，逐字节核对一致。未修改通用 HAL 驱动。

## 工程与固件

- CubeMX：`ADS1115_TestProject.ioc`，含芯片、封装、时钟、USB、I²C、SWD 和预留 GPIO 配置。
- VS Code / CMake：继续使用现有 Debug / Release 预设和构建、调试任务。
- IAR：`EWARM/Project.eww`；已更新器件选择、宏、启动文件、Flash 链接文件和调试时钟。
- 备用 GCC 脚本：`tools/build_firmware.ps1`，使用与 CMake 相同的 F411 启动文件及 Flash 链接文件。

主要输出为 `build/Debug/ADS1115_TestProject.elf`、`.hex`、`.bin`，现有 VS Code 烧录任务指向这个 ELF。Release 输出在 `build/Release/`，备用脚本输出在 `build/firmware/`。BIN 的烧录起始地址为 `0x08000000`；HEX/ELF 自带地址。

USB 的 VID/PID、64 字节报告、协议版本和 CFG/GET/ACK 命令保持原样，网页仍选择 **ADS1115 Custom HID**。新 MCU 的 UID 不同，因此 USB 序列号会变化，网页可能需要重新选择设备。网页设备名称已更新为 STM32F411。

旧配置备份：`build/f411-port/before-f411.zip`，内含本次修改前的工程配置、相关源码、原 F407 启动文件及链接文件。`references/` 和其他旧验证目录保留为历史资料，不能作为 F411 上板结果。

## 已完成的验证与边界

- CMake Debug / Release：GCC 14.3.1 编译、链接及 ELF/HEX/BIN 导出通过。
- 备用 GCC 构建：GCC 13.3.1 编译、链接通过；应用代码保留 `-Wall -Wextra -Werror`。
- `tools/verify_compile.ps1`：35 个 C 源文件编译及合并链接通过。
- `tests/run.ps1`：1536 个配置/地址组合、错误恢复、符号/量程换算、HAL 适配和 DWT 延时测试通过。
- `tests/run_hid.ps1`：实际 ST HID 类与报告编解码、队列、命令、重连等软件回归测试通过。
- 三套 ELF 均检查了全部 57 个有效外设中断入口及其余保留项、USB 中断绑定、栈顶、实际分配区段和下载地址；均在 F411 的真实存储范围内。

编译时，GCC 13 对命令解析中的局部字节变量报出可能未初始化告警，已显式初始化为 0；原有“有可用数据才处理”的判断保持不变，相关 HID 回归测试通过。

| 构建 | Flash 使用量 | RAM 静态及预留使用量 |
| --- | --- | --- |
| CMake Debug | 26,188 B | 9,720 B（含 4 KiB 栈、512 B 堆预留） |
| CMake Release | 22,472 B | 9,720 B（含同上预留） |

详细固件 SHA256、向量与地址核对记录见 `build/f411-port/target-verification.txt`，可运行 `python build/f411-port/verify_target.py` 重查现有产物。

上述软件验证是 2026-10-31 的移植阶段记录；2026-11-01 的最新实板状态见本文开头。地址不匹配已修正，短时连续采样通过；Windows 已识别 `0483:5750` HID 设备。**端到端 WebHID 采集、长时间稳定性、IAR 最终编译链接和测量准确度仍未完整验证。** 未用 CubeMX 重新生成整套代码；`.ioc` 器件和引脚已与安装的 MCU 数据库核对。全部四个测量位置启用且读取成功时，完整帧的有效位应为 `0x0F`。
