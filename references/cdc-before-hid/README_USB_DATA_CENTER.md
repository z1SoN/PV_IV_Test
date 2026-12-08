# ADS1115 本机网页数据中心

本项目的数据通路：**ADS1115 → I2C1 → STM32F407 → USB FS CDC → Edge/Chrome 网页 → 当前浏览器 IndexedDB**。
网页和静态文件均在本机运行，未部署网站或配置云端存储，不依赖 CDN、账号或第三方服务。

## 启动与接收

1. 在 VS Code 执行任务 **STM32: 只烧录并运行**，自动构建 `build/Debug/ADS1115_TestProject.elf`、下载、校验并复位。也可用 IAR 工程，新增源文件已登记。烧录前先停止 GDB 调试，烧录后等待 USB 重新枚举。
2. 将电脑连接到 **MCU 的 USB FS 数据接口**，对应 PA11=`D−`、PA12=`D+`，并确保共地和供电正确。ST-Link 调试 USB 口不能代替 MCU 数据口；两者是否由板上跳线连接取决于实际板卡。
3. 双击根目录 **`启动数据中心.cmd`**。需要本机 Node.js；当前开发环境已安装。保持命令窗口运行，按 Ctrl+C 停止服务器。
4. 用桌面版 **Microsoft Edge 或 Google Chrome** 打开 **http://127.0.0.1:8765**。
5. 点击 **连接 USB 设备**，在浏览器选择框中选择 `ADS1115 Data Center` / `STM32 Virtual COM Port` 对应串口。关闭其他占用该串口的软件。
6. 页面自动创建一份“真实采集”记录，显示测量 M1～M4 的电压、输入配置、原始码、实时曲线和最新 50 帧。默认分别测量 AIN0～AIN3 对 GND。

“试用演示”可在未接硬件时验证显示、本地保存和导出。**演示记录始终标有 DEMO / 演示，不代表真实测量**。
网页不会自动取得硬件权限；每次选择设备须由使用者操作浏览器授权。

## 在网页选择通道和硬件差分

连接后，在 **测量输入配置** 中给 M1～M4 分别选择输入，再点击 **应用配置**。每个位置独立选择，可混合单端和差分，也可关闭不需要的位置；至少开启一个位置。

| MUX 值 | 输入 |
| --- | --- |
| 0 | AIN0−AIN1 |
| 1 | AIN0−AIN3 |
| 2 | AIN1−AIN3 |
| 3 | AIN2−AIN3 |
| 4～7 | AIN0～AIN3 分别相对 GND |
| 8 | 关闭该测量位置 |

