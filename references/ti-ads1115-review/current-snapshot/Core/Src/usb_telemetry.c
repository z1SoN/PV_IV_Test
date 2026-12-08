#include "usb_telemetry.h"
#include "usbd_cdc_if.h"
#include <stdio.h>
#include <string.h>

volatile uint32_t usb_upload_skipped;
static uint32_t sequence;
static char batch[1536];
static uint16_t batch_length, batch_frames;
static uint32_t batch_started;

static void FlushBatch(void)
{
  if (batch_length != 0U &&
      CDC_Transmit_FS((uint8_t *)batch, batch_length) == USBD_OK)
  {
    /* CDC has copied into its persistent TX buffer; the batch can be reused. */
    batch_length = 0U; batch_frames = 0U;
  }
}

void USB_Telemetry_Poll(void)
{
  if (CDC_HostReady_FS() == 0U)
  {
    usb_upload_skipped += batch_frames;
    batch_length = 0U; batch_frames = 0U;
  }
  else if (batch_length != 0U && (uint32_t)(HAL_GetTick() - batch_started) >= 10U)
  { FlushBatch(); }
}

void USB_Telemetry_Send(uint32_t scan_ms, HAL_StatusTypeDef status, uint8_t valid_mask,
                        const volatile int16_t raw[4], ADS1115_Gain gain,
                        const Measurement_Config *config)
{
  static const int32_t full_scale_uv[] = {6144000, 4096000, 2048000, 1024000, 512000, 256000};
  char frame[256];
  int32_t uv[4];
  int16_t samples[4];
  uint8_t ch;
  uint32_t frame_sequence = sequence++;
  int length;
  if (raw == NULL || config == NULL || (unsigned int)gain > (unsigned int)ADS1115_GAIN_0V256) { return; }
  USB_Telemetry_Poll();
  if (CDC_HostReady_FS() == 0U) { usb_upload_skipped++; return; }
  for (ch = 0U; ch < 4U; ch++)
  {
    samples[ch] = raw[ch];
    uv[ch] = (int32_t)(((int64_t)samples[ch] * full_scale_uv[gain]) / 32768);
  }
  /* v2 appends the configuration revision and four MUX selections. Mask bits
   * refer to measurement slots, not physical inputs. Never relabel old data.
   */
  length = snprintf(frame, sizeof(frame),
    "ADS1115,2,%lu,%lu,%u,%u,%d,%d,%d,%d,%ld,%ld,%ld,%ld,%lu,%lu,%u,%u,%u,%u\r\n",
    (unsigned long)frame_sequence, (unsigned long)scan_ms, (unsigned int)status,
    (unsigned int)valid_mask, (int)samples[0], (int)samples[1], (int)samples[2], (int)samples[3],
    (long)uv[0], (long)uv[1], (long)uv[2], (long)uv[3], (unsigned long)usb_upload_skipped,
    (unsigned long)config->revision, config->mux[0], config->mux[1], config->mux[2], config->mux[3]);
  if (length <= 0 || length >= (int)sizeof(frame)) { usb_upload_skipped++; return; }
  if (batch_length + (uint16_t)length > sizeof(batch)) { FlushBatch(); }
  if (batch_length + (uint16_t)length > sizeof(batch)) { usb_upload_skipped++; return; }
  if (batch_length == 0U) { batch_started = HAL_GetTick(); }
  memcpy(batch + batch_length, frame, (uint16_t)length);
  batch_length += (uint16_t)length; batch_frames++;
  USB_Telemetry_Poll();
}
