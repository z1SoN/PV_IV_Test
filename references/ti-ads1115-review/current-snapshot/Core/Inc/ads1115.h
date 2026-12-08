#ifndef ADS1115_H
#define ADS1115_H

#ifdef __cplusplus
extern "C" {
#endif

#include "stm32f4xx_hal.h"

/* Unshifted 7-bit addresses. The driver shifts once for STM32 HAL. */
#define ADS1115_ADDRESS_GND  0x48U
#define ADS1115_ADDRESS_VDD  0x49U
#define ADS1115_ADDRESS_SDA  0x4AU
#define ADS1115_ADDRESS_SCL  0x4BU

typedef enum
{
  ADS1115_GAIN_6V144 = 0,
  ADS1115_GAIN_4V096,
  ADS1115_GAIN_2V048,
  ADS1115_GAIN_1V024,
  ADS1115_GAIN_0V512,
  ADS1115_GAIN_0V256
} ADS1115_Gain;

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

typedef struct
{
  I2C_HandleTypeDef *i2c;
  uint8_t address_7bit;
  ADS1115_Gain gain;
  ADS1115_DataRate data_rate;
  uint8_t initialized;
  uint8_t idle_known;
} ADS1115_HandleTypeDef;

/* Call from thread/main context with HAL tick running; blocking, not reentrant.
 * Init probes the address, selects single-shot mode and verifies configuration.
 * Reinitialize to change address/gain/rate; do not modify the handle directly.
 */
HAL_StatusTypeDef ADS1115_Init(ADS1115_HandleTypeDef *dev,
                             I2C_HandleTypeDef *i2c, uint8_t address_7bit,
                             ADS1115_Gain gain, ADS1115_DataRate data_rate);

/* Each read starts a NEW conversion and waits for OS=1 before reading data.
 * On failure, *raw is unchanged. SingleEnded channel is 0..3.
 */
HAL_StatusTypeDef ADS1115_Read(ADS1115_HandleTypeDef *dev,
                             ADS1115_Mux mux, int16_t *raw);
HAL_StatusTypeDef ADS1115_ReadSingleEnded(ADS1115_HandleTypeDef *dev,
                                        uint8_t channel, int16_t *raw);

/* Valid gain required. FSR is ADC scaling, not the allowable pin voltage:
 * every analog input must remain between GND and VDD in normal operation.
 */
float ADS1115_RawToVolts(int16_t raw, ADS1115_Gain gain);

#ifdef __cplusplus
}
#endif

#endif /* ADS1115_H */
