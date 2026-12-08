/* Test-only HAL contract: never include this directory in firmware builds. */
#ifndef TEST_STM32F4XX_HAL_H
#define TEST_STM32F4XX_HAL_H
#include <stdint.h>
typedef enum { HAL_OK, HAL_ERROR, HAL_BUSY, HAL_TIMEOUT } HAL_StatusTypeDef;
typedef struct { unsigned unused; } I2C_HandleTypeDef;
typedef struct {
  uint32_t Mode, Direction, DataSize, CLKPolarity, CLKPhase, FirstBit, NSS,
           TIMode, CRCCalculation;
} SPI_InitTypeDef;
typedef struct { SPI_InitTypeDef Init; } SPI_HandleTypeDef;
typedef struct { unsigned unused; } GPIO_TypeDef;
typedef enum {GPIO_PIN_RESET, GPIO_PIN_SET} GPIO_PinState;
typedef enum {HAL_SPI_STATE_RESET, HAL_SPI_STATE_READY, HAL_SPI_STATE_BUSY} HAL_SPI_StateTypeDef;
#define SPI_MODE_MASTER 1U
#define SPI_DIRECTION_1LINE 2U
#define SPI_DATASIZE_8BIT 3U
#define SPI_POLARITY_LOW 4U
#define SPI_PHASE_2EDGE 5U
#define SPI_FIRSTBIT_MSB 6U
#define SPI_NSS_SOFT 7U
#define SPI_TIMODE_DISABLE 8U
#define SPI_CRCCALCULATION_DISABLE 9U
void HAL_GPIO_WritePin(GPIO_TypeDef *, uint16_t, GPIO_PinState);
HAL_SPI_StateTypeDef HAL_SPI_GetState(SPI_HandleTypeDef *);
HAL_StatusTypeDef HAL_SPI_Transmit(SPI_HandleTypeDef *, uint8_t *, uint16_t, uint32_t);
typedef struct { volatile uint32_t DEMCR; } TestCoreDebug;
typedef struct { volatile uint32_t CTRL, CYCCNT; } TestDWT;
extern TestCoreDebug test_core_debug;
extern TestDWT test_dwt;
#define CoreDebug (&test_core_debug)
#define DWT (&test_dwt)
#define CoreDebug_DEMCR_TRCENA_Msk (1U << 24)
#define DWT_CTRL_CYCCNTENA_Msk 1U
#define I2C_MEMADD_SIZE_8BIT 1U
extern uint32_t SystemCoreClock;
void TestNop(void);
#define __NOP() TestNop()
uint32_t HAL_GetTick(void);
void HAL_Delay(uint32_t ms);
HAL_StatusTypeDef HAL_I2C_Mem_Write(I2C_HandleTypeDef *, uint16_t, uint16_t,
                                   uint16_t, uint8_t *, uint16_t, uint32_t);
HAL_StatusTypeDef HAL_I2C_Mem_Read(I2C_HandleTypeDef *, uint16_t, uint16_t,
                                  uint16_t, uint8_t *, uint16_t, uint32_t);
HAL_StatusTypeDef HAL_I2C_IsDeviceReady(I2C_HandleTypeDef *, uint16_t, uint32_t,
                                      uint32_t);
#endif
