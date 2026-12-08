#include "dac8560.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

typedef struct {
  unsigned calls, fail_at;
  DAC8560_Status failure;
  uint8_t bytes[4];
  uint16_t length;
  uint8_t first_frames[3][4];
  uint16_t first_lengths[3];
} Bus;
static DAC8560_Status transfer(void *opaque, const uint8_t *bytes,
                               uint16_t length, uint32_t timeout)
{
  Bus *bus = opaque;
  assert(timeout == 20U);
  assert(length == 3U || length == 4U);
  memcpy(bus->bytes, bytes, length);
  bus->length = length;
  if (bus->calls < 3U) {
    memcpy(bus->first_frames[bus->calls], bytes, length);
    bus->first_lengths[bus->calls] = length;
  }
  bus->calls++;
  return bus->calls == bus->fail_at ? bus->failure : DAC8560_OK;
}
static void frame(Bus *bus, const uint8_t *expected, uint16_t length)
{
  assert(bus->length == length);
  assert(memcmp(bus->bytes, expected, length) == 0);
}
int main(void)
{
  Bus bus = {0};
  DAC8560_Port port = {&bus, transfer};
  DAC8560_HandleTypeDef dev = {0};
  uint16_t converted = 123U;
  const uint8_t ref_on[] = {0x49, 0x04, 0x01, 0};
  const uint8_t ref_first[] = {0x4c, 0x04, 0, 0};
  const uint8_t zero[] = {0, 0, 0};
  const uint8_t ref_off[] = {0x48, 0x04, 0x01, 0};
  assert(DAC8560_Init(NULL, &port) == DAC8560_ERROR);
  assert(DAC8560_WriteCode(&dev, 1) == DAC8560_ERROR);
  assert(DAC8560_Init(&dev, &port) == DAC8560_OK);
  assert(bus.calls == 3 && dev.last_code == 0 && dev.initialized);
  assert(dev.internal_reference && dev.reference_sent && dev.code_sent);
  assert(bus.first_lengths[0] == 3 && bus.first_lengths[1] == 4 && bus.first_lengths[2] == 4);
  assert(memcmp(bus.first_frames[0], zero, 3) == 0);
  assert(memcmp(bus.first_frames[1], ref_first, 4) == 0);
  assert(memcmp(bus.first_frames[2], ref_on, 4) == 0);
  frame(&bus, ref_on, 4);
  /* Exhaust all output codes: wire byte order and voltage round-trip. */
  for (uint32_t code = 0; code <= 65535U; code++) {
    uint8_t expected[] = {0, (uint8_t)(code >> 8), (uint8_t)code};
    assert(DAC8560_WriteCode(&dev, (uint16_t)code) == DAC8560_OK);
    frame(&bus, expected, 3);
    assert(dev.last_code == code && dev.power_mode == DAC8560_NORMAL);
    uint32_t uv = DAC8560_CodeToMicrovolts((uint16_t)code, 2500000U);
    assert(DAC8560_MicrovoltsToCode(uv, 2500000U, &converted) == DAC8560_OK);
    assert(converted == code);
  }
  for (unsigned mode = 1; mode <= 3; mode++) {
    uint8_t expected[] = {(uint8_t)mode, 0xff, 0xff};
    assert(DAC8560_SetPowerMode(&dev, (DAC8560_PowerMode)mode) == DAC8560_OK);
    frame(&bus, expected, 3);
    assert(dev.last_code == 65535U);
  }
  assert(DAC8560_SetPowerMode(&dev, DAC8560_NORMAL) == DAC8560_OK);
  unsigned calls = bus.calls;
  assert(DAC8560_SetPowerMode(&dev, (DAC8560_PowerMode)-1) == DAC8560_RANGE);
  assert(DAC8560_SetInternalReference(&dev, 2) == DAC8560_RANGE);
  assert(bus.calls == calls);
  assert(DAC8560_SetInternalReference(&dev, 0) == DAC8560_OK);
  frame(&bus, ref_off, 4);
  assert(dev.internal_reference == 0 && dev.reference_sent);
  assert(DAC8560_SetInternalReference(&dev, 1) == DAC8560_OK);
  assert(bus.calls == calls + 3);
  assert(DAC8560_WriteMicrovolts(&dev, 1250000U, 2500000U) == DAC8560_OK);
  assert(dev.last_code == 32768U);
  assert(DAC8560_CodeToMicrovolts(65535, 2500000U) == 2499962U);
  assert(DAC8560_MicrovoltsToCode(2500000U, 2500000U, &converted) == DAC8560_OK);
  assert(converted == 65535U);
  assert(DAC8560_MicrovoltsToCode(0, 0, &converted) == DAC8560_RANGE);
  assert(DAC8560_MicrovoltsToCode(2500001U, 2500000U, &converted) == DAC8560_RANGE);
  assert(converted == 65535U);
  assert(DAC8560_MicrovoltsToCode(0, 1, NULL) == DAC8560_ERROR);
  assert(DAC8560_MicrovoltsToCode(UINT32_MAX, UINT32_MAX, &converted) == DAC8560_OK);
  assert(converted == 65535U); /* catches a 32-bit intermediate overflow */

  /* Each init frame may fail; no later frame may be emitted afterwards. */
  for (unsigned stage = 1; stage <= 3; stage++) {
    for (unsigned failure = DAC8560_ERROR; failure <= DAC8560_TIMEOUT; failure++) {
      bus = (Bus){.fail_at = stage, .failure = (DAC8560_Status)failure};
      assert(DAC8560_Init(&dev, &port) == (DAC8560_Status)failure);
      assert(bus.calls == stage && !dev.initialized);
      assert(!dev.code_sent && !dev.reference_sent);
      assert(DAC8560_WriteCode(&dev, 123) == DAC8560_ERROR);
    }
  }
  bus = (Bus){0};
  assert(DAC8560_Init(&dev, &port) == DAC8560_OK);
  assert(DAC8560_Init(&dev, &dev.port) == DAC8560_OK);
  bus.fail_at = bus.calls + 1; bus.failure = DAC8560_TIMEOUT;
  assert(DAC8560_WriteCode(&dev, 999) == DAC8560_TIMEOUT);
  assert(!dev.code_sent && !dev.reference_sent);
  assert(DAC8560_SetPowerMode(&dev, DAC8560_NORMAL) == DAC8560_ERROR);
  assert(DAC8560_WriteCode(&dev, 123) == DAC8560_OK);
  assert(dev.last_code == 123 && dev.code_sent);
  assert(DAC8560_Init(&dev, NULL) == DAC8560_ERROR);
  assert(!dev.initialized && !dev.code_sent && !dev.reference_sent);
  puts("DAC8560 core: 65536 codes, reference/power sequences, bounds and failures passed");
  return 0;
}
