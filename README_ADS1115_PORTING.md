# ADS1115 平台解耦与移植

> 版本说明：本文的可配置四位置流程属于已封存历史版；当前程序固定 AIN0−AIN1 差分、AIN2/AIN3 单端，CFG 不可修改。当前接法、验证结果及历史包见 [固定接法说明](README_FIXED_INPUTS_CN.md)。

当前结构为：应用 → ADS1115 核心驱动 → `ADS1115_Port` 回调 → 平台 I²C / 时钟 / 延时。

| 文件 | 职责 |
| --- | --- |
| `Core/Inc/ads1115.h` | 平台无关 API、状态码、器件枚举和平台回调契约，只依赖标准 `stdint.h` |
| `Core/Src/ads1115.c` | 寄存器编码、MSB 优先、单次转换、OS 轮询、超时、错误恢复、有符号解码、电压换算 |
| `Core/Inc/ads1115_stm32.h`、`Core/Src/ads1115_stm32.c` | STM32F4 HAL、地址移位、HAL 状态映射、DWT / SysTick 延时 |
| `Core/Src/main.c` | 初始化硬件，绑定端口，选择测量位置，处理 USB 上传 |

核心代码不包含 STM32/CMSIS 头文件，不访问 DWT 或全局系统时钟，不使用 HAL 类型和函数，也不分配动态内存。每个设备保存自己的回调表和 context，可绑定到不同总线或不同器件地址。仍是阻塞式单次转换，本次没有增加连续采样或 RDY 中断模式。

## 现有 STM32 项目

硬件初始化完成、HAL tick 运行后绑定端口；现有 `main.c` 已接入：

```c
#include "ads1115_stm32.h"

static ADS1115_Port port;
static ADS1115_HandleTypeDef adc;

/* HAL_Init / SystemClock_Config / MX_I2C1_Init 之后 */
ADS1115_STM32_BindPort(&port, &hi2c1);
ADS1115_Status status = ADS1115_Init(&adc, &port, ADS1115_ADDRESS_GND,
                                    ADS1115_GAIN_4V096, ADS1115_RATE_860_SPS);
if (status == ADS1115_OK)
{
    int16_t raw;
    status = ADS1115_Read(&adc, ADS1115_MUX_DIFF_2_3, &raw);
    /* 仅在 status == ADS1115_OK 时使用 raw。 */
}
```

`ADS1115_Init()` 的第二个参数从 `I2C_HandleTypeDef *` 改成 `const ADS1115_Port *`。返回类型改为 `ADS1115_Status`；调用方使用 `ADS1115_OK/ERROR/BUSY/TIMEOUT`。四种值显式固定为 0/1/2/3，USB v2 帧格式和网页解释无需变化。HAL 的详细 I²C 错误仍在应用中用 `HAL_I2C_GetError()` 读取。

适配层在 BindPort 时启用 DWT。DWT 关闭或计数器停转时，使用 `HAL_Delay()` 向上取整等待；计数器停转由独立 HAL tick 检出。该兜底会降低吞吐率。必须在主循环/线程调用，保持中断和 HAL tick 运行，且 `SystemCoreClock` 正确；本次没有实机复测吞吐率。

## 移植到其他 MCU / RTOS / 主机

只复制 `ads1115.h`、`ads1115.c`，编写自己的端口实现，不编译 `ads1115_stm32.c`。实现下列回调，并用指定初始化器绑定：

```c
ADS1115_Port port = {
    .context = &my_bus,
    .write = my_register_write,
    .read = my_register_read,
    .probe = my_address_probe,
    .millis = my_millisecond_clock,
    .delay_us = my_delay_us
};
```

回调原型见 `ads1115.h`。移植契约：

1. 五个回调都必须提供；`context` 可为 NULL，只在端口不需要实例上下文时使用。
2. 地址始终是未左移的 7 位地址 `0x48..0x4B`。STM32 适配层才左移一次；其他平台按自身 API 转换。
3. `write/read` 接受 8 位寄存器指针和字节缓冲区；数据的 MSB/LSB 顺序由核心驱动处理。读取应将指针写入与重复 START 读取作为一个总线事务，避免其他使用者插入操作。
4. I²C 回调必须遵守 `timeout_ms`，并显式转换成 ADS1115 状态码。`probe` 的 trials/timeout 对应地址探测次数和每次超时；不支持纯地址探测的平台可用有界、无副作用的寄存器读取实现。
5. `millis` 是按毫秒计数、可自然回绕的 `uint32_t` 单调时钟；轮询期间必须继续前进。`delay_us` 至少等待请求时长，并允许该时钟及所需中断正常运行，可使用定时器、忙等或适当向上取整的调度等待。
6. Init 会复制回调表，context 指向的对象必须在设备使用期间保持有效。对同一物理 ADC 的访问必须串行化；共享 I²C 的总线互斥由平台层负责。
7. 读取失败时输出 raw 不变。不要把失败返回值当作测量值；应检查状态码。

## 验证

执行主机测试，不需要 STM32 头文件、开发板或 ST-Link：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\run.ps1
# 使用其他本机 GCC：
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\run.ps1 -Compiler 'C:\path\to\gcc.exe'
```

默认使用本机已安装的 `C:/msys64/mingw64/bin/gcc.exe`。测试以 C11、`-Wall -Wextra -Werror -pedantic` 编译；二进制输出到 `build/driver-tests/`。

- 核心驱动测试直接执行真实 `ads1115.c`，使用模拟寄存器总线和时钟，覆盖 8 MUX × 6 PGA × 8 速率 × 4 地址 = 1536 组配置、补码边界、单端映射、错误传播、ADC 不完成、超时后恢复和毫秒回绕。
- STM32 适配层测试使用 `tests/stm32_stub/` 中的最小 HAL 契约，验证地址只移位一次、状态映射，以及 DWT 禁用/停转兜底和周期计数回绕。该目录仅供测试，禁止加入固件的 include path。
- 实际 Debug 固件已通过 ARM GCC / CMake 构建，CMake 和 IAR 工程均已加入适配层文件；未执行 IAR 编译。后续调试排查已完成实机烧录、全程序段读回校验及一次完整四路扫描；详见 `README_VSCODE_DEBUG.md`。
