# TI 官方 ADS1115 例程与当前 STM32 驱动比较

核对日期：2026-10-27。

结论：当前驱动的 MUX、PGA、DR 位编码与 TI 官方 ADS1115 定义一致；核对了 384 种单次转换组合，未发现配置字差异。单次转换的核心流程也一致。两者的主要区别在平台适配、功能范围、等待策略和错误处理，不能仅凭“官方例程”判断测量精度或实际吞吐率更高。

本次完成下载、源码审查及静态编码核对；没有替换/编译进正在运行的固件，没有烧录或执行 TI 驱动的实机 A/B 测试。

## 1. 来源及下载内容

- [TI ADS1115 产品页](https://www.ti.com/product/ADS1115) 的 `ADS1115-C-EXAMPLE-CODE / View on GitHub` 直接链接到 [官方仓库 ADS1115 目录](https://github.com/TexasInstruments/precision-adc-examples/tree/main/devices/ads1115)。
- 固定仓库版本：[f8b24dd838da6f82fdff6428bbefd12ce93e8bd3](https://github.com/TexasInstruments/precision-adc-examples/tree/f8b24dd838da6f82fdff6428bbefd12ce93e8bd3/devices/ads1115)。这是仓库快照版本；目录 README 的例程发布记录为 1.0.0 / 2021-04-26。
- 官方原文件放在 `ti-ads1115-official/`：`ads1115.c`、`ads1115.h`、`hal.c`、`hal.h`、`README.md`，另保留仓库 LICENSE 和根 README。
- `DOWNLOAD_MANIFEST.json` 保存下载 URL、commit 和逐文件 SHA256；已复核 7 个原始下载文件的摘要。官方源码未作修改。
- `ti-ads1115-review/current-snapshot/` 保留本次比较的当前工程源码快照。

TI README:23、49、77、83 明确说明需要适配 HAL，示例测试平台为 MSP432E401Y / Code Composer Studio，强调它不是充分验证的量产软件，也未做性能优化。

## 2. 逐项比较

| 项目 | TI 官方例程 | 当前工程 | 结论 |
| --- | --- | --- | --- |
| 平台 | TI Drivers / MSP432E4，ADS 层与 hal.c 分文件 | STM32F4 HAL 直接在 ads1115.c 中调用 | 当前可用于现有 F407；官方需移植 |
| 器件地址 | hal.c 的 slaveAddress 使用固定 7 位 0x48 | handle 支持 0x48～0x4B，调用 STM32 HAL 时左移一次 | 0x48 与 HAL 参数 0x90 是接口约定差异，不是总线地址错误 |
| 寄存器访问 | 指针字节 + 2 字节数据，MSB 在前 | HAL_I2C_Mem_Read/Write，8 位指针、16 位 MSB 在前 | 数据格式一致 |
| MUX | 4 个单端、4 个原生差分配置常量 | 相同 8 项枚举，写入位 14:12 | 一致，没有软件相减代替硬件差分 |
| PGA | ±6.144/4.096/2.048/1.024/0.512/0.256 V | 相同 6 个有效配置 | 一致 |
| DR | 定义 ADS1115 宏后为 8～860 SPS | 明确列出 ADS1115 的 8～860 SPS | 一致；移植官方代码时要选对器件宏 |
| 配置保存 | 静态 registerMap[4]，单设备状态 | 每个 handle 保存地址、增益、速率与已知空闲状态 | 当前结构更易区分多个器件，但调用仍不能并发 |
| 启动 | 可选 delay_ms(50)，恢复缓存、读回 CONFIG | delay_ms(2)，探测地址、写入工作配置、等待空闲、读回非 OS 位校验 | 初始化范围和可选稳定时间不同 |
| 单次采集 | readData：OS=1 → 预等待 → 轮询 OS → 读 CONVERSION | ADS1115_Read：必要时确认前次已结束 → OS=1 → 预等待 → 轮询 OS → 读 CONVERSION | 核心机制一致 |
| 860 SPS 预等待 | delayBeforeRead 的 ADS1115 单次分支为 758 µs | 900000/860+30=1076 µs | 当前预等待更长；均仍依赖 OS 确认完成 |
| OS 轮询 | readData 的 do/while 没有显式转换超时 | HAL tick 轮询超时，失败返回 HAL_TIMEOUT；每次 I2C 另有 20 ms 超时 | 当前错误退出路径更明确 |
| 写回校验 | 同时提供读回校验和不校验的写接口；readData 自己直接写再查 OS | Init 校验 CONFIG；每次采集只确认 OS，不逐项比对 MUX/PGA/DR | 不是“官方每个样本均校验所有配置位” |
| 原始码符号 | readData 返回 int16_t；另有 signExtend 返回 int32_t | 显式按 16 位二补码解码到 int16_t | 正常目标平台上的数值含义相同 |
| 电压换算 | 下载的驱动文件主要返回原始码，没有完整电压换算接口 | V=raw×FSR/32768；USB 按同样比例产生整数 µV | 当前额外提供换算，不是按 65535 除 |
| 连续模式 | 提供 MODE_CONT、start/stop 和直接读转换寄存器接口 | 只实现单次转换，不提供连续模式 API | 当前吞吐率受每次启动和通信开销限制 |
| ALERT/RDY | hal.c 含 GPIO 中断旗标、等待框架 | 未接入就绪脚，采用 OS 轮询 | 官方 readData 本身仍是 OS 轮询，不会自动变成 RDY 采样 |
| 比较器/阈值 | 具有完整位定义及阈值寄存器访问能力 | 固定禁用比较器，未提供阈值 API | 当前是项目所需功能子集 |
| 复位 | 提供 resetDevice 入口，需核查其 HAL 实现 | 不提供 General Call Reset；错误后由应用重新初始化 | 不能把“重新初始化”称为芯片复位 |
| 返回错误 | 多处 TODO；部分读函数在通信失败时也返回数值 0 | HAL 状态与 raw 分离，失败不改 raw，应用结合 valid_mask | 当前能够区分“读到 0”和“读取失败” |
| 扫描与 USB | 官方目录没有本项目上位机应用 | main.c 调度四个位置，USB 遥测记录 MUX/有效位/配置版本 | 属于应用层差异，不是 ADC 差分算法差异 |

## 3. 已验证的配置字

核对条件：OS=1，MODE=单次，比较器关闭，8 种 MUX × 6 种 PGA × 8 种 DR = **384 种组合**。检查脚本从当前头文件枚举及源文件位移表达式取值，与 TI 头文件 ADS1115 分支的独立常量组合比较，差异为 **0**。

| 输入 | ±4.096 V、860 SPS、启动单次转换配置字 |
| --- | --- |
| AIN0−AIN1 | 0x83E3 |
| AIN0−AIN3 | 0x93E3 |
| AIN1−AIN3 | 0xA3E3 |
| AIN2−AIN3 | 0xB3E3 |
| AIN0−GND | 0xC3E3 |
| AIN1−GND | 0xD3E3 |
| AIN2−GND | 0xE3E3 |
| AIN3−GND | 0xF3E3 |

静态核对程序及结果：`ti-ads1115-review/verify_reference.py`、`CHECK_RESULT.json`、`register-comparison.json`。
这项检查不是执行 C 驱动或实机测试，也不验证模拟精度、I2C 波形或板卡接线。

复核命令：

```powershell
python -X utf8 references/ti-ads1115-review/verify_reference.py
```

## 4. 当前驱动确实需要改进的地方

1. **DWT 延时缺少失效兜底。** `Core/Src/ads1115.c:14–18` 的等待依赖 CYCCNT 持续递增；Init 在 109–110 行启用它，却没有检查计数是否真的运行。如果 DWT 不可用或被其他代码关闭，循环不能退出。现有 F407 曾经实测运行正常，不代表此路径已故障注入验证。
2. **平台耦合较重。** STM32 HAL 和 DWT 都位于 ADC 源文件内；可借鉴官方把 I2C/延时放进独立平台层，方便换芯片与单元验证。
3. **功能范围有限。** 尚缺连续模式、RDY、阈值比较器、General Call Reset。需要这些功能时应明确增加接口和实机验证，不能仅切换 MODE 位便宣称持续采样没有重复/丢失。
4. **转换等待不是整次 Read 的硬实时上限。** 当前轮询阶段有超时，但预等待、前次状态检查和每笔 I2C 的超时另计；若需要严格时间预算应按整条调用链处理。
5. **可增加诊断模式的配置读回检查。** 当前正常采集只检查 OS。可在配置改变时验证非 OS 位，而不必对每个高速样本增加读回开销。官方的带校验写接口可作为参考。

## 5. 官方源码移植时也要逐项核查

这些是固定版本源码的静态观察，不是已经在本板执行官方代码得到的故障结论。

- `ads1115.h:196–216` 使用 `#ifndef ADS1115` 区分速率表。应定义 `ADS1115`，否则走 ADS1015 类速率分支。
- `ads1115.c:37–41` 包含 `evm/ADS1115.h`、TI 专用头和 `settings.h`；官方 ADS1115 目录未附该 settings.h。`hal.c` 还依赖 `g_I2Chandle`、`ALERT_CONST`、`getSysClockHz()` 等平台符号；需要完整适配，不能只更换函数名。
- `ads1115.c:272–312` 的 readData 在通信失败时返回 0；OS 成功读取但始终不完成时，循环没有显式超时。
- `ads1115.c:175–221` 的 writeSingleRegister：返回 0 既可能是校验通过，也可能走了通信失败分支，移植时应统一状态语义。
- `ads1115.c:235–263` 的 writeSingleRegisterNoRead 无论目标 address 是哪个寄存器，都会更新 CONFIG 缓存；如果用于阈值寄存器，需修正缓存更新对象。
- `resetDevice()` 在 `ads1115.c:515` 调用 `sendI2CData(0x00, ..., 1)`，但所附 `hal.c:334–359` 把这个参数当寄存器指针，并把从地址固定为 0x48。按该源码组合推导，发出的是对 0x48 写指针 0x00 和数据 0x06，不是 [数据手册规定的 General Call 地址 0x00 + 命令 0x06](https://www.ti.com/lit/ds/symlink/ads1115.pdf)。迁移复位接口时必须核查实际总线事务。
- signExtend 使用有符号左移和右移，对 C 语言可移植性有要求；目标 ARM 平台上常见的预期语义是二补码符号扩展。当前实现显式减 65536，避免依靠负数右移来表达该转换。

## 6. 与前面测量现象的关系

两套代码都通过芯片 MUX 实现差分，都不会自动去直流或让输入脚获得负电压容限。AIN3 接 ADC GND 时，AIN2−AIN3 与 AIN2 单端理想上相同，这不是本驱动把两种模式混为一谈。

本次未找到 MUX/量程/速率编码、大小端或原始码符号处理上的静态差错来解释前面的削顶或幅值偏差；但尚未完成“同一输入、同一配置、分别运行两套驱动”的硬件对照，因此不能据此排除全部驱动/硬件问题。
