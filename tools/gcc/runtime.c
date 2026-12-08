/* Minimal bare-metal runtime for the optional GCC build. IAR uses its own CRT. */
#include <errno.h>
#include <stddef.h>
#include <stdint.h>

extern char _end;
extern char _estack;
extern char _Min_Stack_Size;

void _init(void) {}
void _fini(void) {}

/* Used by newlib-nano if a library operation needs heap memory. Never allocate
 * from an ISR; reserve the same 4 KB stack as the linker and IAR configuration.
 */
void *_sbrk(ptrdiff_t increment)
{
  static uintptr_t heap;
  uintptr_t previous;
  uintptr_t base = (uintptr_t)&_end;
  uintptr_t limit = (uintptr_t)&_estack - (uintptr_t)&_Min_Stack_Size;
  if (heap == 0U) { heap = base; }
  previous = heap;
  if ((increment >= 0 && (uintptr_t)increment > limit - heap) ||
      (increment < 0 && (uintptr_t)(-(increment + 1)) + 1U > heap - base))
  {
    errno = ENOMEM;
    return (void *)-1;
  }
  heap += increment;
  return (void *)previous;
}
