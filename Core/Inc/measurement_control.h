#ifndef MEASUREMENT_CONTROL_H
#define MEASUREMENT_CONTROL_H
#include <stdint.h>
#include "dac8560.h"

/* Keep four wire slots for HID compatibility; only the first three are sampled.
 * AIN0-AIN1 differential, AIN2-GND, AIN3-GND, disabled.
 */
#define MEASUREMENT_DISABLED 8U
#define MEASUREMENT_FIXED_CONFIG {{0U, 6U, 7U, MEASUREMENT_DISABLED}, 0U}
#define MEASUREMENT_FIXED_VALID_MASK 0x07U
typedef struct
{
  uint8_t mux[4]; /* 0..7 是 ADS1115 输入组合；M1 不一定等于物理 AIN0。 */
  /* Fixed firmware keeps revision zero; retained for historical HID readers. */
  uint32_t revision;
} Measurement_Config;

/* Rx/Reset 在 USB 中断中快速接收/清理；Poll 在扫描边界解析查询并拒绝改写。
 * SendReply 在主循环尝试发 ACK，USB 忙时留待下次，不在中断里等待。
 */
void MeasurementControl_Rx(const uint8_t *data, uint32_t length);
void MeasurementControl_ResetRx(void);
void MeasurementControl_Poll(const Measurement_Config *config);
void MeasurementControl_SendReply(void);
/* 绑定 main 中长期存在的 DAC 句柄；不在 USB 中断里执行 SPI。 */
void MeasurementControl_BindDac(DAC8560_HandleTypeDef *dev);
/* Raw EN level: push-pull 0 = enable, 1 = shutdown. Binding is read-only. */
void MeasurementControl_BindEn(void (*write_level)(uint8_t),
  uint8_t (*read_output)(void), uint8_t (*read_pin)(void));
/* 可选的扫描控制接口；当前实板绑定 NULL，EN 使用上面的独立手动接口。
 * NULL 时 LOADARM 只开启 DAC 扫描会话，软件状态不代表外部 EN 实际电平。
 */
void MeasurementControl_BindLoad(void (*set_enabled)(uint8_t enabled));
void MeasurementControl_LoadSafetyPoll(void);
void MeasurementControl_UpdateAdcReady(uint8_t ready);
/* 一轮有效 ADC 测量后检查负载输入的 I/V/P；微伏值保持原始符号。
 * 此为采样后的软件保护，不替代电源自身限流和硬件快速保护。
 */
void MeasurementControl_UpdateLoadSample(int32_t diff_uv, int32_t ain2_uv);
uint8_t MeasurementControl_LoadEnabled(void);
/* Wave timing runs from SysTick. write_async starts a persistent-buffer SPI IT
 * transfer, never waits; abort runs only in the main loop before blocking SPI. */
void MeasurementControl_BindWave(uint8_t (*write_async)(uint16_t), void (*abort)(void));
void MeasurementControl_WaveTick(void);
void MeasurementControl_WaveComplete(uint8_t success);
#endif