仅开放 [TI 数据手册](https://www.ti.com/lit/ds/symlink/ads1115.pdf) 定义的原生硬件差分，不提供 AIN0−AIN2、AIN1−AIN2 的软件相减。
例如只测 AIN2−AIN3，可设 M1=AIN2−AIN3，M2～M4=关闭。也可将 M1、M2 分别设为 AIN0−AIN1、AIN2−AIN3。

- **应用配置**：固件验证完整命令，在下次扫描开始前切换，并回复实际配置。网页收到匹配的确认才提示成功；超时则提示结果未知，可用“读取设备配置”核实。
- **读取设备配置**：读取设备实际选择并同步下拉框。
- **默认四路单端**：只选择默认项，需再点“应用配置”才能下发。
- 配置只保存在 RAM，MCU 复位后恢复 `[4,5,6,7]`。重新连接网页会从设备帧读取实际配置。
- 数据卡片显示最新一帧的实际输入；数据流和 CSV 逐帧保存配置，历史数据不会被新选择重新命名。切换配置时曲线断开。
- 旧版 v1 固件仍可接收、回看和导出，但通道配置按钮不可用；须烧录新版固件。

差分结果允许为负，但每个 AIN 引脚相对 GND 仍须在 GND～VDD 范围内。本工程按 3.3 V 供电接线；±4.096 V 是 ADC 换算量程，不能据此向输入脚施加负电压。

本次仍为**瞬时电压采集**，未增加交流 RMS、峰峰值或频率计算。转换率已设 860 SPS，取消扫描后延时；各测量位置顺序采样并共享实际速率，均非同步采样。后续交流有效值测量须调整采样时序和处理方法。

## 页面功能与保存范围

- 四通道实时电压、RAW 原始码、可选择显示的曲线，10/30/60/120 秒时间范围。
- 采集状态、有效通道、有效帧接收速率、序号缺口、无效行数量。
- 暂停/继续保存：暂停后仍接收并显示实时信号，但暂停期间的数据不会写入记录，也不会在 CSV 中补回。
- 每份记录单独保存在当前浏览器的 IndexedDB，支持历史回看、CSV 导出和删除。
- 演示和真实采集分别创建记录；断开、再次连接会创建新记录。
- 单份记录最多保存 100,000 帧，到达后暂停保存，可导出并重新连接开始新记录。
- 图表仅缓存最近 6,000 帧，历史回看也只在图表中载入最后 6,000 帧；CSV 导出包含该记录全部已保存帧。

记录时长包括暂停时间。成功接收的数据保留每一帧，按最多 100 帧或约 100 ms 的批次写入 IndexedDB；图表和数据表约 10 Hz 刷新，不抽取或丢弃记录帧。暂停、断开和导出会先提交待写批次。浏览器强制关闭、崩溃或突然掉电可能丢失尚未提交的批次；存储配额不足或事务失败时提示错误并暂停保存，仍可导出已经保存的部分。
使用同一浏览器、同一地址和端口访问记录；`localhost` 与 `127.0.0.1` 是不同来源，浏览器资料目录或隐私窗口之间也不共享数据库。
浏览器清理网站数据、移除资料目录或存储回收可能删除记录；重要结果及时导出 CSV。
当前为单页采集设计，不要在多个页面中同时打开同一设备。

CSV 使用 UTF-8 BOM，文件名包含 `USB` 或 `DEMO`，字段为：

```text
received_at,sequence,device_ms,status,valid_mask,raw0,raw1,raw2,raw3,m1_uv,m2_uv,m3_uv,m4_uv,usb_skipped,config_revision,m1_input,m2_input,m3_input,m4_input
```

`received_at` 是电脑接收时间，导出为 UTC ISO 时间；页面按电脑当前时区显示。`device_ms` 是 MCU 启动以来的毫秒计数。
四通道通过 ADS1115 的 MUX 依次转换，时间戳在一次扫描结束时产生，不代表同步采样。

## 固件 USB 配置

| 项目 | 配置 |
| --- | --- |
| 控制器 | USB_OTG_FS，片上 PHY，Device Only，Full Speed |
| USB 时钟 | 板上 8 MHz HSE，PLLM=8、PLLN=336、PLLQ=7，48 MHz |
| 数据脚 | PA11/DM、PA12/DP，AF10 |
| USB 类 | CDC ACM，Windows 虚拟 COM 口 |
| VID / PID | 沿用 ST 开发示例 `0483:5740` |
| USB 中断 | OTG_FS_IRQn，优先级 6 |
| VBUS sensing | 沿用原工程禁用状态，未占用 PA9；实际供电和 USB 接口电路须符合板卡连接 |
| IN / OUT | 0x81 / 0x01，FS 最大包长 64 字节 |
| 通知端点 | 0x82，单独分配 TX FIFO |
| CDC 线编码 | 网页设置 115200 / 8N1，作为 CDC 控制信息；USB 传输不经过 UART |
| DTR | 浏览器连接时置 1，固件只向配置完成且 DTR=1 的主机发送 |
| 缓冲 | 静态 CDC 类内存、持久 TX 缓冲；禁止在发送完成前改写 |
| 栈空间 | IAR CSTACK 调整为 4 KB，为格式化和 USB 中断留出空间 |

USB CDC 中间件来自本机官方 **STM32Cube FW_F4 V1.28.3** 的 `Middlewares/ST/STM32_USB_Device_Library`。
描述符和 HAL 低层桥接基于官方 `STM324xG_EVAL/Applications/USB_Device/CDC_Standalone` 示例适配；授权文件保留在中间件目录。
该工程直接上传 ADS1115 数据，不包含示例中的 UART 桥接。

上传为非阻塞批量提交：每个扫描仍生成一行 v2 帧，先放入 1536 字节批次缓存，每约 10 ms 或缓存将满时一次提交多行。USB 忙时保留缓存重试，不等待电脑；只有主机未打开、USB 未配置、缓存已满或断开时待发送帧才计入 `usb_upload_skipped`。
未连接时也增加跳过计数，故此字段是自 MCU 启动以来的累计跳过量，不等于当前连接期间的线路丢包。

## 配置命令与上传帧协议 v2

USB CDC 双向 ASCII 文本，以换行分帧；不使用 USB-UART。网页命令：

```text
GET,1\n
CFG,2,0,3,8,8\n
ACK,2,OK,1,0,3,8,8\r\n
```

`GET,id` 读取当前配置；`CFG,id,m0,m1,m2,m3` 应用四个位置的 MUX 值，id 为非零 uint32。配置确认是 8 字段 `ACK,id,status,revision,m0,m1,m2,m3`。
配置验证失败时保持原配置，状态为 `ERR_FORMAT`、`ERR_RANGE`、`ERR_ALL_OFF`；缓存溢出回复 `ACK,0,ERR_OVERFLOW,...`。每次有效 CFG 增加 revision，GET 不增加。复位后 revision=0。

上传 20 个字段，前 15 个与 v1 顺序一致，末尾增加配置版本和四个 MUX：

```text
ADS1115,2,seq,device_ms,status,valid_mask,raw0,raw1,raw2,raw3,uv0,uv1,uv2,uv3,usb_skipped,revision,m0,m1,m2,m3\r\n
```

v2 的 valid_mask bit0～bit3 对应 **测量位置 M1～M4**，关闭的位置不置位，不计采集异常。正常期望有效位由配置计算，例如 `[0,3,8,8]` 对应 mask=3。差分 raw/µV 为有符号值。
USB 中断只缓存命令，主循环解析并在扫描边界一次应用全部选择。确认优先于遥测发送，确认与遥测共享 USB IN 端点；缓存充足时可保留遥测重试。ACK 后仍可能收到旧配置批次，须按每帧携带的 revision/MUX 解读。

## 兼容旧上传帧协议 v1

一行 ASCII CSV，15 个字段，以 CRLF 结束：

```text
ADS1115,1,seq,device_ms,status,valid_mask,raw0,raw1,raw2,raw3,uv0,uv1,uv2,uv3,usb_skipped\r\n
ADS1115,1,42,5000,0,15,10000,20000,0,8000,1250000,2500000,0,1000000,0
```

- `seq`：32 位扫描序号，跳过发送的帧也会递增；网页按序号差统计缺口，并区分回绕、重复和重置。
- `status`：ADS1115_OK=0、ADS1115_ERROR=1、ADS1115_BUSY=2、ADS1115_TIMEOUT=3（与原 HAL 状态数值兼容）。
- `valid_mask`：bit0～bit3 对应 AIN0～AIN3。`15` 表示四路均成功。采集中断后只保留本扫描已成功通道的有效位。
- `raw0..3`：有符号 16 位转换码。
- `uv0..3`：固件按实际 PGA 量程换算的整数微伏，网页除以 1,000,000 显示 V。
- 无效通道的旧值可能仍存在于帧中；网页显示 `—`，导出对应微伏字段留空，原始码保留供诊断，必须结合 `valid_mask` 解读。

接收器不把 USB 的 64 字节包当作完整帧；支持任意拆包/粘包、CRLF，并在遇到超长行或错误格式后重新按换行同步。
格式错误的数据行不进入记录；格式合法但 HAL 状态异常的帧保留在记录中，显示错误状态以供诊断。

## 文件位置

| 路径 | 用途 |
| --- | --- |
| `web/dist/` | 网页静态文件，无构建步骤和外部依赖 |
| `web/server.mjs` | 只监听 127.0.0.1 的静态服务器，不接收或保存测量数据 |
| `web/tests/` | 协议与本机服务器回归测试 |
| `USB_DEVICE/App/` | USB 启动、描述符、CDC 接口 |
| `USB_DEVICE/Target/` | HAL PCD 与 USB Device 库桥接、静态内存配置 |
| `Core/Src/usb_telemetry.c` | v2 采集数据和配置元数据上传 |
| `Core/Src/measurement_control.c` | USB 命令缓存、验证、应用与确认 |
| `tools/test_channel_config.ps1` | COM8 真实设备配置回归测试，测试后恢复默认 |

`.ioc` 已登记 USB_DEVICE/CDC、USB FS 中断和栈大小。
USB glue 中含手工适配代码，**再次用 CubeMX 生成之前先保存当前工程副本**；生成后检查 `usb_device.c` 的静态分配、`usbd_cdc_if.c` 的持久缓冲与 DTR、USB IRQ、IAR 源文件及包含目录，避免生成代码覆盖适配。

## 验证与限制

```powershell
# 固件：ARM C 编译与合并目标文件检查，不生成可烧录固件
.\tools\verify_compile.ps1

# 网页：协议、静态资源及路径边界检查
cd web
node --test tests/*.test.mjs

# 网页启动
node server.mjs
```

本次已完成 ARM GCC 编译检查及合并目标文件检查、网页协议/服务器自动测试、浏览器中演示曲线、暂停保存、历史回看、CSV 导出和刷新后记录持久化验证。
2026-10-26 已通过 `tools/build_firmware.ps1` 完成 GCC 最终链接，并使用 ST-Link 实际烧录、Flash 校验和复位运行。
映像位于 `build/firmware/`，旧程序备份与运行检查见 `build/flash/FLASH_RESULT.md`。
后续 USB 故障排查已完成：按用户确认的 8 MHz 晶振修正 HSE/PLLM，并恢复 BOOT0=0 后硬件复位，Windows 实测枚举为 **USB 串行设备 COM8（0483:5740）**。
从 COM8 读到三帧真实上传数据，均为 `status=0`、`valid_mask=15`，四通道有效；再次硬件复位后仍从 Flash 启动并重新枚举。
另补齐 CDC 通知端点 EP2 的 FIFO 分配和恢复时 PHY 时钟解门控，并明确把中断向量表设到 Flash。
本次 USB CDC 接收由本机串口读取验证，**新版 v2 网页连接真实 COM8 的完整交互验证和 IAR 最终链接未完成**。
细节与原始帧见 `build/usb-debug/USB_FIX_RESULT_20261027.md`。

浏览器接口依据：[Chrome Web Serial 官方文档](https://developer.chrome.com/docs/capabilities/serial)。固件 USB 类实现沿用 [ST 官方 USB Device 库](https://github.com/STMicroelectronics/stm32-mw-usb-device)。

## 通道配置版本实测（2026-10-27）

新版通过 CMake Debug 最终链接，Flash 占用 40,048 字节，已通过 ST-Link 实际下载和 Flash 校验。
真实 COM8 测试覆盖 8 种 MUX、4 路差分组合、关闭位置、错误配置不改变当前选择、跨扫描的分段命令和合并命令，均通过；已恢复默认四路单端。
串口原始记录见 `build/channel-config/serial-test.txt`；网页协议及服务器共 10 项自动测试通过，浏览器演示验证了负差分、关闭位置和全关闭拒绝。
本次未使用已知精密电压源验证模拟精度或交流性能。

## 高速采集版本（2026-10-27，当前版本）

取消扫描后的 100 ms 延时，ADC 配置为 860 SPS，I2C 配置为 400 kHz，使用微秒等待和 OS 状态确认；不需要新增 ALERT/RDY 接线。保留单次转换以保证每个样本是新转换，实际吞吐率低于标称 860 SPS。

最终固件通过 ST-Link 下载和 Flash 校验；COM8 五种配置各连续采集至少 5 秒：单项单端 598.48 次/秒、单项差分 598.80 次/秒、两项差分每项 309.00 次/秒、四项单端每项 157.00 次/秒、四项差分每项 157.01 次/秒。各窗口内错误帧、序号缺口、USB 跳帧增量均为 0。
测试后恢复默认四路单端。原始帧、配置回归和测速脚本结果见 `build/speed-test/`。

单份仍限 100,000 帧：按本板单项速度约 2.8 分钟达到上限，四项约 10.6 分钟；达到后暂停保存，接收和显示继续。图表缓存最近 6,000 帧，单项高速时约覆盖最近 10 秒；CSV 包含全部已保存帧。网页演示生成约 860 帧/秒，用于检查高速显示与保存，不代表板卡真实速度。

USB 批次可能让多帧具有相近的电脑接收时间；分析采样间隔应使用 device_ms，不能用 received_at 推算 ADC 的逐点时序。device_ms 的分辨率仍为 1 ms，记录的是整轮扫描结束时间；此版本未提供同步采样或交流 RMS。
