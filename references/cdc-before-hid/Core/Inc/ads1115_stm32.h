#ifndef ADS1115_STM32_H
#define ADS1115_STM32_H

#include "ads1115.h"
#include "stm32f4xx_hal.h"

#ifdef __cplusplus
extern "C" {
#endif

/* 给已经初始化的 STM32 I2C 总线填写 ADS1115 平台接口表。
 * 在 HAL_Init、系统时钟和 I2C 初始化之后，从主循环/线程上下文调用。
 * i2c 句柄要一直有效；此处不配置 GPIO/总线时钟。
 * 微秒等待优先使用 DWT，失效时退回 HAL_Delay，后者会降低吞吐率；
 * 整个使用期间必须保持 HAL tick 及所需中断运行。
 */
void ADS1115_STM32_BindPort(ADS1115_Port *port, I2C_HandleTypeDef *i2c);

#ifdef __cplusplus
}
#endif

#endif /* ADS1115_STM32_H */
