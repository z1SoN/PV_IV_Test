#include "hid_protocol.h"
#include <string.h>

void HID_WriteU32(uint8_t *out, uint32_t value)
{
  /* 例如 0x12345678 分成 78 56 34 12。>> 是右移，不是指针运算。
   * uint8_t 转换只保留最低 8 位，每次写入数组中的一个字节。
   */
  out[0] = (uint8_t)value;
  out[1] = (uint8_t)(value >> 8);
  out[2] = (uint8_t)(value >> 16);
  out[3] = (uint8_t)(value >> 24);
}

uint32_t HID_ReadU32(const uint8_t *in)
{
  /* 先转成 32 位再左移，避免小整数提升后在最高位发生有符号溢出。 */
  return (uint32_t)in[0] | ((uint32_t)in[1] << 8) |
         ((uint32_t)in[2] << 16) | ((uint32_t)in[3] << 24);
}

void HID_EncodeSample(uint8_t out[HID_PACKET_SIZE], uint32_t sequence,
                      uint32_t scan_ms, uint32_t skipped, ADS1115_Status status,
                      uint8_t mask, const volatile int16_t raw[4], ADS1115_Gain gain,
                      const Measurement_Config *config)
{
  static const int32_t scale_uv[] = {6144000,4096000,2048000,1024000,512000,256000};
  uint8_t ch;
  /* 报告先清零，保证预留区域不会泄露栈上旧数据，接收端也能检查版本格式。 */
  memset(out, 0, HID_PACKET_SIZE);
  out[0] = HID_TYPE_SAMPLE; out[1] = HID_WIRE_VERSION;
  out[2] = (uint8_t)status; out[3] = mask;
  HID_WriteU32(out + 4, sequence);
  HID_WriteU32(out + 8, scan_ms);
  HID_WriteU32(out + 12, skipped);
  HID_WriteU32(out + 16, config->revision);
  for (ch = 0U; ch < 4U; ch++)
  {
    int16_t sample = raw[ch];
    uint16_t bits = (uint16_t)sample;
    int32_t uv = (int32_t)(((int64_t)sample * scale_uv[gain]) / 32768);
    out[20U + ch] = config->mux[ch];
    /* 负数转成 uint16_t 后保留其 16 位二进制编码；网页用 getInt16 还原符号。 */
    out[24U + ch * 2U] = (uint8_t)bits;
    out[25U + ch * 2U] = (uint8_t)(bits >> 8);
    HID_WriteU32(out + 32U + ch * 4U, (uint32_t)uv);
  }
  /* 48..59 预留；60..63 的连接编号由传输层入队时填写。
   * 序号和连接编号用途不同：序号检查数据缺口，连接编号隔离上次连接的迟到数据。
   */
}

uint8_t HID_EncodeText(uint8_t out[HID_PACKET_SIZE], uint8_t type,
                       const uint8_t *text, uint16_t length)
{
  if (out == NULL || text == NULL || length == 0U || length > HID_TEXT_MAX) { return 0U; }
  memset(out, 0, HID_PACKET_SIZE);
  out[0] = type; out[1] = HID_WIRE_VERSION; out[2] = (uint8_t)length;
  /* out+3 是目标地址，text 是源地址；memcpy 真正复制字符，不是保存 text 指针。 */
  memcpy(out + 3, text, length);
  return 1U;
}
