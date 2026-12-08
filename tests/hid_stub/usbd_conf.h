/* 仅供电脑测试：真实固件从 USB_DEVICE/Target 读取自己的 usbd_conf.h。 */
#ifndef HID_TEST_USBD_CONF_H
#define HID_TEST_USBD_CONF_H
#include <stdint.h>
#include <stddef.h>
#include <string.h>
#include "stm32f4xx.h"
#define __STATIC_INLINE static inline
#define __IO volatile
#define __PACKED __attribute__((packed))
#define UNUSED(x) ((void)(x))
#define USBD_MAX_NUM_INTERFACES 1U
#define USBD_MAX_NUM_CONFIGURATION 1U
#define USBD_MAX_STR_DESC_SIZ 512U
#define USBD_DEBUG_LEVEL 0U
#define USBD_LPM_ENABLED 0U
#define USBD_SELF_POWERED 1U
#define CUSTOM_HID_EPIN_SIZE 64U
#define CUSTOM_HID_EPOUT_SIZE 64U
#define USBD_CUSTOMHID_OUTREPORT_BUF_SIZE 64U
#define USBD_CUSTOM_HID_REPORT_DESC_SIZE 27U
#define CUSTOM_HID_FS_BINTERVAL 1U
#define USBD_CUSTOMHID_REPORT_BUFFER_EVENT_ENABLED
void *TestUsbAllocate(uint32_t size);
void TestUsbFree(void *p);
#define USBD_malloc TestUsbAllocate
#define USBD_free TestUsbFree
#define USBD_memset memset
#define USBD_memcpy memcpy
#endif
