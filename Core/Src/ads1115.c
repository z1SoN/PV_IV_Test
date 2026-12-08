#include "ads1115.h"
#include <stddef.h>

/* 从一个问题读这个文件：怎样拿到“指定输入的一次新结果”？
 * 配置 MUX/PGA/速率 -> 启动转换 -> 等待 OS 完成 -> 读原始码 -> 按量程换算。
 * 此处只规定器件的操作顺序；I2C 和时间由 dev->port 提供，换 MCU 不改流程。
 */
#define ADS1115_REG_CONVERSION      0x00U
#define ADS1115_REG_CONFIG          0x01U
#define ADS1115_CONFIG_OS           0x8000U
#define ADS1115_CONFIG_SINGLE_SHOT  0x0100U
#define ADS1115_CONFIG_COMP_OFF     0x0003U
#define ADS1115_IO_TIMEOUT_MS       20U
#define ADS1115_INIT_TIMEOUT_MS     160U

static int ADS1115_PortValid(const ADS1115_Port *port)
{
  /* 任一回调缺失都会让后续流程无法完成，先拒绝，再接触硬件。 */
  return port != NULL && port->write != NULL && port->read != NULL &&
         port->probe != NULL && port->millis != NULL && port->delay_us != NULL;
}

static ADS1115_Status ADS1115_WriteRegister(ADS1115_HandleTypeDef *dev,
                                              uint8_t reg, uint16_t value)
{
  /* 参数 dev 是结构体指针，reg/value 是传入数值的局部副本。
   * bytes[2] 创建两个元素，下标只能是 0 和 1；sizeof(bytes) 在此处为 2 字节。
   */
  uint8_t bytes[2];
  /* 寄存器是一整个 16 位数，总线却逐字节传输；ADS1115 要先收到高 8 位。 */
  bytes[0] = (uint8_t)(value >> 8);
  /* 假设 value=0xB3E3：右移 8 位得到 0xB3；转 uint8_t 保留低 8 位。
   * 直接把原 value 转 uint8_t，则留下 0xE3，故第二行取到低字节。
   */
  bytes[1] = (uint8_t)value;
  /* dev->port 取指针指向的设备里的 port，后面的 .write 取接口表中的函数指针。
   * 最后的 (...) 才是执行调用；return 把平台函数的状态返回给上一层。
   */
  return dev->port.write(dev->port.context, dev->address_7bit, reg, bytes,
                         2U, ADS1115_IO_TIMEOUT_MS);
}

static ADS1115_Status ADS1115_ReadRegister(ADS1115_HandleTypeDef *dev,
                                             uint8_t reg, uint16_t *value)
{
  uint8_t bytes[2];
  ADS1115_Status status;

  /* 先告诉芯片“读哪个寄存器”，再重复 START 读取高、低字节。
   * 只有通信成功才合并结果，失败时不把未初始化的 bytes 当测量值。
   */
  status = dev->port.read(dev->port.context, dev->address_7bit, reg, bytes,
                          2U, ADS1115_IO_TIMEOUT_MS);
  if (status == ADS1115_OK)
  {
    /* value 是输出位置的地址，*value 才是该地址里的整数。
     * 例如 bytes={0x20,0x00}：高字节左移成 0x2000，再或上低字节得到 8192。
     */
    *value = (uint16_t)(((uint16_t)bytes[0] << 8) | bytes[1]);
  }
  return status;
}

static ADS1115_Status ADS1115_WaitReady(ADS1115_HandleTypeDef *dev,
                                          uint32_t timeout_ms)
{
  uint16_t config;
  uint32_t start = dev->port.millis(dev->port.context);
  ADS1115_Status status;

  for (;;)
  {
    /* 省略 for 的三个表达式表示一直循环，直到函数执行 return 才离开。
     * &config 把本函数局部变量的地址交给 ReadRegister，让它填入读取值。
     */
    /* OS 是芯片的完成状态。延时只是在估计时间，读到 OS=1 才确认已完成。 */
    status = ADS1115_ReadRegister(dev, ADS1115_REG_CONFIG, &config);
    if (status != ADS1115_OK)
    {
      return status;
    }
    /* 这里的 & 是按位与，不是取地址：config & 0x8000 只保留最高位。
     * !=0 表示这一位是 1；与表示逻辑“并且”的 && 也要区分开。
     */
    if ((config & ADS1115_CONFIG_OS) != 0U)
    {
      return ADS1115_OK;
    }
    /* 用无符号“现在减开始”计算经过时间，可跨一次毫秒计数回绕。 */
    if ((uint32_t)(dev->port.millis(dev->port.context) - start) >= timeout_ms)
    {
      return ADS1115_TIMEOUT;
    }
    dev->port.delay_us(dev->port.context, 30U);
  }
}

