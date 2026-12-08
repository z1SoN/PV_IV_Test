# 从官方 CustomHID 例程到 ADS1115 网页采集

2026-11-01 新增：实时监测页支持 DAC8560 输出设置、归零和查询，通过现有 HID 信封发送 `DACGET`/`DACSET`。ADC 接法保持固定、实时数据默认不记录，负载保持禁能。具体格式与行为见 [DAC8560 驱动及网页控制](README_DAC8560_CN.md)。

> 版本说明：本文的可配置四位置流程属于已封存历史版；当前程序固定 AIN0−AIN1 差分、AIN2/AIN3 单端，CFG 不可修改。当前接法、验证结果及历史包见 [固定接法说明](README_FIXED_INPUTS_CN.md)。

本工程现在使用 **STM32 原生 USB FS → 自定义 HID → 网页 WebHID**。电脑不再给这个固件分配 COM 口。I²C 和 ADS1115 驱动保持原来的分层；更换的是 STM32 与电脑之间的通信实现。

这是针对 C 初学者的阅读说明。请始终带着一个具体例子：M1 测 AIN2−AIN3，其他位置关闭，ADC 返回 8192，网页应显示 1.024 V。每经过一个函数，只问：它拿到什么、把什么存在哪里、下一步谁来取。

## 1. 官方原版、迁移版、旧版分别在哪里

| 目录 | 内容 | 是否参与当前编译 |
| --- | --- | --- |
| `references/st-customhid-official/` | 从 ST 官方仓库下载的原始文件，保留原字节与版权 | 否 |
| `references/ST_CUSTOMHID_OFFICIAL_94cae6e8.zip` | 原版压缩包与下载清单 | 否 |
| `references/st-customhid-review/` | 差异文件、迁移源码快照、校验结果、中文对照说明 | 否 |
| `references/cdc-before-hid/` | 本次修改前的 CDC 固件/网页/文档/构建配置备份 | 否 |
| `USB_DEVICE/App/usbd_customhid_if.c` | 当前项目的 HID 描述符、收发队列、连接处理 | 是 |
| `Core/Src/hid_protocol.c` | 当前项目的报告编码，不依赖 STM32 HAL | 是 |
| `web/dist/hid-protocol.js` | 网页端报告编码/解码 | 浏览器加载 |
| `web/dist/hid-transport.js` | 网页端打开、发送、接收、断开 | 浏览器加载 |

