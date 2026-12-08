#ifndef ADS1115_H
#define ADS1115_H

#ifdef __cplusplus
extern "C" {
#endif

#include <stdint.h>

/* stdint.h 提供 uint8_t/uint16_t/int16_t 等固定宽度整数类型。
 * unsigned 的 uint8_t 范围为 0..255；有符号 int16_t 范围为 -32768..32767。
 * 0x 开头是十六进制，0x48 与十进制 72 是同一个数的两种写法。
 */
/* ADDR 接线决定 7 位地址；调用者和平台回调都使用未左移的值。 */
#define ADS1115_ADDRESS_GND  0x48U
#define ADS1115_ADDRESS_VDD  0x49U
#define ADS1115_ADDRESS_SDA  0x4AU
#define ADS1115_ADDRESS_SCL  0x4BU

/* 量程枚举 = PGA 寄存器字段编码；名称中的数值是满量程的正端值。 */
/* typedef 给类型起名字；enum 列出一组具名整数常量。
 * 第一个指定为 0 后，后面的名称自动为 1、2、3……；ADS1115_Gain 是类型名。
 */
typedef enum
{
  ADS1115_GAIN_6V144 = 0,
  ADS1115_GAIN_4V096,
  ADS1115_GAIN_2V048,
  ADS1115_GAIN_1V024,
  ADS1115_GAIN_0V512,
  ADS1115_GAIN_0V256
} ADS1115_Gain;

/* 速率枚举只是编码 0..7，不是每秒采样次数本身；核心另有实际速率表。 */
typedef enum
{
  ADS1115_RATE_8_SPS = 0,
  ADS1115_RATE_16_SPS,
  ADS1115_RATE_32_SPS,
  ADS1115_RATE_64_SPS,
  ADS1115_RATE_128_SPS,
  ADS1115_RATE_250_SPS,
  ADS1115_RATE_475_SPS,
  ADS1115_RATE_860_SPS
} ADS1115_DataRate;

/* 0..3 是芯片原生差分组合，4..7 是各输入对 GND 的单端测量。
 * 每次转换只选一个组合；这些值不是要用软件相减的两个通道编号。
 */
typedef enum
{
  ADS1115_MUX_DIFF_0_1 = 0,
  ADS1115_MUX_DIFF_0_3,
  ADS1115_MUX_DIFF_1_3,
  ADS1115_MUX_DIFF_2_3,
  ADS1115_MUX_AIN0_GND,
  ADS1115_MUX_AIN1_GND,
  ADS1115_MUX_AIN2_GND,
  ADS1115_MUX_AIN3_GND
} ADS1115_Mux;

/* 成功、错误、忙、超时独立于硬件平台；固定 0..3 保持现有 USB 协议兼容。 */
typedef enum
{
  ADS1115_OK = 0,
  ADS1115_ERROR = 1,
  ADS1115_BUSY = 2,
  ADS1115_TIMEOUT = 3
} ADS1115_Status;

/* 平台接口表：核心规定“做什么”，调用者填写“在这块板上怎么做”。
 * 五个回调都必须提供，I2C 调用必须遵守 timeout_ms；寄存器指针是 8 位。
 * read 应保持“写指针 -> 重复 START -> 读数据”为一个总线事务。
 * millis 返回可自然回绕的 uint32_t 毫秒计数；delay_us 至少等够指定时长，
 * 且不能让该时钟停止。context 是平台上下文，不需要实例状态时可为 NULL。
 */
typedef struct
{
  /* 结构体把有关联的字段放在一个对象里；每个 ADS1115_Port 实例都有下面这些成员。
   * void * 表示这里保存一个数据地址，核心不按某个具体结构体去解释它。
   */
  void *context;
  /* 函数指针读法：write 是成员名，保存“可调用函数”的地址；
   * (*write) 前的 ADS1115_Status 是返回类型，后面的 (...) 是参数列表。
   * 比较 int *p（指向整数）与 int (*f)(void)（指向一个无参、返回 int 的函数）。
   * const uint8_t *data 表示本回调不能通过 data 改写发送字节。
   */
  ADS1115_Status (*write)(void *context, uint8_t address_7bit, uint8_t reg,
                         const uint8_t *data, uint16_t length, uint32_t timeout_ms);
  ADS1115_Status (*read)(void *context, uint8_t address_7bit, uint8_t reg,
                        uint8_t *data, uint16_t length, uint32_t timeout_ms);
  ADS1115_Status (*probe)(void *context, uint8_t address_7bit,
                         uint32_t trials, uint32_t timeout_ms);
  uint32_t (*millis)(void *context);
  void (*delay_us)(void *context, uint32_t us);
} ADS1115_Port;

/* 设备结构体里放的是一份 port 接口表、地址、设置和状态；用点号访问某个成员。
 * 如果手上拿到的是指向该结构体的指针，则用 ->，例如 dev->gain。
 */
typedef struct
{
  ADS1115_Port port;
  uint8_t address_7bit;
  ADS1115_Gain gain;
  ADS1115_DataRate data_rate;
  /* initialized：配置已通过回读检查；idle_known：已确认上次转换结束。
   * 两者分开，是因为“配置正确”不等于“现在可以触发下一次转换”。
   */
  uint8_t initialized;
  uint8_t idle_known;
} ADS1115_HandleTypeDef;

/* 阻塞接口，同一物理 ADC 的调用必须串行，不能从中断或并发任务中重入。
 * Init 复制接口表，但 context 指向的对象必须在使用期间一直有效。
 * 初始化依次探测、设置单次模式、等待旧转换、回读确认。
 * 改地址/量程/速率应重新初始化，不直接改句柄字段。
 */
ADS1115_Status ADS1115_Init(ADS1115_HandleTypeDef *dev,
                            const ADS1115_Port *port, uint8_t address_7bit,
                            ADS1115_Gain gain, ADS1115_DataRate data_rate);

/* 每次 Read 都触发一次新转换，确认 OS=1 后才交付结果。
 * 失败时 *raw 保持原值，必须结合返回状态使用；单端通道参数是 0..3。
 */
ADS1115_Status ADS1115_Read(ADS1115_HandleTypeDef *dev,
                            ADS1115_Mux mux, int16_t *raw);
ADS1115_Status ADS1115_ReadSingleEnded(ADS1115_HandleTypeDef *dev,
                                       uint8_t channel, int16_t *raw);

/* 换算要求传入有效量程。FSR 只定义刻度；正常工作时每个模拟脚仍需在
 * GND..VDD 范围内，选择 ±4.096 V 不代表 3.3 V 供电能接受负电压。
 */
float ADS1115_RawToVolts(int16_t raw, ADS1115_Gain gain);

#ifdef __cplusplus
}
#endif

#endif /* ADS1115_H */
