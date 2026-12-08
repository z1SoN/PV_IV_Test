#include "ads1115_stm32.h"
#include <stddef.h>

/* 核心驱动只会提出“写寄存器、读寄存器、等一会儿”的请求。
 * 本文件将这些请求落到 STM32 HAL 和计时硬件上，是平台相关的接缝。
 */
static ADS1115_Status STM32_Status(HAL_StatusTypeDef status)
{
  /* switch 按 status 的值选择匹配的 case；每个 return 都直接结束函数。
   * static 修饰这里的函数时，表示此函数名只在本 .c 文件内可见。
   */
  /* 明确翻译状态的含义，核心无需包含 HAL 枚举，也不依赖它的排列顺序。 */
  switch (status)
  {
    case HAL_OK:      return ADS1115_OK;
    case HAL_BUSY:    return ADS1115_BUSY;
    case HAL_TIMEOUT: return ADS1115_TIMEOUT;
    default:          return ADS1115_ERROR;
  }
}

static ADS1115_Status STM32_Write(void *context, uint8_t address_7bit,
                                  uint8_t reg, const uint8_t *data,
                                  uint16_t length, uint32_t timeout_ms)
{
  /* 地址在核心中始终为 7 位；只有这里按 HAL 要求左移一次：0x48 -> 0x90。
   * HAL 不修改发送数据，但旧接口参数没有 const，因此在此处转换类型。
   */
  return STM32_Status(HAL_I2C_Mem_Write((I2C_HandleTypeDef *)context,
    (uint16_t)(address_7bit << 1), reg, I2C_MEMADD_SIZE_8BIT,
    (uint8_t *)data, length, timeout_ms));
}

static ADS1115_Status STM32_Read(void *context, uint8_t address_7bit,
                                 uint8_t reg, uint8_t *data,
                                 uint16_t length, uint32_t timeout_ms)
{
  /* Mem_Read 把寄存器指针写入和重复 START 读取放在同一次 HAL 调用中。 */
  return STM32_Status(HAL_I2C_Mem_Read((I2C_HandleTypeDef *)context,
    (uint16_t)(address_7bit << 1), reg, I2C_MEMADD_SIZE_8BIT,
    data, length, timeout_ms));
}

static ADS1115_Status STM32_Probe(void *context, uint8_t address_7bit,
                                  uint32_t trials, uint32_t timeout_ms)
{
  /* 地址应答用来判断器件是否在线；它不能代替后续的配置回读检查。 */
  return STM32_Status(HAL_I2C_IsDeviceReady((I2C_HandleTypeDef *)context,
    (uint16_t)(address_7bit << 1), trials, timeout_ms));
}

static uint32_t STM32_Millis(void *context)
{
  /* 这个回调为统一接口带了 context 参数，但 HAL_GetTick 不需要它。
   * (void)context 表示有意不使用，不是对 context 指向的数据进行读写。
   */
  (void)context;
  return HAL_GetTick();
}

static void STM32_DelayUs(void *context, uint32_t us)
{
  uint32_t start_cycles;
  uint32_t start_ms;
  /* 两种时间刻度都向上取整，避免“要求等 1.076 ms，却只等了 1 ms”。
   * cycles = us * Hz / 1000000，先用 64 位乘法，防止中间结果溢出。
   */
  uint32_t delay_ms = us / 1000U + ((us % 1000U) != 0U);
  uint64_t cycles = ((uint64_t)us * SystemCoreClock + 999999U) / 1000000U;
  (void)context;

  if (us == 0U) { return; }
  /* 没有可用的周期计数器时，退回较粗但可用的 HAL 毫秒延时。 */
  if ((CoreDebug->DEMCR & CoreDebug_DEMCR_TRCENA_Msk) == 0U ||
      (DWT->CTRL & DWT_CTRL_CYCCNTENA_Msk) == 0U ||
      cycles == 0U || cycles > UINT32_MAX)
  {
    HAL_Delay(delay_ms);
    return;
  }

  start_ms = HAL_GetTick();
  start_cycles = DWT->CYCCNT;
  while ((uint32_t)(DWT->CYCCNT - start_cycles) < (uint32_t)cycles)
  {
    /* 使能位为 1，不保证计数器真的在走；用独立的 HAL tick 看守等待循环。
     * 若 DWT 停转，重新等完整的毫秒时长，宁可多等，也不提前读取 ADC。
     * 前提是主循环中断保持开启，HAL tick 能继续前进。
     */
    if ((uint32_t)(HAL_GetTick() - start_ms) >= delay_ms + 2U)
    {
      HAL_Delay(delay_ms);
      return;
    }
    __NOP();
  }
}

void ADS1115_STM32_BindPort(ADS1115_Port *port, I2C_HandleTypeDef *i2c)
{
  /* 绑定只填写接口表，不替应用配置引脚、I2C 时钟或 USB。
   * context 保存 hi2c 的地址；核心原样交回，适配层才知道它是什么类型。
   */
  if (port == NULL) { return; }
  /* (ADS1115_Port){0} 是一个按 C 初始化规则得到的零初值结构体，
   * 指针成员会成为空指针；*port = ... 把它写入调用者的接口表变量。
   */
  *port = (ADS1115_Port){0};
  if (i2c == NULL) { return; }

  CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
  DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
  port->context = i2c;
  /* STM32_Write 不带 () 时，在这里作为函数地址使用；赋值不会执行写操作。
   * 以后核心调用 port->write(...)，才会进入 STM32_Write 的函数体。
   * i2c 转存为 void * 后，Write/Read 会再转回 I2C_HandleTypeDef * 使用。
   */
  port->write = STM32_Write;
  port->read = STM32_Read;
  port->probe = STM32_Probe;
  port->millis = STM32_Millis;
  port->delay_us = STM32_DelayUs;
}
