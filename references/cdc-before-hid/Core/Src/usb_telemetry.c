#include "usb_telemetry.h"
#include "usbd_cdc_if.h"
#include <stdio.h>
#include <string.h>

/* 把“测得一次”与“发一次 USB”分开：每轮生成一帧文本，若干帧攒成批次发送。
 * 这样减少 USB 调用开销，但序号、有效位和配置仍保留在每一帧中。
 */
volatile uint32_t usb_upload_skipped;
static uint32_t sequence;
static char batch[1536];
/* char 数组保存文本的各个字符；static 使这块批次空间一直存在。
 * batch_length 记录已用多少字节，batch_frames 记录其中装了多少条扫描记录。
 */
static uint16_t batch_length, batch_frames;
static uint32_t batch_started;

static void FlushBatch(void)
{
  if (batch_length != 0U &&
      CDC_Transmit_FS((uint8_t *)batch, batch_length) == USBD_OK)
  {
    /* CDC 已复制到独立的持久 TX 缓冲，batch 此时才可清空重用。
     * 若 USB 忙，本分支不执行，待发批次保留到下一次尝试。
     */
    batch_length = 0U; batch_frames = 0U;
  }
}

void USB_Telemetry_Poll(void)
{
  if (CDC_HostReady_FS() == 0U)
  {
    /* 主机未打开接收时，不积攒无限历史；将未提交的批次计入 skipped 后丢弃。 */
    usb_upload_skipped += batch_frames;
    batch_length = 0U; batch_frames = 0U;
  }
  else if (batch_length != 0U && (uint32_t)(HAL_GetTick() - batch_started) >= 10U)
  /* 不满一批也不能一直等；批次已有约 10 ms 时尝试发送。USB 忙时仍可能延后。 */
  { FlushBatch(); }
}

void USB_Telemetry_Send(uint32_t scan_ms, ADS1115_Status status, uint8_t valid_mask,
                        const volatile int16_t raw[4], ADS1115_Gain gain,
                        const Measurement_Config *config)
{
  static const int32_t full_scale_uv[] = {6144000, 4096000, 2048000, 1024000, 512000, 256000};
  /* gain 是0..5的枚举编码，作为下标从表中取真正的满量程微伏数值。 */
  char frame[256];
  int32_t uv[4];
  int16_t samples[4];
  uint8_t ch;
  /* 尝试生成一帧就占用一个序号；跳过的上传会形成序号缺口，便于网页发现。 */
  uint32_t frame_sequence = sequence++;
  int length;
  if (raw == NULL || config == NULL || (unsigned int)gain > (unsigned int)ADS1115_GAIN_0V256) { return; }
  USB_Telemetry_Poll();
  if (CDC_HostReady_FS() == 0U) { usb_upload_skipped++; return; }
  for (ch = 0U; ch < 4U; ch++)
  {
    samples[ch] = raw[ch];
    /* 使用整数微伏避免小数文本开销；先转 64 位再乘量程，防止乘积溢出。
     * 所有 raw 都会编码，但接收端必须用 valid_mask 决定哪些是本帧有效值。
     */
    uv[ch] = (int32_t)(((int64_t)samples[ch] * full_scale_uv[gain]) / 32768);
  }
  /* v2 每帧携带“配置版本+四个 MUX”，历史数据按当时设置解释。
   * mask 的 bit0..3 对应 M1..M4，不是物理 AIN 引脚；一帧末尾用换行分界。
   */
  length = snprintf(frame, sizeof(frame),
    "ADS1115,2,%lu,%lu,%u,%u,%d,%d,%d,%d,%ld,%ld,%ld,%ld,%lu,%lu,%u,%u,%u,%u\r\n",
    (unsigned long)frame_sequence, (unsigned long)scan_ms, (unsigned int)status,
    (unsigned int)valid_mask, (int)samples[0], (int)samples[1], (int)samples[2], (int)samples[3],
    (long)uv[0], (long)uv[1], (long)uv[2], (long)uv[3], (unsigned long)usb_upload_skipped,
    (unsigned long)config->revision, config->mux[0], config->mux[1], config->mux[2], config->mux[3]);
  /* snprintf 只把数变成字符并写入 frame，不发送 USB。
   * sizeof(frame) 是本地数组总容量；返回长度达到容量意味着文本被截断，不能发送。
   */
  if (length <= 0 || length >= (int)sizeof(frame)) { usb_upload_skipped++; return; }
  if (batch_length + (uint16_t)length > sizeof(batch)) { FlushBatch(); }
  /* 批次将满时先试着发；若 USB 忙且仍放不下，只丢新帧并计数，不越界写入。 */
  if (batch_length + (uint16_t)length > sizeof(batch)) { usb_upload_skipped++; return; }
  if (batch_length == 0U) { batch_started = HAL_GetTick(); }
  /* 数组名在这里转成首元素地址；batch+batch_length 指向已有文本末尾。
   * memcpy 复制 length 个字节，追加的是已生成的文本，不是复制指针本身。
   */
  memcpy(batch + batch_length, frame, (uint16_t)length);
  batch_length += (uint16_t)length; batch_frames++;
  USB_Telemetry_Poll();
}
