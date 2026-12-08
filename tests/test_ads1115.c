#include "ads1115.h"
#include <assert.h>
#include <stddef.h>
#include <stdio.h>

typedef struct
{
  uint64_t us, ready_at;
  uint16_t config, sample, last_trigger;
  uint8_t address, active, never_ready, mismatch;
  unsigned triggers, ignored_triggers;
  ADS1115_Status read_status, write_status, probe_status;
} FakeADC;

static ADS1115_Status Write(void *ctx, uint8_t address, uint8_t reg,
                            const uint8_t *bytes, uint16_t length, uint32_t timeout)
{
  static const unsigned rates[] = {8, 16, 32, 64, 128, 250, 475, 860};
  FakeADC *f = ctx;
  uint16_t config;
  assert(address == f->address && reg == 1 && length == 2 && timeout > 0);
  if (f->write_status != ADS1115_OK) { return f->write_status; }
  config = (uint16_t)((uint16_t)bytes[0] << 8 | bytes[1]);
  if (config & 0x8000U)
  {
    if (f->active && (f->never_ready || f->us < f->ready_at))
    { f->ignored_triggers++; return ADS1115_OK; }
    f->triggers++;
    f->last_trigger = config;
    f->ready_at = f->us + 1000000U / rates[(config >> 5) & 7U] + 25U;
    f->active = 1;
  }
  f->config = config & 0x7FFFU;
  return ADS1115_OK;
}

static ADS1115_Status Read(void *ctx, uint8_t address, uint8_t reg,
                           uint8_t *bytes, uint16_t length, uint32_t timeout)
{
  FakeADC *f = ctx;
  uint16_t value;
  assert(address == f->address && reg <= 1 && length == 2 && timeout > 0);
  if (f->read_status != ADS1115_OK) { return f->read_status; }
  if (f->active && !f->never_ready && f->us >= f->ready_at) { f->active = 0; }
  if (reg == 1)
  {
    value = (uint16_t)(f->config | (f->active ? 0 : 0x8000U));
    if (f->mismatch) { value ^= 0x0200U; }
  }
  else
  {
    assert(!f->active); /* Never read an unfinished conversion. */
    value = f->sample;
  }
  bytes[0] = (uint8_t)(value >> 8);
  bytes[1] = (uint8_t)value;
  return ADS1115_OK;
}

static ADS1115_Status Probe(void *ctx, uint8_t address, uint32_t trials,
                            uint32_t timeout)
{
  FakeADC *f = ctx;
  assert(address == f->address && trials == 3 && timeout > 0);
  return f->probe_status;
}

static uint32_t Millis(void *ctx) { return (uint32_t)(((FakeADC *)ctx)->us / 1000U); }
static void Delay(void *ctx, uint32_t us) { ((FakeADC *)ctx)->us += us; }
static ADS1115_Port Port(FakeADC *f)
{
  ADS1115_Port port = {f, Write, Read, Probe, Millis, Delay};
  return port;
}
static void Init(FakeADC *f, ADS1115_HandleTypeDef *dev, ADS1115_Port *port)
{
  *f = (FakeADC){.address = ADS1115_ADDRESS_GND};
  *port = Port(f);
  assert(ADS1115_Init(dev, port, f->address, ADS1115_GAIN_4V096,
                     ADS1115_RATE_860_SPS) == ADS1115_OK);
}

static void Configurations(void)
{
  unsigned gain, rate, mux, address;
  unsigned combinations = 0;
  ADS1115_HandleTypeDef dev;
  for (address = 0x48; address <= 0x4B; address++)
  for (gain = 0; gain < 6; gain++)
  for (rate = 0; rate < 8; rate++)
  {
    FakeADC f = {.address = (uint8_t)address};
    ADS1115_Port port = Port(&f);
    assert(ADS1115_Init(&dev, &port, (uint8_t)address, (ADS1115_Gain)gain,
                       (ADS1115_DataRate)rate) == ADS1115_OK);
    /* Init copied the callbacks; a temporary port table need not stay alive. */
    port = (ADS1115_Port){0};
    for (mux = 0; mux < 8; mux++)
    {
      int16_t raw = 123;
      f.sample = 0x8000U;
      assert(ADS1115_Read(&dev, (ADS1115_Mux)mux, &raw) == ADS1115_OK);
      assert(raw == -32768);
      assert(f.last_trigger == (uint16_t)(0x8103U | mux << 12 | gain << 9 | rate << 5));
      assert(f.ignored_triggers == 0);
      combinations++;
    }
  }
  printf("PASS: %u configuration/address combinations\n", combinations);
}

