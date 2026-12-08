#include "ads1115_stm32.h"
#include <assert.h>
#include <stddef.h>
#include <stdio.h>

TestCoreDebug test_core_debug;
TestDWT test_dwt;
uint32_t SystemCoreClock = 168000000U;
static I2C_HandleTypeDef bus;
static uint16_t expected_address;
static HAL_StatusTypeDef hal_result;
static unsigned tick_calls, delay_calls, nop_calls;
static uint32_t delayed_ms;
static int counter_runs;

uint32_t HAL_GetTick(void) { return tick_calls++ / 100U; }
void HAL_Delay(uint32_t ms) { delay_calls++; delayed_ms = ms; }
void TestNop(void)
{
  nop_calls++;
  if (counter_runs) { DWT->CYCCNT += 1000U; }
  assert(nop_calls < 100000U); /* Catch an unbounded stalled DWT loop. */
}
HAL_StatusTypeDef HAL_I2C_Mem_Write(I2C_HandleTypeDef *i2c, uint16_t address,
  uint16_t reg, uint16_t size, uint8_t *data, uint16_t length, uint32_t timeout)
{
  assert(i2c == &bus && address == expected_address && reg == 1);
  assert(size == I2C_MEMADD_SIZE_8BIT && length == 2 && timeout == 20);
  assert(data[0] == 0xC3 && data[1] == 0xE3);
  return hal_result;
}
HAL_StatusTypeDef HAL_I2C_Mem_Read(I2C_HandleTypeDef *i2c, uint16_t address,
  uint16_t reg, uint16_t size, uint8_t *data, uint16_t length, uint32_t timeout)
{
  assert(i2c == &bus && address == expected_address && reg == 0);
  assert(size == I2C_MEMADD_SIZE_8BIT && length == 2 && timeout == 20);
  data[0] = 0x80; data[1] = 0;
  return hal_result;
}
HAL_StatusTypeDef HAL_I2C_IsDeviceReady(I2C_HandleTypeDef *i2c, uint16_t address,
  uint32_t trials, uint32_t timeout)
{
  assert(i2c == &bus && address == expected_address && trials == 3 && timeout == 20);
  return hal_result;
}

int main(void)
{
  static const HAL_StatusTypeDef hal_states[] = {HAL_OK, HAL_ERROR, HAL_BUSY, HAL_TIMEOUT};
  static const ADS1115_Status states[] = {ADS1115_OK, ADS1115_ERROR, ADS1115_BUSY, ADS1115_TIMEOUT};
  const uint8_t tx[] = {0xC3, 0xE3};
  uint8_t rx[2];
  unsigned address, i;
  ADS1115_Port port;
  ADS1115_STM32_BindPort(NULL, &bus);
  ADS1115_STM32_BindPort(&port, NULL);
  assert(port.read == NULL);
  ADS1115_STM32_BindPort(&port, &bus);
  for (address = 0x48; address <= 0x4B; address++)
  for (i = 0; i < 4; i++)
  {
    expected_address = (uint16_t)(address << 1);
    hal_result = hal_states[i];
    assert(port.write(port.context, (uint8_t)address, 1, tx, 2, 20) == states[i]);
    assert(port.read(port.context, (uint8_t)address, 0, rx, 2, 20) == states[i]);
    assert(port.probe(port.context, (uint8_t)address, 3, 20) == states[i]);
  }
  puts("PASS: STM32 address shift, register transactions, all HAL status mappings");

  DWT->CTRL = 0;
  port.delay_us(port.context, 1076);
  assert(delay_calls == 1 && delayed_ms == 2);
  DWT->CTRL = DWT_CTRL_CYCCNTENA_Msk;
  tick_calls = nop_calls = delay_calls = 0;
  counter_runs = 0;
  port.delay_us(port.context, 30);
  assert(delay_calls == 1 && delayed_ms == 1 && nop_calls > 0);
  tick_calls = nop_calls = delay_calls = 0;
  counter_runs = 1;
  DWT->CYCCNT = UINT32_MAX - 2000U;
  port.delay_us(port.context, 30);
  assert(delay_calls == 0 && nop_calls > 0);
  port.delay_us(port.context, 0);
  assert(delay_calls == 0);
  puts("PASS: DWT disabled/stalled fallback, advancing counter and cycle wrap");
  return 0;
}
