#include "dac8560_stm32.h"
#include <assert.h>
#include <stdio.h>

TestCoreDebug test_core_debug;
TestDWT test_dwt;
uint32_t SystemCoreClock = 96000000U;
static uint32_t tick, delay_ms, gpio_calls, transfers;
static int stalled;
static GPIO_PinState level;
static HAL_StatusTypeDef result;
static HAL_SPI_StateTypeDef state = HAL_SPI_STATE_READY;
static GPIO_TypeDef gpio;
static SPI_HandleTypeDef spi;
uint32_t HAL_GetTick(void) { if (stalled) tick++; return tick; }
void HAL_Delay(uint32_t ms) { tick += ms; delay_ms += ms; }
void TestNop(void) { if (!stalled) test_dwt.CYCCNT++; }
void HAL_GPIO_WritePin(GPIO_TypeDef *port, uint16_t pin, GPIO_PinState value)
{
  assert(port == &gpio && pin == 512U);
  level = value; gpio_calls++;
}
HAL_SPI_StateTypeDef HAL_SPI_GetState(SPI_HandleTypeDef *handle)
{ assert(handle == &spi); return state; }
HAL_StatusTypeDef HAL_SPI_Transmit(SPI_HandleTypeDef *handle, uint8_t *bytes,
                                  uint16_t length, uint32_t timeout)
{
  assert(handle == &spi && bytes && (length == 3 || length == 4));
  assert(level == GPIO_PIN_RESET && timeout == 20);
  transfers++;
  return result;
}
int main(void)
{
  DAC8560_Port port = {0};
  DAC8560_STM32_Context context;
  uint8_t bytes[4] = {0};
  spi.Init = (SPI_InitTypeDef){SPI_MODE_MASTER, SPI_DIRECTION_1LINE,
    SPI_DATASIZE_8BIT, SPI_POLARITY_LOW, SPI_PHASE_2EDGE, SPI_FIRSTBIT_MSB,
    SPI_NSS_SOFT, SPI_TIMODE_DISABLE, SPI_CRCCALCULATION_DISABLE};
  DAC8560_STM32_BindPort(&port, &context, &spi, &gpio, 3);
  assert(!port.transfer && gpio_calls == 0);
  DAC8560_STM32_BindPort(&port, &context, &spi, &gpio, 512);
  assert(port.transfer && level == GPIO_PIN_SET && gpio_calls == 1);
  for (unsigned status = HAL_OK; status <= HAL_TIMEOUT; status++) {
    result = (HAL_StatusTypeDef)status;
    uint32_t calls = gpio_calls, cycles = test_dwt.CYCCNT;
    assert(port.transfer(port.context, bytes, 4, 20) == (DAC8560_Status)status);
    assert(level == GPIO_PIN_SET && gpio_calls == calls + 2);
    assert((uint32_t)(test_dwt.CYCCNT - cycles) >= 288U);
  }
  uint32_t calls = gpio_calls, sent = transfers;
  state = HAL_SPI_STATE_BUSY;
  assert(port.transfer(port.context, bytes, 3, 20) == DAC8560_BUSY);
  assert(gpio_calls == calls && transfers == sent);
  state = HAL_SPI_STATE_READY;
  spi.Init.CLKPhase = 0;
  assert(port.transfer(port.context, bytes, 3, 20) == DAC8560_ERROR);
  assert(gpio_calls == calls && transfers == sent);
  spi.Init.CLKPhase = SPI_PHASE_2EDGE;
  assert(port.transfer(NULL, bytes, 3, 20) == DAC8560_ERROR);
  assert(port.transfer(port.context, NULL, 3, 20) == DAC8560_ERROR);
  assert(port.transfer(port.context, bytes, 2, 20) == DAC8560_ERROR);
  result = HAL_OK;
  test_dwt.CYCCNT = UINT32_MAX - 10U;
  assert(port.transfer(port.context, bytes, 3, 20) == DAC8560_OK);
  assert(delay_ms == 0); /* unsigned counter wrap must not need fallback */
  test_dwt.CTRL = 0;
  assert(port.transfer(port.context, bytes, 3, 20) == DAC8560_OK);
  assert(delay_ms == 3);
  test_dwt.CTRL = DWT_CTRL_CYCCNTENA_Msk; stalled = 1;
  assert(port.transfer(port.context, bytes, 3, 20) == DAC8560_OK);
  assert(delay_ms == 6 && level == GPIO_PIN_SET);
  puts("DAC8560 STM32 port: CS release, framing, busy, timing and fallback passed");
  return 0;
}