static void FailuresAndRecovery(void)
{
  FakeADC f;
  ADS1115_HandleTypeDef dev = {0};
  ADS1115_Port port;
  int16_t raw = 123;
  unsigned triggers;
  Init(&f, &dev, &port);
  assert(ADS1115_Read(&dev, (ADS1115_Mux)8, &raw) == ADS1115_ERROR);
  assert(ADS1115_ReadSingleEnded(&dev, 4, &raw) == ADS1115_ERROR);
  assert(ADS1115_Read(NULL, ADS1115_MUX_AIN0_GND, &raw) == ADS1115_ERROR);
  assert(ADS1115_Read(&dev, ADS1115_MUX_AIN0_GND, NULL) == ADS1115_ERROR);
  f.write_status = ADS1115_BUSY;
  assert(ADS1115_Read(&dev, ADS1115_MUX_AIN0_GND, &raw) == ADS1115_BUSY);
  assert(raw == 123 && !dev.idle_known);
  f.write_status = ADS1115_OK;
  f.read_status = ADS1115_ERROR;
  assert(ADS1115_Read(&dev, ADS1115_MUX_AIN1_GND, &raw) == ADS1115_ERROR);
  assert(raw == 123);
  f.read_status = ADS1115_OK;

  /* ADC never finishes: bounded timeout, no stale sample, no retrigger. */
  f.never_ready = 1;
  assert(ADS1115_Read(&dev, ADS1115_MUX_DIFF_2_3, &raw) == ADS1115_TIMEOUT);
  triggers = f.triggers;
  assert(raw == 123 && !dev.idle_known);
  assert(ADS1115_Read(&dev, ADS1115_MUX_AIN3_GND, &raw) == ADS1115_TIMEOUT);
  assert(f.triggers == triggers && f.ignored_triggers == 0);
  f.never_ready = 0;
  f.sample = 0xFFFFU;
  assert(ADS1115_Read(&dev, ADS1115_MUX_AIN3_GND, &raw) == ADS1115_OK);
  assert(raw == -1 && dev.idle_known && f.triggers == triggers + 1);

  /* Timeout arithmetic must also work across uint32_t tick wrap. */
  f.us = ((uint64_t)UINT32_MAX - 1U) * 1000U;
  f.never_ready = 1;
  assert(ADS1115_Read(&dev, ADS1115_MUX_AIN0_GND, &raw) == ADS1115_TIMEOUT);
  assert(raw == -1 && Millis(&f) < 10U);

  Init(&f, &dev, &port);
  f.mismatch = 1;
  assert(ADS1115_Init(&dev, &port, f.address, ADS1115_GAIN_4V096,
                     ADS1115_RATE_860_SPS) == ADS1115_ERROR);
  assert(!dev.initialized);
  f.mismatch = 0;
  f.probe_status = ADS1115_TIMEOUT;
  assert(ADS1115_Init(&dev, &port, f.address, ADS1115_GAIN_4V096,
                     ADS1115_RATE_860_SPS) == ADS1115_TIMEOUT);
  port.delay_us = NULL;
  assert(ADS1115_Init(&dev, &port, f.address, ADS1115_GAIN_4V096,
                     ADS1115_RATE_860_SPS) == ADS1115_ERROR);
  puts("PASS: invalid ports/arguments, I2C failures, ADC timeout, recovery, tick wrap");
}

static void Samples(void)
{
  static const uint16_t words[] = {0x0000, 0x7FFF, 0x8000, 0xFFFF};
  static const int16_t expected[] = {0, 32767, -32768, -1};
  FakeADC f;
  ADS1115_HandleTypeDef dev;
  ADS1115_Port port;
  unsigned i;
  Init(&f, &dev, &port);
  for (i = 0; i < 4; i++)
  {
    int16_t raw = 123;
    f.sample = words[i];
    assert(ADS1115_ReadSingleEnded(&dev, (uint8_t)i, &raw) == ADS1115_OK);
    assert(raw == expected[i]);
    assert(((f.last_trigger >> 12) & 7U) == i + 4U);
  }
  assert(ADS1115_RawToVolts(-32768, ADS1115_GAIN_4V096) == -4.096f);
  puts("PASS: signed samples, single-ended MUX mapping, voltage scaling");
}

int main(void)
{
  Configurations();
  FailuresAndRecovery();
  Samples();
  return 0;
}
