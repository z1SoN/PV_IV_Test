#ifndef WAVEFORM_H
#define WAVEFORM_H
#include <stdint.h>
/* 0 square, 1 single pulse, 2 triangle, 3 rising saw, 4 falling saw,
 * 5 raised cosine (sine with a minimum start), 6 trapezoid. Time is ms.
 * edge: exact width for pulse, shared rise/fall time for trapezoid, unused otherwise.
 * duty: square or trapezoid pulse-segment percent; legacy pulse only if edge=0. */
typedef struct {
  uint32_t shape, low, high, period, duty, cycles, edge;
} Waveform_Config;
uint8_t Waveform_Validate(const Waveform_Config *config);
uint16_t Waveform_CodeAt(const Waveform_Config *config, uint32_t elapsed);
#endif
