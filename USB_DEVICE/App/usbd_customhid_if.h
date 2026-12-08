#ifndef USBD_CUSTOMHID_IF_H
#define USBD_CUSTOMHID_IF_H
#include "usbd_customhid.h"
#include "hid_protocol.h"
extern USBD_CUSTOM_HID_ItfTypeDef USBD_CustomHID_fops_FS;
/* Ready 表示 USB 已配置且网页发过 START、心跳未超时。仅插线不会自动开始上传。 */
uint8_t USB_HID_HostReady(void);
/* 把 64 字节复制进队列。OK=设备已接管副本，不等于网页已收到/已保存。 */
uint8_t USB_HID_Queue(const uint8_t report[HID_PACKET_SIZE]);
uint8_t USB_HID_SendReply(const uint8_t *text, uint16_t length);
/* 主循环和 USB IN 完成中断都可调用；函数内部保护共享队列。 */
void USB_HID_Poll(void);
#endif
