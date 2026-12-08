#include "ads1115.h"

#define ADS1115_REG_CONVERSION      0x00U
#define ADS1115_REG_CONFIG          0x01U
#define ADS1115_CONFIG_OS           0x8000U
#define ADS1115_CONFIG_SINGLE_SHOT  0x0100U
#define ADS1115_CONFIG_COMP_OFF     0x0003U
#define ADS1115_I2C_TIMEOUT_MS      20U
#define ADS1115_INIT_TIMEOUT_MS     160U

/* Cortex-M4 cycle counter gives sub-millisecond waits without disabling IRQs.
 * Keep SysTick running for the HAL I2C timeout and USB interrupt service.
 */
static void ADS1115_DelayUs(uint32_t us)
{
  uint32_t start = DWT->CYCCNT;
  uint32_t cycles = us * (SystemCoreClock / 1000000U);
  while ((uint32_t)(DWT->CYCCNT - start) < cycles) { __NOP(); }
}

static HAL_StatusTypeDef ADS1115_WriteRegister(ADS1115_HandleTypeDef *dev,
                                              uint8_t reg, uint16_t value)
{
  uint8_t bytes[2];
  bytes[0] = (uint8_t)(value >> 8);
  bytes[1] = (uint8_t)value;
  return HAL_I2C_Mem_Write(dev->i2c, (uint16_t)(dev->address_7bit << 1),
                           reg, I2C_MEMADD_SIZE_8BIT, bytes, 2U,
                           ADS1115_I2C_TIMEOUT_MS);
}

static HAL_StatusTypeDef ADS1115_ReadRegister(ADS1115_HandleTypeDef *dev,
                                             uint8_t reg, uint16_t *value)
{
  uint8_t bytes[2];
  HAL_StatusTypeDef status;

  /* HAL sends the pointer, repeated START, then reads MSB followed by LSB. */
  status = HAL_I2C_Mem_Read(dev->i2c, (uint16_t)(dev->address_7bit << 1),
                          reg, I2C_MEMADD_SIZE_8BIT, bytes, 2U,
                          ADS1115_I2C_TIMEOUT_MS);
  if (status == HAL_OK)
  {
    *value = (uint16_t)(((uint16_t)bytes[0] << 8) | bytes[1]);
  }
  return status;
}

static HAL_StatusTypeDef ADS1115_WaitReady(ADS1115_HandleTypeDef *dev,
                                          uint32_t timeout_ms)
{
  uint16_t config;
  uint32_t start = HAL_GetTick();
  HAL_StatusTypeDef status;

  for (;;)
  {
    status = ADS1115_ReadRegister(dev, ADS1115_REG_CONFIG, &config);
    if (status != HAL_OK)
    {
      return status;
    }
    if ((config & ADS1115_CONFIG_OS) != 0U)
    {
      return HAL_OK;
    }
    if ((uint32_t)(HAL_GetTick() - start) >= timeout_ms)
    {
      return HAL_TIMEOUT;
    }
    ADS1115_DelayUs(30U);
  }
}

static uint16_t ADS1115_MakeConfig(const ADS1115_HandleTypeDef *dev,
                                  ADS1115_Mux mux)
{
  return (uint16_t)(((uint16_t)mux << 12) | ((uint16_t)dev->gain << 9) |
                    ADS1115_CONFIG_SINGLE_SHOT |
                    ((uint16_t)dev->data_rate << 5) | ADS1115_CONFIG_COMP_OFF);
}

