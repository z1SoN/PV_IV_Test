#include "usb_telemetry.h"
#include "usbd_customhid_if.h"

volatile uint32_t usb_upload_skipped;
static uint32_t sequence;

static void CountSkipped(void)
{
  /* USB 会话重置中断也会增加同一计数。++ 包含“读、加、写”三步，
   * volatile 不会使它自动原子化，因此主循环的修改需要短暂保护。 */
  uint32_t saved = __get_PRIMASK();
  __disable_irq(); usb_upload_skipped++; __set_PRIMASK(saved);
}

void USB_Telemetry_Poll(void)
{
  /* 主循环及 IN 完成中断共同推进队列，不等下一轮扫描才发后续报告。 */
  USB_HID_Poll();
}

void USB_Telemetry_Send(uint32_t scan_ms, ADS1115_Status status, uint8_t valid_mask,
                        const volatile int16_t raw[4], ADS1115_Gain gain,
                        const Measurement_Config *config)
{
  uint8_t report[HID_PACKET_SIZE];
  uint32_t frame_sequence = sequence++;
  if (raw == NULL || config == NULL || (unsigned int)gain > (unsigned int)ADS1115_GAIN_0V256) { return; }
  USB_HID_Poll();
  if (USB_HID_HostReady() == 0U) { CountSkipped(); return; }
  /* 原来的 snprintf 长文本改成二进制。一个扫描对应一个 64 字节 Input 报告。
   * report 是局部数组；Queue 返回前复制进持久队列，离开本函数后不会悬空。
   * 满时丢新帧并计数，序号仍递增，网页能看到缺口；不覆盖等待发送的旧帧。
   */
  HID_EncodeSample(report, frame_sequence, scan_ms, usb_upload_skipped,
                   status, valid_mask, raw, gain, config);
  if (USB_HID_Queue(report) != USBD_OK) { CountSkipped(); }
}