ST 原例程来自 [STM32CubeF4 v1.28.3 / STM324xG_EVAL / CustomHID_Standalone](https://github.com/STMicroelectronics/STM32CubeF4/tree/94cae6e83f00e276a11957e7833c01ac3d0bd7af/Projects/STM324xG_EVAL/Applications/USB_Device/CustomHID_Standalone)，固定提交 `94cae6e83f00e276a11957e7833c01ac3d0bd7af`。下载来源、字节数和 SHA-256 均在 `DOWNLOAD_MANIFEST.json`。该目录保留了整个官方应用目录和 CustomHID 类目录；其工程仍依赖完整 STM32CubeF4 包和官方评估板，不是适用于本板接线的另一个可直接烧录固件。

官方例程演示 LED、按键与板载 ADC；我们借鉴的是 HID 描述符、类注册、发送、接收回调。没有把评估板的晶振、GPIO、ADC/DMA 和 LED 配置直接搬到本板。

网页 API 依据 [Chrome 官方 WebHID 文档](https://developer.chrome.com/docs/capabilities/hid)：`requestDevice()` 选择设备，`open()` 打开，`sendReport()` 发 Output，`inputreport` 事件收 Input。这个文档用游戏手柄举例，我们按相同 API 连接自定义采集设备。

## 2. 先把硬件、设备类型、数据内容分开

```text
硬件：PA11/PA12 + STM32 USB OTG FS + USB 数据线
设备类型：Custom HID，告诉 Windows 用系统 HID 驱动
应用数据：我们定义的 64 字节报告，里面才有通道、原始码、配置命令
网页接口：WebHID，允许网页经用户授权访问这个 HID 接口
```

HID 描述符好比先交给电脑的一张表，说明“我会发 64 字节，也会收 64 字节”。描述符本身不是每次采样的数据。实际采样到达时，电脑已经知道该按多大的报告接收。

本工程不使用键盘/鼠标用途；Usage Page 为 `0xFF00`，Usage 为 `1`。设备接口类为 `0x03`，设备描述符本身的 class 为 0，表示具体类别看接口。当前开发标识沿用 ST 示例的 VID `0483`，PID 换成 HID 示例标识 `5750`，产品名称为 `ADS1115 Custom HID`。这些是开发示例标识，不能作为自己产品已取得的 VID/PID。

没有 Report ID 条目，因此 WebHID 调用 `sendReport(0, bytes)`。这里第一个参数 `0` 是 API 要求的编号参数，不需要再塞进 `bytes[0]`。`bytes[0]` 已经用于我们的消息类型。

## 3. 为什么改成二进制报告

原 CDC 实现把数值转为几十到上百个 ASCII 字符，然后按换行分帧。HID Full Speed 的本项目端点设为每包 64 字节、轮询间隔 1 ms。一个 64 字节 Input 报告容纳一次完整扫描，避免一帧文本占用好几个报告。

按每毫秒一个 64 字节报告估算，排程能力为 1000 报告/秒、64000 字节/秒；860 次扫描/秒对应 55040 字节/秒。这只是所选端点配置的容量估算，不是已经实测保证的网页吞吐。ADS1115 的单次转换、I²C 读写、多位置顺序扫描仍影响实际速度。

二进制并不等于“只能传 0 和 1 的字符”。例如整数 8192 可以用两个字节 `00 20` 保存，不必先变成字符 `'8' '1' '9' '2'`。

## 4. 64 字节报告的准确布局

所有多字节整数都用小端排列。下表的下标从 0 开始，和 C 数组、DataView 一样。

**采样 Input 报告：**

| 字节下标 | 长度 | 内容 |
| --- | --- | --- |
| 0 | 1 | 类型 `0x01`，采样 |
| 1 | 1 | HID 信封版本 `1` |
| 2 | 1 | ADC 状态：0 成功、1 错误、2 忙、3 超时 |
| 3 | 1 | 有效位 mask，bit0～3 对应测量位置 M1～M4 |
| 4～7 | 4 | uint32 扫描序号 |
| 8～11 | 4 | uint32 扫描完成时的毫秒时间 |
| 12～15 | 4 | uint32 未提交采样帧累计数 skipped |
| 16～19 | 4 | uint32 配置版本 revision |
| 20～23 | 4 | 四个位置的 MUX，0～7 选择输入，8 关闭 |
| 24～31 | 8 | 四个 int16 原始码，每个占 2 字节 |
| 32～47 | 16 | 四个 int32 微伏值，每个占 4 字节 |
| 48～59 | 12 | 预留，当前为零 |
| 60～63 | 4 | uint32 连接编号 token |

**ACK Input / 命令 Output 报告：**

| 下标 | 内容 |
| --- | --- |
| 0 | ACK 是 `0x02`；命令是 `0x03` |
| 1 | 版本 1 |
| 2 | 有效文本长度，1～57 |
| 3 开始 | 对应长度的 ASCII 文本，剩余空间补零 |
| 60～63 | 本次连接编号 |

控制 Output 报告的类型还包括 START=`0x10`、STOP=`0x11`、KEEPALIVE=`0x12`。这些报告没有文本，其他位置为零，只填写版本和连接编号。

Input/Output 是 HID 的传输方向；采样/ACK/CFG 是我们定义的应用内容。不能把这两套分类混成同一件事。

## 5. 从 8192 追到网页上的 1.024 V

假定 M1 为 MUX 3，其他位置 8，配置版本 1，序号 100，扫描时间 2500 ms。

### 5.1 主循环得到 raw

```c
int16_t raw;
ADS1115_Read(&ads1115, ADS1115_MUX_DIFF_2_3, &raw);
```

这段只是说明调用含义，真实主循环从配置数组取枚举值。`&raw` 是 raw 的地址，Read 通过它写入 8192。读成功后，main 复制到 `ads1115_raw[0]`，并把有效位 bit0 设为 1。

注意：I²C 从 ADS1115 读寄存器时是高字节在前，所以芯片给的是 `20 00`。这是 ADC 的 I²C 格式。我们随后定义 HID 用小端，上传同一个数时是 `00 20`。两个接口分别有自己的字节顺序，不要以为整个系统必须始终相同。

### 5.2 编码器写入数组

```c
uint8_t report[64];
HID_EncodeSample(report, ...);
```

这表示创建一个有 64 个元素的字节数组，然后把数组首元素的地址交给编码器。参数中的 `report` 不会自动复制整个数组；编码器直接往调用者提供的地址写。

编码器先执行 `memset(out, 0, 64)`，把整份信封清零，然后逐个填字段。`out + 24` 表示从报告起点向后走 24 个字节；不是把下标 24 的值加到指针上。

8192 为 `0x2000`。写入步骤为：

```text
低 8 位：0x2000 转 uint8_t，保留 0x00 → report[24]
高 8 位：0x2000 >> 8，得到 0x20     → report[25]
```

微伏值的计算仍为：

```text
8192 × 4096000 / 32768 = 1024000 µV = 1.024 V
```

先把原始码转为 `int64_t` 再乘量程，防止乘法中间结果溢出。随后转成 `int32_t`，把微伏值放进下标 32～35。不能先溢出再扩大类型。

### 5.3 为什么不能直接发送结构体

结构体成员之间可能有编译器插入的空隙，且不同平台的整数排列约定可能不同。我们显式写每个偏移，电脑就能按同一张表读取，不必猜 C 编译器怎样摆放成员。

### 5.4 浏览器还原

```js
const raw0 = view.getInt16(24, true);
const uv0 = view.getInt32(32, true);
const volts = uv0 / 1e6;
```

第一个参数是字节下标；`true` 指定小端。`getInt16` 的 Int 表示有符号，所以 `00 80` 被还原为 −32768，而不是 +32768。

无效位对应的 volts 转成 `null`，不显示为 0 V。0 V 也可能是真实测量，不能拿它代表失败。

## 6. 三块发送内存为何都需要

```text
report[64]：本次调用临时生成
    ↓ memcpy
queue[16][64]：保存尚未提交的报告
    ↓ USB 空闲时 memcpy
tx_buffer[64]：硬件传输期间保持不变
```

局部 report 在函数返回后就结束生存期。因此 `USB_HID_Queue()` 返回前必须完成复制。队列里有 16 个位置，每个位置保存整份字节副本，不能只保存那个即将失效的指针。

队列元素交给硬件前，还会复制到独立的静态 tx_buffer。这样队列读索引可以向前移动，腾出的位置可以接收新数据，而正在发送的内容不会被新入队覆盖。

`static` 只保证内存长期存在，不保证内容不被改写。只有类驱动处于 `CUSTOM_HID_IDLE` 时才写 tx_buffer；提交后变成 BUSY，IN 完成时才恢复 IDLE。

队列满时不无限等待。新采样入队失败，跳过计数加一；ACK 保留在 measurement_control 的回复缓冲中，下轮再试。不能因为 USB 忙就关中断一直等：完成事件本身也需要中断。

主循环与 USB 中断都可能操作队列，所以索引更新使用短临界区。保存原 PRIMASK，结束后恢复原值；如果调用者本来关着中断，不能擅自打开。

## 7. 谁告诉我们上一份报告已经发完

```text
USB OTG FS 中断
 → HAL_PCD_IRQHandler
 → HAL_PCD_DataInStageCallback
 → USBD_LL_DataInStage
 → ST 的 USBD_CUSTOM_HID_DataIn：把 state 恢复为 IDLE
 → 项目的 USB_HID_Poll：尝试提交下一份队列报告
```

最后这一步加在 `USB_DEVICE/Target/usbd_conf.c` 的 IN 完成回调后面。这样一轮四位置 ADC 扫描还没结束时，队列也有机会继续发送；中断里只处理固定大小的报告，不做 I²C 等待。

`USBD_OK` 表示该层接受了操作。它不证明网页已收到，更不证明 IndexedDB 已保存。传输成功、设备执行命令成功、数据库事务完成，分别由不同位置确认。

## 8. 网页命令怎样改变下一轮测量

1. 下拉框改动只更新页面；点击“应用配置”才形成 `CFG,42,3,8,8,8\n`。
2. `commandReport()` 把文本放进类型 3 的 64 字节 Output，填写长度与连接编号。
3. `device.sendReport(0, bytes)` 交给浏览器和系统 HID 驱动。
4. ST 类驱动收到完整报告，调用 `HID_OutEvent(report)`。
5. 接口检查版本、连接编号和文本长度，只把有效文本复制到命令环形缓冲。
6. main 在一轮扫描开始前调用 `MeasurementControl_Poll()`，完整验证 CFG 后一次更新四个 MUX 与 revision。
7. `QueueReply()` 形成 `ACK,42,OK,1,3,8,8,8\r\n`，外套类型 2 的 Input。
8. 网页的 `handleAck()` 只有匹配请求编号 42 才结束这次等待。

GET 仍为 `GET,43\n`，只查询，不修改版本。错误回复仍区分格式、范围、全关闭、接收缓冲溢出。只开放 ADS1115 原生硬件差分，没有增加软件相减。

命令文本保留，是为了可以与原 CDC 版本逐句对照；它不意味着底层仍使用串口。HID 报告有自己的固定边界，文本中的换行继续供既有命令解释器判断命令结束。

ACK 表示配置已在 RAM 中被接受，不表示 ADC 已经成功测出新结果。后续采样报告携带自己的状态、revision 和四个 MUX，网页按每一帧自带的信息解释。

## 9. 没有 DTR 后，怎样知道网页正在接收

HID 没有沿用 CDC 的 DTR。网页安装监听器后发 START，携带本次随机连接编号。固件只有收到 START 才启用上传；之后每秒发一次 KEEPALIVE，正常断开先发 STOP。

固件约 15 秒没看到该连接的心跳/命令，就清掉待发队列与半条命令。通道配置仍保留在 RAM。浏览器后台定时器可能受系统限制；同一连接下一次心跳到达时可恢复上传，间断会反映在扫描序号中，不能声称后台暂停期间也完整保存了数据。

为什么还要连接编号？上次已经提交给系统的报告可能迟到。每个报告都带 token，新网页连接只接收匹配 token 的报告，避免把旧报告写入新的采集记录。

token 只做连接隔离，不是密码或权限验证。浏览器仍要求用户授权选择设备。

## 10. 原版与迁移版应怎样对照

| 阅读内容 | ST 原版 | 本项目 |
| --- | --- | --- |
| 报告描述符 | `Src/usbd_customhid_if.c`，多个 LED/按键/ADC 报告编号 | 同名项目接口文件，单个自定义用途，64 字节 Input/Output |
| 接收回调 | 默认 `OutEvent(event_idx,state)` 只取前两个字节 | 启用 ST 已提供的整缓冲回调宏，获得报告起始地址 |
| 重新接收 | 回调末尾 `USBD_CUSTOM_HID_ReceivePacket()` | 保留；收到坏报告也继续准备接收 |
| 上传 | 按键或板载 ADC 的演示数据 | `HID_EncodeSample()` 编码 ADS1115 扫描结果 |
| 发送内存 | 例程的 SendBuffer | 临时报告→持久队列→持久发送缓冲 |
| 接收长度 | 原例程默认 2 字节 | IN/OUT/接收缓冲都为 64 字节 |
| FS 间隔 | 默认 5 ms | 1 ms |
| 上位机 | ST 示例工具/主机程序 | WebHID 网页 |
| 主板配置 | 官方评估板时钟/GPIO/板载 ADC | 保留本板 8 MHz HSE、96 MHz SYSCLK、48 MHz USB、PB6/PB7 I²C |

ST 类驱动有少量本地补充：初始化清零；SET_REPORT 检查长度和报告类型；OUT/EP0 检查实际长度；底层发送失败不再误报成功，并恢复空闲供重试。完整补丁保存在 `references/st-customhid-review/st-class.patch`，原版仍可独立核验。

## 11. 如何构建、连接与核验

1. 在 VS Code 执行已有任务 **STM32: Build firmware**。输出仍为 `build/Debug/ADS1115_TestProject.elf`，ST-Link 下载/调试入口没有改变。
2. 需要写入板子时，停止当前调试，再执行已有任务 **STM32: 只烧录并运行**。本板 NRST 没接 ST-Link，仍使用软件系统复位。
3. MCU USB 数据线接 PA11/PA12 对应接口。烧录后重新插拔一次 MCU 数据 USB，让 Windows 重新枚举为 `ADS1115 Custom HID`。
4. 如果本地网页服务器一直运行着，先在它的窗口 Ctrl+C，再双击“启动数据中心.cmd”，使新的 `hid=(self)` 权限响应头生效。
5. 桌面版 Edge/Chrome 打开 `http://127.0.0.1:8765`，刷新页面，点击连接并选择 `ADS1115 Custom HID`。不需要挑 COM8 或设置波特率。
6. 先观察默认四路；再只开启 M1=AIN2−AIN3，应用配置，确认 ACK 版本和输入标签，再检查实际电压。

当前网页保持原来的本机 IndexedDB 数据库结构，旧记录可以继续回看/导出。旧 CDC 固件不能通过新版 HID 连接按钮接收；对应旧网页保存在 CDC 备份目录。

软件检查命令，在项目根目录执行：

```powershell
.\tests\run_hid.ps1
node --test web/tests/*.test.mjs
python tools/verify_hid_reference.py
```

第一条将真实 ST 类驱动、HID 接口、命令解析器、编码器编译为电脑测试程序，只替换底层硬件。它还生成 `build/hid-tests/golden-report.bin`。网页测试读取相同字节，核对正负数、有效位、配置、连接编号。

软件测试可以验证编码、队列、忙重试、短包拒绝和浏览器逻辑；实际 HID 枚举、驱动绑定、真实接收速率和长时间采集，仍须烧录后用开发板验证。验证状态另见 `references/st-customhid-review/VALIDATION.md`，不要把模拟设备测试当作硬件已经通过。

## 12. 读源码的最短路线

先读 `hid_protocol.h` 的信封格式，再读 `hid_protocol.c` 的字段填充；接着读 `usbd_customhid_if.c` 的三块内存、`Queue()` 和 `Poll()`；最后读网页 `hid-protocol.js` 与 `hid-transport.js`。

当你能解释“8192 在哪两个字节里”“局部 report 返回后谁还保存副本”“哪一次中断允许覆盖 tx_buffer”“网页怎样确认 CFG 被执行”，这条传输路径就已经读通了。然后再打开 ST 类驱动，对照它替我们完成了哪些 USB 标准请求。