static uint16_t ADS1115_MakeConfig(const ADS1115_HandleTypeDef *dev,
                                 ADS1115_Mux mux)
{
  /* 配置字的各字段占据不同的位，因此可用按位或拼成一条完整指令：
   * bit15 OS：此处留 0，由 Read 置 1 启动一次转换；
   * bit14..12 MUX：选输入；bit11..9 PGA：选量程；bit8 MODE：单次模式；
   * bit7..5 DR：选速率；bit1..0=11：关闭比较器。
   * 枚举值就是字段编码，不能随意改枚举顺序。
   */
  return (uint16_t)(((uint16_t)mux << 12) | ((uint16_t)dev->gain << 9) |
                    ADS1115_CONFIG_SINGLE_SHOT |
                    ((uint16_t)dev->data_rate << 5) | ADS1115_CONFIG_COMP_OFF);
}

ADS1115_Status ADS1115_Init(ADS1115_HandleTypeDef *dev,
                            const ADS1115_Port *port, uint8_t address_7bit,
                            ADS1115_Gain gain, ADS1115_DataRate data_rate)
{
  ADS1115_Status status;
  uint16_t config;
  uint16_t readback;

  if (dev == NULL)
  {
    return ADS1115_ERROR;
  }
  /* NULL 表示空指针，没有可访问的设备对象；先检查，才能安全使用 dev->成员。
   * a || b 从左到右判断，a 已为真时不会再执行 b；这叫短路求值。
   */
  dev->initialized = 0U;
  dev->idle_known = 0U;
  /* 先撤销旧的成功标记：初始化失败后，不允许沿用上一次的“已就绪”。 */
  if ((!ADS1115_PortValid(port)) || (address_7bit < ADS1115_ADDRESS_GND) ||
      (address_7bit > ADS1115_ADDRESS_SCL) ||
      ((unsigned int)gain > (unsigned int)ADS1115_GAIN_0V256) ||
      ((unsigned int)data_rate > (unsigned int)ADS1115_RATE_860_SPS))
  {
    return ADS1115_ERROR;
  }

  /* 复制回调表；context 指向的总线句柄仍由应用负责保持有效。 */
  /* port 是地址，*port 是它指向的整个结构体；赋值复制成员值。
   * 指针成员也只复制地址，不会把地址指向的 I2C 对象再复制一份。
   */
  dev->port = *port;
  dev->address_7bit = address_7bit;
  dev->gain = gain;
  dev->data_rate = data_rate;

  /* 共用电源时 MCU 可能先启动，先给 ADC 留出上电稳定时间，再探测应答。 */
  dev->port.delay_us(dev->port.context, 2000U);
  status = dev->port.probe(dev->port.context, address_7bit,
                           3U, ADS1115_IO_TIMEOUT_MS);
  if (status != ADS1115_OK)
  {
    return status;
  }

  config = ADS1115_MakeConfig(dev, ADS1115_MUX_AIN0_GND);
  /* MCU 复位不等于外部 ADC 也复位。先写单次模式但不启动，再等旧转换结束。
   * 最慢 8 SPS 若慢 10%，一次约需 139 ms；这里给初始化等待 160 ms。
   */
  status = ADS1115_WriteRegister(dev, ADS1115_REG_CONFIG, config);
  if (status != ADS1115_OK)
  {
    return status;
  }
  /* status != OK 就 return，会提前退出当前 Init；main 收到状态后决定是否重试。 */
  status = ADS1115_WaitReady(dev, ADS1115_INIT_TIMEOUT_MS);
  if (status != ADS1115_OK)
  {
    return status;
  }
  status = ADS1115_ReadRegister(dev, ADS1115_REG_CONFIG, &readback);
  if (status != ADS1115_OK)
  {
    return status;
  }
  /* OS 会随转换进度改变，比较时屏蔽它；其他位要与写入的设置一致。
   * I2C 应答只说明通信发生了，回读一致才进一步确认配置已被正确接收。
   */
  if ((readback & 0x7FFFU) != config)
  {
    return ADS1115_ERROR;
  }
  dev->initialized = 1U;
  dev->idle_known = 1U;
  return ADS1115_OK;
}

