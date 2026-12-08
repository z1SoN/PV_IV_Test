#include "waveform.h"

uint8_t Waveform_Validate(const Waveform_Config *c)
{
  if (!c || c->shape > 6U || c->low >= c->high || c->high > 39322U ||
      c->period < 10U || c->period > 60000U || c->cycles > 65535U) { return 0U; }
  if (c->shape == 1U && c->cycles != 1U) { return 0U; }
  if (c->shape == 1U && c->edge != 0U && (c->edge < 2U || c->edge > c->period - 2U)) { return 0U; }
  uint8_t uses_duty = (uint8_t)(c->shape == 0U || c->shape == 6U || (c->shape == 1U && c->edge == 0U));
  if (uses_duty && (c->duty < 1U || c->duty > 99U)) { return 0U; }
  if (c->shape >= 2U && c->shape <= 5U && c->period < 100U) { return 0U; }
  uint32_t high_time = c->period * c->duty / 100U;
  if (uses_duty &&
      (high_time < 2U || c->period - high_time < 2U)) { return 0U; }
  if (c->shape == 6U && (c->edge == 0U || c->edge > 10000U || c->edge * 2U > high_time)) { return 0U; }
  return 1U;
}
uint16_t Waveform_CodeAt(const Waveform_Config *c, uint32_t elapsed)
{
  uint32_t t = elapsed % c->period, range = c->high - c->low;
  uint32_t high_time = c->period * c->duty / 100U, low_time = c->period - high_time;
  uint32_t numerator = 0U, denominator = 1U;
  if (c->shape == 0U || c->shape == 1U) {
    /* V2 pulse: edge stores exact pulse width; edge=0 keeps legacy commands. */
    if (c->shape == 1U && c->edge != 0U) { low_time = c->period - c->edge; }
    return (uint16_t)(t < low_time ? c->low : c->high);
  }
  if (c->shape == 2U) {
    uint32_t half = c->period / 2U;
    numerator = t <= half ? t : c->period - t;
    denominator = t <= half ? half : c->period - half;
  } else if (c->shape == 3U || c->shape == 4U) {
    numerator = c->shape == 3U ? t : c->period - 1U - t;
    denominator = c->period - 1U;
  } else if (c->shape == 5U) {
    /* Quarter-wave table for (1-cos(x))/2, scaled to 0..65535. */
    static const uint16_t table[33] = {
      0,158,630,1411,2494,3869,5522,7439,9598,11980,14564,
      17321,20228,23256,26375,29556,32768,35979,39160,42279,
      45307,48214,50971,53555,55937,58096,60013,61666,63041,
      64124,64905,65377,65535
    };
    uint32_t phase = t * 64U * 1024U / c->period;
    if (phase > 32U * 1024U) { phase = 64U * 1024U - phase; }
    uint32_t index = phase / 1024U, fraction = phase % 1024U;
    numerator = table[index];
    if (index < 32U) { numerator += (table[index + 1U] - table[index]) * fraction / 1024U; }
    denominator = 65535U;
  } else {
    if (t < low_time) { numerator = 0U; }
    else if (t < low_time + c->edge) { numerator = t - low_time; }
    else if (t <= c->period - c->edge) { numerator = c->edge; }
    else { numerator = c->period - t; }
    denominator = c->edge;
  }
  return (uint16_t)(c->low + (range * numerator + denominator / 2U) / denominator);
}
