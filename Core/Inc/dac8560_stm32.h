#ifndef DAC8560_STM32_H
#define DAC8560_STM32_H

#include "dac8560.h"
#include "stm32f4xx_hal.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct
{
  /* 这是平台对象，核心只把它当作 void * context 传回来。
   * SPI 句柄和本结构体都应放在全局/静态存储区，不能绑定即将退出的局部对象。
   */
  SPI_HandleTypeDef *spi;
  GPIO_TypeDef *sync_port;
  uint16_t sync_pin;
} DAC8560_STM32_Context;

/* 先初始化 GPIO 和 SPI1，再绑定；与 ADS1115 的 BindPort 一样，
 * 这里只填接口表，不替应用选择 SPI 引脚或分频。
 * 本适配层要求：主机、单线只发送、8 位、低电平空闲、第二沿采样、
 * MSB 先发、软件 NSS、TI 模式和 CRC 均关闭。必须在中断开启的主循环调用。
 */
void DAC8560_STM32_BindPort(DAC8560_Port *port, DAC8560_STM32_Context *context,
                          SPI_HandleTypeDef *spi, GPIO_TypeDef *sync_port,
                          uint16_t sync_pin);

#ifdef __cplusplus
}
#endif
#endif /* DAC8560_STM32_H */
