#include "usbd_customhid_if.h"
#include "usb_device.h"
#include "usb_telemetry.h"
#include <string.h>

/* extern 是声明：对象本体在 usb_device.c 中，这里引用同一个 USB 设备句柄。 */
extern USBD_HandleTypeDef hUsbDeviceFS;

/* ST 原例程用多个报告编号控制 LED/读取板载 ADC；这里换成一个通用信封。
 * 0xFF00 是厂商自定义 Usage Page，不把设备声明成键盘或鼠标。
 * REPORT_SIZE=8、REPORT_COUNT=64，所以一个 Input/Output 报告都是 64 字节。
 * 描述符中没有 0x85 REPORT_ID 条目，因此数据前面也不添加报告编号字节。
 */
__ALIGN_BEGIN static uint8_t report_descriptor[USBD_CUSTOM_HID_REPORT_DESC_SIZE] __ALIGN_END = {
  0x06, 0x00, 0xFF,  /* Usage Page = 0xFF00，低字节在前 */
  0x09, 0x01,        /* Usage = 1，本项目的数据采集接口 */
  0xA1, 0x01,        /* Collection(Application)：开始描述一组应用报告 */
  0x15, 0x00,        /* Logical Minimum = 0 */
  0x26, 0xFF, 0x00,  /* Logical Maximum = 255，每个字段是无符号字节 */
  0x75, 0x08,        /* Report Size = 8 bit */
  0x95, 0x40,        /* Report Count = 64 */
  0x09, 0x01, 0x81, 0x02, /* Input(Data,Variable,Absolute)：设备发给电脑 */
  0x95, 0x40,
  0x09, 0x02, 0x91, 0x02, /* Output：电脑发给设备 */
  0xC0               /* End Collection */
};

#define QUEUE_SIZE 16U
#define HOST_LEASE_MS 15000U
/* queue 保存尚未提交的报告。发送中的报告另外复制到 tx_buffer，直到 IN 完成。
 * 不能把局部数组直接交给 USB 后就返回：硬件可能稍后才从那个地址读取。
 */
static uint8_t queue[QUEUE_SIZE][HID_PACKET_SIZE];
__ALIGN_BEGIN static uint8_t tx_buffer[HID_PACKET_SIZE] __ALIGN_END;
static uint8_t read_at, write_at, count;
static volatile uint8_t host_active;
static volatile uint32_t host_token, host_seen;

static void ResetSession(void)
{
  uint8_t i;
  /* 此函数只从 USB 中断或关中断的临界区调用，不与主循环同时修改索引。
   * 未提交的采样报告算作跳过；命令回复不能混入采样跳过计数。
   */
  for (i = 0U; i < count; i++)
  { if (queue[(read_at + i) % QUEUE_SIZE][0] == HID_TYPE_SAMPLE) { usb_upload_skipped++; } }
  read_at = 0U; write_at = 0U; count = 0U; host_active = 0U;
  MeasurementControl_ResetRx();
}

static int8_t HID_Init(void) { ResetSession(); return (int8_t)USBD_OK; }
static int8_t HID_DeInit(void) { ResetSession(); return (int8_t)USBD_OK; }

static int8_t HID_OutEvent(uint8_t *report)
{
  /* ST 类驱动已检查这是完整的 64 字节 Output 报告。
   * 中断这里只做很短的分发、复制和重装接收，不调用 ADS1115_Read。
   */
  uint32_t token = HID_ReadU32(report + HID_SESSION_OFFSET);
  if (report[1] == HID_WIRE_VERSION)
  {
    if (report[0] == HID_TYPE_START && token != 0U)
    { ResetSession(); host_token = token; host_seen = HAL_GetTick(); host_active = 1U; }
    else if (token != 0U && token == host_token)
    {
      if (report[0] == HID_TYPE_STOP) { ResetSession(); }
      /* 浏览器后台定时器可能暂停。相同连接的下一次心跳允许恢复上传；
       * 超时期间只丢待发报告，不修改通道配置。 */
      else if (report[0] == HID_TYPE_KEEPALIVE) { host_seen = HAL_GetTick(); host_active = 1U; }
      else if (host_active != 0U && report[0] == HID_TYPE_COMMAND && report[2] != 0U && report[2] <= HID_TEXT_MAX)
      {
        host_seen = HAL_GetTick();
        MeasurementControl_Rx(report + 3, report[2]);
      }
    }
  }
  /* 必须再次准备 OUT 接收；漏掉这一句通常表现为“第一条指令能用，第二条没反应”。 */
  USBD_CUSTOM_HID_ReceivePacket(&hUsbDeviceFS);
  return (int8_t)USBD_OK;
}

USBD_CUSTOM_HID_ItfTypeDef USBD_CustomHID_fops_FS = {
  report_descriptor, HID_Init, HID_DeInit, HID_OutEvent
};

uint8_t USB_HID_HostReady(void)
{
  /* 由调用者临界区保护；外部单独查询只是状态快照，入队时还要再检查。
   * 无符号相减能正确跨过 HAL 毫秒计数器从 0xFFFFFFFF 回到 0 的时刻。
   */
  return (uint8_t)(hUsbDeviceFS.dev_state == USBD_STATE_CONFIGURED &&
    hUsbDeviceFS.pClassData != NULL && host_active != 0U &&
    (uint32_t)(HAL_GetTick() - host_seen) < HOST_LEASE_MS);
}

void USB_HID_Poll(void)
{
  uint32_t saved = __get_PRIMASK();
  __disable_irq();
  if (host_active != 0U && USB_HID_HostReady() == 0U) { ResetSession(); }
  if (USB_HID_HostReady() != 0U && count != 0U)
  {
    USBD_CUSTOM_HID_HandleTypeDef *hid = (USBD_CUSTOM_HID_HandleTypeDef *)hUsbDeviceFS.pClassData;
    if (hid->state == CUSTOM_HID_IDLE)
    {
      memcpy(tx_buffer, queue[read_at], HID_PACKET_SIZE);
      if (USBD_CUSTOM_HID_SendReport(&hUsbDeviceFS, tx_buffer, HID_PACKET_SIZE) == USBD_OK)
      { read_at = (uint8_t)((read_at + 1U) % QUEUE_SIZE); count--; }
      /* 忙/错误时不移走队列元素；下次主循环重试。IRQ 完成后类驱动会恢复 IDLE。 */
    }
  }
  __set_PRIMASK(saved);
}

uint8_t USB_HID_Queue(const uint8_t report[HID_PACKET_SIZE])
{
  uint8_t result = USBD_BUSY;
  uint32_t saved = __get_PRIMASK();
  __disable_irq();
  if (report == NULL || USB_HID_HostReady() == 0U) { result = USBD_FAIL; }
  else if (count < QUEUE_SIZE)
  {
    memcpy(queue[write_at], report, HID_PACKET_SIZE);
    HID_WriteU32(queue[write_at] + HID_SESSION_OFFSET, host_token);
    write_at = (uint8_t)((write_at + 1U) % QUEUE_SIZE); count++;
    result = USBD_OK;
  }
  __set_PRIMASK(saved);
  USB_HID_Poll();
  return result;
}

uint8_t USB_HID_SendReply(const uint8_t *text, uint16_t length)
{
  uint8_t report[HID_PACKET_SIZE];
  if (HID_EncodeText(report, HID_TYPE_ACK, text, length) == 0U) { return USBD_FAIL; }
  return USB_HID_Queue(report);
}
