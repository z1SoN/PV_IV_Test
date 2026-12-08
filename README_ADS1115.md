# STM32F411CEU6 + ADS1115 HAL I2C 例程

本工程已移植为 STM32F411CEU6（UFQFPN48）、STM32F4 HAL1，提供 CMake/GCC 与 IAR EWARM 工程。
芯片移植、引脚和验证状态见 [F411 移植说明](README_F411_PORT_CN.md)。
DAC8560 已加入 SPI1 驱动，详细中文注释、接口用法和实板两点输出验证见 [DAC8560 说明](README_DAC8560_CN.md)。
负载扫描默认真实 I–V 实测，DAC 终点由用户设置；当前 3.3 V 控制供电，IRLZ44 带散热片，先小功率测试。新版 I/V/P 保护代码已构建，按用户要求保留调试、尚未烧录。见 [负载扫描说明](README_LOAD_SCAN_CN.md)。
ADS1115 现已拆分为平台无关核心与 STM32 HAL 适配层，`main.c` 固定三项测量：AIN0−AIN1 差分、AIN2 单端、AIN3 单端。当前功能与历史包见 [固定接法说明](README_FIXED_INPUTS_CN.md)。
移植接口、初始化示例与测试方法见 [平台解耦说明](README_ADS1115_PORTING.md)。
刚学 C 可从 [初学者逐句讲解](README_C_BEGINNER_CN.md) 开始；熟悉基本语法后，再看 [一次差分测量的实现总览](README_IMPLEMENTATION_CN.md)。

当前 USB 已改为 **自定义 HID + WebHID**；官方例程、逐字节协议和中文初学者讲解见 [HID 对照学习](README_USB_HID_CN.md)。

## 默认配置与接线

| 项目 | 当前设置 |
| --- | --- |
| 外设 | I2C1，STM32 作为主机，阻塞式 HAL API |
| SCL | PB6，AF4，开漏 |
| SDA | PB7，AF4，开漏 |
| 总线时钟 | 400 kHz 配置，7 位地址 |
| ADS1115 地址 | 当前实板地址 `0x48`，对应 ADDR 接 GND |
| ADC 模式 | 单次转换，轮询 OS 位等待完成 |
| PGA 满量程 | ±4.096 V，125 µV/LSB |
| 转换速率 | 860 SPS，单次转换连续触发 |
| 采样输入 | 固定 AIN0−AIN1 原生差分、AIN2−GND、AIN3−GND；网页不能更改 |
| 比较器 | 禁用，ALERT/RDY 可不接 |

按本例接线：ADS1115 VDD 接 **3.3 V**，GND 与 STM32 共地，SCL 接 PB6，SDA 接 PB7，ADDR 接 GND。2026-11-01 用户确认 ADDR 已接地后，重新实板探测确认 `0x48` 应答、`0x49` 无应答，固件默认值已同步。见 [本次通信检查](build/ads1115-gnd-check-20261101/RESULT.md)。
SCL、SDA 各用一个外部上拉电阻接 **3.3 V**，短线可从 4.7 kΩ 开始，实际按总线电容和上升时间检查；若模块已有上拉，先确认其阻值和上拉电源，避免盲目并联。
GPIO 保持 `GPIO_NOPULL`，STM32 内部弱上拉不代替总线外部上拉。
ADS1115 VDD 就近放置 100 nF 去耦电容。

**±4.096 V 是 ADC 的换算量程。3.3 V 供电时，AIN 引脚正常工作电压仍只能在 GND～3.3 V 内。**
较高电压先通过合适的前端分压；输入电源和数字上拉均按上述 3.3 V 条件连接。本例未配置 5 V ADS1115 的电平转换。
测试时将待测输入接稳定电压或 GND，未连接而悬空的输入读数没有测量意义。

ADDR 的其他选择如下；修改 `main.c` 中的 `ADS1115_EXAMPLE_ADDRESS` 即可：

| ADDR 接法 | 7 位地址 | 驱动宏 |
| --- | --- | --- |
| GND | 0x48 | `ADS1115_ADDRESS_GND` |
| VDD | 0x49 | `ADS1115_ADDRESS_VDD` |
| SDA | 0x4A | `ADS1115_ADDRESS_SDA` |
| SCL | 0x4B | `ADS1115_ADDRESS_SCL` |

驱动接收未左移的 7 位地址，在 STM32 适配层调用 HAL 时左移一次。
当前默认地址 `0x48` 传入 HAL 后为 `0x90`；不要向 `ADS1115_Init()` 传入已经左移的 `0x90`。

## 例程行为与调试

打开 `EWARM/Project.eww`，选择 `ADS1115_TestProject` 配置进行编译、下载和调试。
已按用户确认的板上晶振修正为 **8 MHz HSE → 96 MHz SYSCLK**，PLLM=8、PLLN=192、PLLP=2、PLLQ=4，USB 为 48 MHz。

启动后，驱动探测地址，写入配置并回读校验。每次读取遵循：

1. 确认上一次转换已结束。
2. 向配置寄存器写入目标 MUX、PGA、数据速率、单次模式和 OS=1。
3. 等待启动时间后轮询 OS，直到 OS=1；转换超时或总线错误时返回独立的 `ADS1115_Status`。
4. 读取转换寄存器，按 MSB 在前、16 位二进制补码解码，然后换算电压。

当前三项测量的启动配置字依次为 `0x83E3`（AIN0−AIN1）、`0xE3E3`（AIN2）、`0xF3E3`（AIN3）。
寄存器地址指针是 **8 位**，寄存器内容是 **16 位**；通过 `HAL_I2C_Mem_Read/Write()` 完成。
读取时 HAL 自动生成指针写入、重复 START 和两字节接收。