HAL_StatusTypeDef ADS1115_Init(ADS1115_HandleTypeDef *dev,
                             I2C_HandleTypeDef *i2c, uint8_t address_7bit,
                             ADS1115_Gain gain, ADS1115_DataRate data_rate)
{
  HAL_StatusTypeDef status;
  uint16_t config;
  uint16_t readback;

  if (dev == NULL)
  {
    return HAL_ERROR;
  }
  dev->initialized = 0U;
  dev->idle_known = 0U;
  if ((i2c == NULL) || (address_7bit < ADS1115_ADDRESS_GND) ||
      (address_7bit > ADS1115_ADDRESS_SCL) ||
      ((unsigned int)gain > (unsigned int)ADS1115_GAIN_0V256) ||
      ((unsigned int)data_rate > (unsigned int)ADS1115_RATE_860_SPS))
  {
    return HAL_ERROR;
  }

  dev->i2c = i2c;
  dev->address_7bit = address_7bit;
  dev->gain = gain;
  dev->data_rate = data_rate;
  CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
  DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;

  /* Allow for the ADS1115 power-up interval on a shared supply. */
  HAL_Delay(2U);
  status = HAL_I2C_IsDeviceReady(i2c, (uint16_t)(address_7bit << 1),
                                3U, ADS1115_I2C_TIMEOUT_MS);
  if (status != HAL_OK)
  {
    return status;
  }

  config = ADS1115_MakeConfig(dev, ADS1115_MUX_AIN0_GND);
  /* OS=0 selects idle single-shot mode without starting a conversion. If
   * the MCU reset during continuous conversion, let the old cycle finish.
   * 160 ms covers 8 SPS with the specified -10% data-rate tolerance.
   */
  status = ADS1115_WriteRegister(dev, ADS1115_REG_CONFIG, config);
  if (status != HAL_OK)
  {
    return status;
  }
  status = ADS1115_WaitReady(dev, ADS1115_INIT_TIMEOUT_MS);
  if (status != HAL_OK)
  {
    return status;
  }
  status = ADS1115_ReadRegister(dev, ADS1115_REG_CONFIG, &readback);
  if (status != HAL_OK)
  {
    return status;
  }
  /* OS is live status; all remaining configuration bits must match. */
  if ((readback & 0x7FFFU) != config)
  {
    return HAL_ERROR;
  }
  dev->initialized = 1U;
  dev->idle_known = 1U;
  return HAL_OK;
}

HAL_StatusTypeDef ADS1115_Read(ADS1115_HandleTypeDef *dev,
                             ADS1115_Mux mux, int16_t *raw)
{
  static const uint16_t rates[] = {8U, 16U, 32U, 64U, 128U, 250U, 475U, 860U};
  HAL_StatusTypeDef status;
  uint16_t value;
  uint32_t timeout_ms;

  if ((dev == NULL) || (raw == NULL) || (dev->initialized == 0U) ||
      (dev->i2c == NULL) ||
      ((unsigned int)dev->gain > (unsigned int)ADS1115_GAIN_0V256) ||
      ((unsigned int)dev->data_rate > (unsigned int)ADS1115_RATE_860_SPS) ||
      ((unsigned int)mux > (unsigned int)ADS1115_MUX_AIN3_GND))
  {
    return HAL_ERROR;
  }

  /* ceil(1000 / (0.9 * SPS)) plus startup/tick margin. I2C transactions
   * have their own bounded timeout; this is the conversion polling limit.
   */
  timeout_ms = (10000U + 9U * rates[dev->data_rate] - 1U) /
               (9U * rates[dev->data_rate]) + 3U;

  /* A prior read may have timed out with a conversion still running.
   * Starting while OS=0 would ignore the trigger and risk stale channel data.
   */
  if (dev->idle_known == 0U)
  {
    status = ADS1115_WaitReady(dev, timeout_ms);
    if (status != HAL_OK) { return status; }
  }
  /* A failed/partial I2C write might still have triggered the ADC. */
  dev->idle_known = 0U;
  status = ADS1115_WriteRegister(dev, ADS1115_REG_CONFIG,
             (uint16_t)(ADS1115_MakeConfig(dev, mux) | ADS1115_CONFIG_OS));
  if (status != HAL_OK)
  {
    return status;
  }
  /* Let most of the conversion elapse before polling. This is an optimization,
   * not a completion assumption: OS must still report ready before data read.
   * The delay also covers the roughly 25 us startup/OS busy transition.
   */
  ADS1115_DelayUs(900000U / rates[dev->data_rate] + 30U);
  status = ADS1115_WaitReady(dev, timeout_ms);
  if (status != HAL_OK)
  {
    return status;
  }
  dev->idle_known = 1U;
  status = ADS1115_ReadRegister(dev, ADS1115_REG_CONVERSION, &value);
  if (status == HAL_OK)
  {
    /* Explicit two's-complement decoding, including negative differential data. */
    *raw = (int16_t)((value & 0x8000U) ? (int32_t)value - 65536 : (int32_t)value);
  }
  return status;
}

HAL_StatusTypeDef ADS1115_ReadSingleEnded(ADS1115_HandleTypeDef *dev,
                                        uint8_t channel, int16_t *raw)
{
  if (channel > 3U)
  {
    return HAL_ERROR;
  }
  return ADS1115_Read(dev, (ADS1115_Mux)(ADS1115_MUX_AIN0_GND + channel), raw);
}

float ADS1115_RawToVolts(int16_t raw, ADS1115_Gain gain)
{
  static const float full_scale[] = {6.144f, 4.096f, 2.048f, 1.024f, 0.512f, 0.256f};
  if ((unsigned int)gain > (unsigned int)ADS1115_GAIN_0V256)
  {
    return 0.0f;
  }
  return (float)raw * (full_scale[gain] / 32768.0f);
}
