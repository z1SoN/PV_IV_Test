#ifndef MEASUREMENT_CONTROL_H
#define MEASUREMENT_CONTROL_H
#include <stdint.h>

/* 网页的 M1..M4 是四个测量位置：每个位置存一个 MUX 编码，8 表示跳过。 */
#define MEASUREMENT_DISABLED 8U
typedef struct
{
  uint8_t mux[4]; /* 0..7 是 ADS1115 输入组合；M1 不一定等于物理 AIN0。 */
  /* 每次接受新配置后递增，上传数据随附版本，历史读数能追溯当时的接法。 */
  uint32_t revision;
} Measurement_Config;

/* Rx/Reset 在 USB 中断中快速接收/清理；Poll 在扫描边界解析并应用。
 * SendReply 在主循环尝试发 ACK，USB 忙时留待下次，不在中断里等待。
 */
void MeasurementControl_Rx(const uint8_t *data, uint32_t length);
void MeasurementControl_ResetRx(void);
void MeasurementControl_Poll(Measurement_Config *config);
void MeasurementControl_SendReply(void);
#endif
