#ifndef DAC8560_H
#define DAC8560_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* 阅读顺序建议：本头文件的 Port/Handle -> dac8560.c 的 WriteCode
 * -> dac8560_stm32.c 的 Transfer -> main.c 中的初始化和调试请求。
 *
 * 与 ADS1115 的重要区别：DAC8560 只有 DIN/SCLK/SYNC，没有 DOUT。
 * 本驱动的 OK 表示主机完成发送，不是器件应答、寄存器回读或输出校准成功。
 * 真实通信应结合逻辑分析仪/示波器，或写不同码后实测 VOUT 来验证。
 */
#define DAC8560_INTERNAL_REFERENCE_UV 2500000UL
#define DAC8560_IO_TIMEOUT_MS         20UL

/* typedef enum 定义具名整数类型；0..3 与 ADS1115 的状态含义保持一致。
 * RANGE 单独表示电压/量程参数越界，便于区分“参数错”和“SPI 发不出去”。
 */
typedef enum
{
  DAC8560_OK = 0,
  DAC8560_ERROR,
  DAC8560_BUSY,
  DAC8560_TIMEOUT,
  DAC8560_RANGE
} DAC8560_Status;

/* 数值就是发送字 bit17..16 的 PD1/PD0 编码，不能随意改变顺序。
 * Power-down 是芯片仍有供电时的低功耗命令，不是切断板上的供电轨。
 */
typedef enum
{
  DAC8560_NORMAL = 0,
  DAC8560_POWER_DOWN_1K,
  DAC8560_POWER_DOWN_100K,
  DAC8560_POWER_DOWN_HIGH_Z
} DAC8560_PowerMode;

typedef struct
{
  /* 核心不知道 STM32 类型。context 只保存平台对象地址，再原样交回。
   * const uint8_t *data 指向发送字节；transfer 必须在返回前用完这些字节，
   * 不能只启动 DMA 就返回，否则核心的局部数组可能已经失效。
   */
  void *context;
  /* 一次回调负责一个完整的 SYNC 低电平窗口：
   * length=3 是普通 24 时钟帧；length=4 是基准命令加额外 8 时钟。
   * 平台还负责模式、MSB 先发、SYNC 时序和每次失败后的片选释放。
   */
  DAC8560_Status (*transfer)(void *context, const uint8_t *data,
                            uint16_t length, uint32_t timeout_ms);
} DAC8560_Port;

typedef struct
{
  DAC8560_Port port;
  uint16_t last_code;
  DAC8560_PowerMode power_mode;
  uint8_t initialized;
  uint8_t code_sent;
  uint8_t reference_sent;
  uint8_t internal_reference;
  /* initialized：软件初始化帧全部发送完成。
   * code_sent/reference_sent：最近相关发送成功，未发生使状态不确定的失败。
   * 这些都是主机记录，不是 DAC 内部寄存器的读回值。
   */
} DAC8560_HandleTypeDef;

/* 主循环/线程中的阻塞接口；同一器件及其 SPI 总线必须串行使用，
 * 不要从 USB 中断里重入。port/context 在使用期间都必须有效。
 * Init 先发送零码，再完整发送两条内部基准使能命令。
 * MCU 复位不代表 DAC 也复位，因此不依赖“内部基准上电默认启用”。
 */
DAC8560_Status DAC8560_Init(DAC8560_HandleTypeDef *dev,
                          const DAC8560_Port *port);
DAC8560_Status DAC8560_WriteCode(DAC8560_HandleTypeDef *dev, uint16_t code);
DAC8560_Status DAC8560_SetInternalReference(DAC8560_HandleTypeDef *dev,
                                          uint8_t enable);
DAC8560_Status DAC8560_SetPowerMode(DAC8560_HandleTypeDef *dev,
                                  DAC8560_PowerMode mode);

/* 电压用整数微伏表示，避免浮点 NaN/无穷大参与输出码计算。
 * reference_uv 是调用者提供的实际/标称基准，并非驱动测得的电压。
 * VOUT = reference * code / 65536；最大码是 65535，不是 65536。
 * 请求恰好等于基准电压时饱和到 65535；超过基准则返回 RANGE。
 */
DAC8560_Status DAC8560_MicrovoltsToCode(uint32_t voltage_uv,
                                      uint32_t reference_uv, uint16_t *code);
uint32_t DAC8560_CodeToMicrovolts(uint16_t code, uint32_t reference_uv);
DAC8560_Status DAC8560_WriteMicrovolts(DAC8560_HandleTypeDef *dev,
                                     uint32_t voltage_uv, uint32_t reference_uv);

#ifdef __cplusplus
}
#endif
#endif /* DAC8560_H */
