#include "dac8560_stm32.h"
#include <stddef.h>

static DAC8560_Status STM32_Status(HAL_StatusTypeDef status)
{
  /* 明确翻译枚举含义，不依赖 HAL 枚举的排列顺序。 */
  switch (status)
  {
    case HAL_OK: return DAC8560_OK;
    case HAL_BUSY: return DAC8560_BUSY;
    case HAL_TIMEOUT: return DAC8560_TIMEOUT;
    default: return DAC8560_ERROR;
  }
}

static void STM32_Delay1us(void)
{
  uint32_t cycles = SystemCoreClock / 1000000U + ((SystemCoreClock % 1000000U) != 0U);
  uint32_t start_cycles;
  uint32_t start_ms;
  /* 1 us 已大于手册的 SYNC 建立/保持/帧间隔要求。
   * DWT 按 CPU 周期计数，96 MHz 时 1 us 约 96 周期。
   * 若周期计数器不可用或停转，退回 1 ms，宁可慢一点也不缩短时序。
   */
  if (cycles == 0U || (CoreDebug->DEMCR & CoreDebug_DEMCR_TRCENA_Msk) == 0U ||
      (DWT->CTRL & DWT_CTRL_CYCCNTENA_Msk) == 0U)
  {
    HAL_Delay(1U); return;
  }
  start_cycles = DWT->CYCCNT;
  start_ms = HAL_GetTick();
  while ((uint32_t)(DWT->CYCCNT - start_cycles) < cycles)
  {
    /* 无符号减法允许计数器跨过一次 0xFFFFFFFF 回绕。
     * HAL tick 是独立看守，避免 DWT 停转时永远等不到退出条件。
     */
    if ((uint32_t)(HAL_GetTick() - start_ms) >= 2U) { HAL_Delay(1U); return; }
    __NOP();
  }
}

static DAC8560_Status STM32_Transfer(void *opaque, const uint8_t *data,
                                   uint16_t length, uint32_t timeout_ms)
{
  DAC8560_STM32_Context *context = (DAC8560_STM32_Context *)opaque;
  SPI_HandleTypeDef *spi;
  HAL_StatusTypeDef status;
  if (context == NULL || context->spi == NULL || context->sync_port == NULL ||
      context->sync_pin == 0U || data == NULL || (length != 3U && length != 4U))
  {
    return DAC8560_ERROR;
  }
  spi = context->spi;
  /* 设置不匹配时拒绝发帧，避免“HAL 返回成功，但线上位序/边沿全错”。 */
  if (spi->Init.Mode != SPI_MODE_MASTER || spi->Init.Direction != SPI_DIRECTION_1LINE ||
      spi->Init.DataSize != SPI_DATASIZE_8BIT || spi->Init.CLKPolarity != SPI_POLARITY_LOW ||
      spi->Init.CLKPhase != SPI_PHASE_2EDGE || spi->Init.FirstBit != SPI_FIRSTBIT_MSB ||
      spi->Init.NSS != SPI_NSS_SOFT || spi->Init.TIMode != SPI_TIMODE_DISABLE ||
      spi->Init.CRCCalculation != SPI_CRCCALCULATION_DISABLE)
  {
    return DAC8560_ERROR;
  }
  /* 不能在总线已有事务时先拉低片选，再等 HAL 返回 BUSY。
   * 应用仍须保证串行调用：这不是跨线程/中断的总线互斥锁。
   */
  if (HAL_SPI_GetState(spi) != HAL_SPI_STATE_READY) { return DAC8560_BUSY; }

  HAL_GPIO_WritePin(context->sync_port, context->sync_pin, GPIO_PIN_RESET);
  STM32_Delay1us();
  /* 一个 HAL 调用覆盖全部字节，SYNC 始终保持低。
   * HAL_SPI_Transmit 会在发送结束时等待 TXE/BSY，因此返回后才释放片选。
   * 老 HAL 接口未加 const，但不会修改发送缓冲区，所以在此显式转换。
   */
  status = HAL_SPI_Transmit(spi, (uint8_t *)data, length, timeout_ms);
  STM32_Delay1us();
  HAL_GPIO_WritePin(context->sync_port, context->sync_pin, GPIO_PIN_SET);
  STM32_Delay1us();
  /* 即使 HAL 报错也释放 SYNC。失败可能已经产生部分/完整时钟，
   * 驱动只报告发送结果，不能保证模拟输出没有改变。
   */
  return STM32_Status(status);
}

void DAC8560_STM32_BindPort(DAC8560_Port *port, DAC8560_STM32_Context *context,
                          SPI_HandleTypeDef *spi, GPIO_TypeDef *sync_port,
                          uint16_t sync_pin)
{
  if (port == NULL) { return; }
  *port = (DAC8560_Port){0};
  /* 片选必须是一根引脚，不能把多个 GPIO 位意外同时当作 SYNC。 */
  if (context == NULL || spi == NULL || sync_port == NULL || sync_pin == 0U ||
      (sync_pin & (uint16_t)(sync_pin - 1U)) != 0U) { return; }
  context->spi = spi;
  context->sync_port = sync_port;
  context->sync_pin = sync_pin;
  CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
  DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
  HAL_GPIO_WritePin(sync_port, sync_pin, GPIO_PIN_SET);
  port->context = context;
  port->transfer = STM32_Transfer;
}
