#ifndef USB_TELEMETRY_H
#define USB_TELEMETRY_H
#include "ads1115.h"
#include "measurement_control.h"
/* 累计未能提交给 USB 的扫描帧；它不是 ADC 转换失败的计数。 */
extern volatile uint32_t usb_upload_skipped;
/* 主循环定期调用，处理满 10 ms 的待发批次或主机断开后的清理。 */
void USB_Telemetry_Poll(void);
/* 把一次扫描的状态、有效位、原始码、配置快照编码为 v2 数据帧。
 * 有效位以测量位置 M1..M4 为索引；失败位置的旧 raw 不代表本帧有效。
 */
void USB_Telemetry_Send(uint32_t scan_ms, ADS1115_Status status, uint8_t valid_mask,
                        const volatile int16_t raw[4], ADS1115_Gain gain,
                        const Measurement_Config *config);
#endif
