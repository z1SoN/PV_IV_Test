#ifndef HID_PROTOCOL_H
#define HID_PROTOCOL_H
#include <stdint.h>
#include "ads1115.h"
#include "measurement_control.h"

/* 这里描述“信封里放什么”，不包含 STM32/USB 寄存器，便于在电脑上单独测试。
 * HID 自己有 Input/Output 报告方向；下面的 type 是我们给报告内容定义的类型。
 * 本工程不使用 HID Report ID。WebHID 的 sendReport 第一个参数因此固定为 0。
 */
#define HID_PACKET_SIZE 64U
#define HID_WIRE_VERSION 1U
#define HID_TYPE_SAMPLE 0x01U
#define HID_TYPE_ACK 0x02U
#define HID_TYPE_COMMAND 0x03U
#define HID_TYPE_START 0x10U
#define HID_TYPE_STOP 0x11U
#define HID_TYPE_KEEPALIVE 0x12U
#define HID_TEXT_MAX 57U
#define HID_SESSION_OFFSET 60U

/* 多字节整数统一用小端排列：最低的 8 位放在最前面的字节。
 * 不把 C 结构体直接 memcpy 到 USB：结构体可能有填充，电脑也不应猜它的布局。
 */
void HID_WriteU32(uint8_t *out, uint32_t value);
uint32_t HID_ReadU32(const uint8_t *in);
void HID_EncodeSample(uint8_t out[HID_PACKET_SIZE], uint32_t sequence,
                      uint32_t scan_ms, uint32_t skipped, ADS1115_Status status,
                      uint8_t mask, const volatile int16_t raw[4], ADS1115_Gain gain,
                      const Measurement_Config *config);
/* 文本只是 CFG/GET/ACK 的内容，外面仍然套一个固定 64 字节 HID 报告。
 * 返回 1 表示装得下，0 表示长度/指针错误；不截断命令冒充完整命令。
 */
uint8_t HID_EncodeText(uint8_t out[HID_PACKET_SIZE], uint8_t type,
                       const uint8_t *text, uint16_t length);
#endif