ADS1115_Status ADS1115_Read(ADS1115_HandleTypeDef *dev,
                            ADS1115_Mux mux, int16_t *raw)
{
  static const uint16_t rates[] = {8U, 16U, 32U, 64U, 128U, 250U, 475U, 860U};
  /* static 局部数组在整个运行期间存在，const 表示不能通过这个名字改它。
   * [] 省略长度，由八个初值推导为 8；速率编码为 7 时，rates[7] 才得到 860。
   */
  ADS1115_Status status;
  uint16_t value;
  uint32_t timeout_ms;

  if ((dev == NULL) || (raw == NULL) || (dev->initialized == 0U) ||
      (!ADS1115_PortValid(&dev->port)) ||
      ((unsigned int)dev->gain > (unsigned int)ADS1115_GAIN_0V256) ||
      ((unsigned int)dev->data_rate > (unsigned int)ADS1115_RATE_860_SPS) ||
      ((unsigned int)mux > (unsigned int)ADS1115_MUX_AIN3_GND))
  {
    return ADS1115_ERROR;
  }

  /* 速率的倒数是转换时间：1000/SPS，单位 ms。
   * 考虑慢 10%，再向上取整并加 3 ms 余量。这里约束 OS 轮询时间，
   * 每次 I2C 操作另有 20 ms 超时，因此整次调用上限不等于此变量。
   */
  timeout_ms = (10000U + 9U * rates[dev->data_rate] - 1U) /
               (9U * rates[dev->data_rate]) + 3U;

  /* 上次失败时，ADC 可能仍在转换。此时直接再启动可能被芯片忽略，
   * 导致把旧输入的结果误标为新输入；先确认空闲，再发新指令。
   */
  if (dev->idle_known == 0U)
  {
    status = ADS1115_WaitReady(dev, timeout_ms);
    if (status != ADS1115_OK) { return status; }
  }
  /* 即使本次写操作报告失败，已送出的部分数据也可能启动 ADC，先标记“不确定”。 */
  dev->idle_known = 0U;
  status = ADS1115_WriteRegister(dev, ADS1115_REG_CONFIG,
             (uint16_t)(ADS1115_MakeConfig(dev, mux) | ADS1115_CONFIG_OS));
  if (status != ADS1115_OK)
  {
    return status;
  }
  /* 先等大部分转换时间，减少反复读 OS 对总线的占用。
   * 860 SPS 时预等约 1076 us；随后仍检查 OS，绝不只凭等待时长读数据。
   * 附加 30 us 也避开启动初期 OS 尚未转忙的窗口。
   */
  dev->port.delay_us(dev->port.context, 900000U / rates[dev->data_rate] + 30U);
  status = ADS1115_WaitReady(dev, timeout_ms);
  if (status != ADS1115_OK)
  {
    return status;
  }
  dev->idle_known = 1U;
  status = ADS1115_ReadRegister(dev, ADS1115_REG_CONVERSION, &value);
  if (status == ADS1115_OK)
  {
    /* 最高位为 1 表示负数，减去 65536 恢复补码的数值。
     * 例如 0xFFFF -> -1，0x8000 -> -32768；差分负值因此能保留下来。
     */
    /* 条件 ? A : B：条件真取 A，否则取 B；只是选择一种表达式计算。
     * value=0xE000=57344 时取 57344-65536=-8192，再存到调用者的 *raw。
     */
    *raw = (int16_t)((value & 0x8000U) ? (int32_t)value - 65536 : (int32_t)value);
  }
  return status;
}

ADS1115_Status ADS1115_ReadSingleEnded(ADS1115_HandleTypeDef *dev,
                                       uint8_t channel, int16_t *raw)
{
  if (channel > 3U)
  {
    return ADS1115_ERROR;
  }
  /* 单端不是另一套 ADC 流程，只是把通道 0..3 映射成 MUX 编码 4..7。 */
  return ADS1115_Read(dev, (ADS1115_Mux)(ADS1115_MUX_AIN0_GND + channel), raw);
}

float ADS1115_RawToVolts(int16_t raw, ADS1115_Gain gain)
{
  /* float 是浮点类型，能近似表示带小数的数；4.096f 的 f 表示 float 常量。
   * 函数收到 raw 的数值副本，计算后 return 电压，不修改原来的 raw。
   */
  static const float full_scale[] = {6.144f, 4.096f, 2.048f, 1.024f, 0.512f, 0.256f};
  if ((unsigned int)gain > (unsigned int)ADS1115_GAIN_0V256)
  {
    return 0.0f;
  }
  /* 16 位有符号码的正半轴有 32768 个刻度；一个刻度 = FSR/32768。
   * ±4.096 V 档：1 LSB=125 uV，raw=8192 对应 1.024 V。
   * 这只是 ADC 差值的刻度，不会放宽每个输入脚的供电电压限制。
   */
  return (float)raw * (full_scale[gain] / 32768.0f);
}