调试器 Watch 中观察：

| 变量 | 含义 |
| --- | --- |
| `measurement_config` | 四个测量位置的 MUX 选择及配置版本，USB 命令在扫描边界应用 |
| `ads1115_raw[0..3]` | M1～M4 最近一次成功读取的有符号原始码，结合当前配置解读 |
| `ads1115_voltage[0..3]` | 对应单端或差分电压，单位 V；不包含外部分压比或标定 |
| `ads1115_status` | ADS1115_OK=0，ADS1115_ERROR=1，ADS1115_BUSY=2，ADS1115_TIMEOUT=3 |
| `ads1115_i2c_error` | 最近一次操作后的 HAL I2C 错误位，定义见 HAL I2C 头文件 |
| `ads1115_valid_mask` | bit0～3 对应 M1～M4 成功位；关闭位置不置位，默认全开正常时为 `0x0F` |
| `ads1115_scan_count` | 完整成功扫描次数 |
| `ads1115_error_count` | 因错误进入重新初始化分支的次数 |

每轮扫描开始清空有效位；只有读取成功才更新对应通道的数据。
若后续通道失败，先前通道的有效位会保留到下一轮开始；失败通道可能仍显示旧数值，应同时检查状态和有效位。
已取消扫描后的 100 ms 延时；860 SPS 是 ADC 的标称转换率。四个测量位置依次转换，共享实际吞吐率，**并非每项均以 860 次/秒刷新，也不是同步采样**。平台解耦前本板实测单项约 599 次/秒，两项各约 309 次/秒，四项各约 157 次/秒，已包含 I2C、转换等待和上传处理开销；本次解耦后尚未复测吞吐率。
错误后延时约 1 秒重新探测和配置。未接器件不会进入 `Error_Handler()` 死循环；若总线线路一直被拉低，仍需排查接线或复位外设，本例未实现 GPIO 总线解锁。

本例结果可通过调试器查看，也会通过 USB FS HID 上传到本机网页。使用方法与通信格式见 [网页数据中心说明](README_USB_DATA_CENTER.md)。

## 调整采集方式

在 `main.c` 的 USER CODE PD 区修改默认地址、增益和速率。
支持全部 8～860 SPS 速率和 ±6.144/4.096/2.048/1.024/0.512/0.256 V 量程。
驱动会按数据速率和 -10% 速率容差计算转换等待上限，I2C 单次传输另有 20 ms 超时。
换算公式是 `V = raw × FSR / 32768`，不要除以 65535。

单通道调用：

```c
int16_t raw;
float volts;
if (ADS1115_ReadSingleEnded(&ads1115, 0U, &raw) == ADS1115_OK)
{
  volts = ADS1115_RawToVolts(raw, ads1115.gain);
}
```

差分调用可使用 `ADS1115_Read(&ads1115, ADS1115_MUX_DIFF_0_1, &raw)`；
另外支持 AIN0-AIN3、AIN1-AIN3、AIN2-AIN3。差分电压允许为负，但各 AIN 引脚电压仍需处于供电范围内。
驱动在主循环中阻塞等待一次新转换，通过平台回调完成延时，再读 OS 位确认转换完成。STM32 适配层在绑定端口时启用 DWT，关闭或停转时兜底到 HAL 毫秒延时；SysTick/USB 中断须保持运行，系统时钟应已配置且 SystemCoreClock 正确。初始化仍有上电延时。不能在中断中调用，也不能并发访问同一个 ADS1115。

## 文件与重新生成工程

- `Core/Inc/ads1115.h`：地址、量程、速率、输入枚举和驱动 API。
- `Core/Src/ads1115.c`：平台无关的寄存器操作、配置验证、转换状态轮询和电压换算。
- `Core/Inc/ads1115_stm32.h`、`Core/Src/ads1115_stm32.c`：STM32 HAL 与 DWT/SysTick 适配。
- `Core/Src/main.c`：四通道使用例程，新增内容放在 USER CODE 区。
- `ADS1115_TestProject.ioc`：显式记录 400 kHz、7 位地址和 GPIO 无内部上拉。
- `EWARM/ADS1115_TestProject.ewp`：已加入 `ads1115.c` 与 `ads1115_stm32.c` 编译项；CMake 同步更新。

CubeMX 重新生成时保持 Keep User Code 开启。自定义驱动文件应保留；生成后确认 IAR 工程仍包含 `Core/Src/ads1115.c` 与 `Core/Src/ads1115_stm32.c`。

## 本机检查

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\verify_compile.ps1
# 编译器不在 PATH 或默认安装目录时：
# .\tools\verify_compile.ps1 -Compiler '实际路径\arm-none-eabi-gcc.exe'
```

脚本使用 ARM GCC 编译 IAR 工程列出的全部 C 源文件，严格检查新增应用代码；未修改的 ST HAL 文件仅豁免未使用参数警告。
输出位于 `build/verify/`。这是编译检查，不包含 IAR 链接、烧录、实际器件应答或示波器时序验证。

通信及寄存器依据：[TI ADS1115 数据手册，SBAS444E](https://www.ti.com/lit/ds/symlink/ads1115.pdf)，第 7.4、7.5、8.1 节。

高速版 CMake Debug 使用 `-Og -g3` 保留调试符号并减少未优化开销；部分局部变量可能被优化。速度实测及原始帧见 `build/speed-test/RESULT.md`。
