/* 编译真正的 ST 类驱动、项目 HID 接口、命令解析器和编码器，仅替换 USB 硬件。
 * 这验证软件时序/内存所有权；不能代替 Windows 枚举和真实线缆传输测试。
 */
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "usbd_core.h"
#include "usbd_ctlreq.h"
#include "usbd_customhid_if.h"
#include "usb_telemetry.h"
#include "waveform.h"

USBD_HandleTypeDef hUsbDeviceFS;
static USBD_CUSTOM_HID_HandleTypeDef allocated;
static uint32_t tick, irq_mask, rx_length = 64U;
static uint8_t *tx_pointer, *control_pointer;
static uint8_t tx_snapshot[64], completed[256][64];
static unsigned sent, transfers, receives, stalls;
static USBD_StatusTypeDef next_tx_result = USBD_OK;
static unsigned dac_transfers;
static DAC8560_Status dac_transfer_result;
static uint8_t load_output_enabled;
static void SetLoad(uint8_t enabled) { load_output_enabled = enabled; }
static uint8_t en_level, en_pin, en_fault;
static unsigned en_writes;
static void SetEn(uint8_t level)
{ assert(irq_mask == 0U); en_writes++; en_level = level; if (!en_fault) en_pin = level; }
static uint8_t EnOutput(void) { return en_level; }
static uint8_t EnPin(void) { return en_pin; }
static uint16_t wave_code;
static unsigned wave_transfers, wave_aborts;
static uint8_t wave_result;
static uint8_t WaveWrite(uint16_t code) { wave_code = code; wave_transfers++; return wave_result; }
static void WaveAbort(void) { wave_aborts++; }
static DAC8560_Status DacTransfer(void *context, const uint8_t *data,
                                  uint16_t length, uint32_t timeout)
{
  (void)context;
  assert(irq_mask == 0U); /* Never block on SPI inside a USB/IRQ critical section. */
  assert(data != NULL && (length == 3U || length == 4U) && timeout == 20U);
  dac_transfers++;
  return dac_transfer_result;
}

uint32_t __get_PRIMASK(void) { return irq_mask; }
void __disable_irq(void) { irq_mask = 1U; }
void __set_PRIMASK(uint32_t value) { irq_mask = value; }
uint32_t HAL_GetTick(void) { return tick; }
void *TestUsbAllocate(uint32_t size) { assert(size == sizeof(allocated)); return &allocated; }
void TestUsbFree(void *p) { assert(p == &allocated); }

USBD_StatusTypeDef USBD_LL_OpenEP(USBD_HandleTypeDef *p, uint8_t ep, uint8_t type, uint16_t size)
{ (void)p; assert(ep == 0x81 || ep == 1); assert(type == USBD_EP_TYPE_INTR && size == 64); return USBD_OK; }
USBD_StatusTypeDef USBD_LL_CloseEP(USBD_HandleTypeDef *p, uint8_t ep)
{ (void)p; (void)ep; return USBD_OK; }
USBD_StatusTypeDef USBD_LL_PrepareReceive(USBD_HandleTypeDef *p, uint8_t ep, uint8_t *buffer, uint32_t size)
{ (void)p; assert(ep == 1 && buffer == allocated.Report_buf && size == 64); receives++; return USBD_OK; }
uint32_t USBD_LL_GetRxDataSize(USBD_HandleTypeDef *p, uint8_t ep)
{ (void)p; (void)ep; return rx_length; }
USBD_StatusTypeDef USBD_LL_Transmit(USBD_HandleTypeDef *p, uint8_t ep, uint8_t *data, uint32_t size)
{
  USBD_StatusTypeDef result = next_tx_result; next_tx_result = USBD_OK;
  (void)p; assert(ep == 0x81 && size == 64);
  if (result != USBD_OK) return result;
  assert(tx_pointer == NULL);
  tx_pointer = data; memcpy(tx_snapshot, data, 64); transfers++;
  return USBD_OK;
}
USBD_StatusTypeDef USBD_CtlSendData(USBD_HandleTypeDef *p, uint8_t *data, uint32_t size)
{ (void)p; (void)data; (void)size; return USBD_OK; }
USBD_StatusTypeDef USBD_CtlPrepareRx(USBD_HandleTypeDef *p, uint8_t *buffer, uint32_t size)
{ (void)p; assert(size == 64); control_pointer = buffer; return USBD_OK; }
void USBD_CtlError(USBD_HandleTypeDef *p, USBD_SetupReqTypedef *request)
{ (void)p; (void)request; stalls++; }
void *USBD_GetEpDesc(uint8_t *descriptor, uint8_t address)
{
  unsigned i;
  for (i = 0; i < 41; i += descriptor[i])
  { if (descriptor[i + 1] == USB_DESC_TYPE_ENDPOINT && descriptor[i + 2] == address) return (USBD_EpDescTypeDef *)(void *)(descriptor + i); }
  return NULL;
}

static void CompleteOne(void)
{
  assert(tx_pointer && sent < 256);
  /* 调用者的局部数组早已重写，硬件稍后读取时仍必须是提交那一刻的内容。 */
  assert(memcmp(tx_pointer, tx_snapshot, 64) == 0);
  memcpy(completed[sent++], tx_pointer, 64); tx_pointer = NULL;
  assert(USBD_CUSTOM_HID.DataIn(&hUsbDeviceFS, 1) == USBD_OK);
  USB_HID_Poll(); /* 与 usbd_conf.c 的 IN 完成回调接法相同。 */
}
static void Drain(void) { while (tx_pointer) CompleteOne(); }
static void Out(uint8_t type, uint32_t token, const char *text, unsigned length)
{
  uint8_t packet[64] = {0};
  packet[0] = type; packet[1] = HID_WIRE_VERSION;
  HID_WriteU32(packet + 60, token);
  if (text) { packet[2] = (uint8_t)strlen(text); assert(packet[2] <= 57); memcpy(packet + 3, text, packet[2]); }
  memcpy(allocated.Report_buf, packet, 64); rx_length = length;
  USBD_CUSTOM_HID.DataOut(&hUsbDeviceFS, 1);
}
static void Command(const Measurement_Config *config, uint32_t token, const char *text, const char *expected)
{
  unsigned start = sent;
  Out(HID_TYPE_COMMAND, token, text, 64);
  MeasurementControl_Poll(config); MeasurementControl_SendReply(); Drain();
  assert(sent == start + 1);
  assert(completed[start][0] == HID_TYPE_ACK);
  assert(completed[start][2] == strlen(expected));
  assert(memcmp(completed[start] + 3, expected, strlen(expected)) == 0);
  assert(HID_ReadU32(completed[start] + 60) == token);
}

int main(int argc, char **argv)
{
  uint8_t report[64], golden[64];
  uint16_t descriptor_length;
  uint32_t token = 0x12345678U;
  static const Measurement_Config config = MEASUREMENT_FIXED_CONFIG;
  Measurement_Config codec_config = {{0,8,3,7},0x1234U};
  volatile int16_t raw[4] = {-32768,-1,8192,32767};
  unsigned i, before;
  assert(argc == 2);
  hUsbDeviceFS.dev_state = USBD_STATE_CONFIGURED;
  assert(USBD_CUSTOM_HID_RegisterInterface(&hUsbDeviceFS, &USBD_CustomHID_fops_FS) == USBD_OK);
  memset(&allocated, 0xA5, sizeof(allocated));
  assert(USBD_CUSTOM_HID.Init(&hUsbDeviceFS, 0) == USBD_OK);
  assert(allocated.IsReportAvailable == 0 && allocated.state == CUSTOM_HID_IDLE);
  assert(USB_HID_HostReady() == 0);
  assert(USB_HID_Queue(report) == USBD_FAIL);
  {
    uint8_t *desc = USBD_CUSTOM_HID.GetFSConfigDescriptor(&descriptor_length);
    USBD_EpDescTypeDef *in = USBD_GetEpDesc(desc, 0x81), *out = USBD_GetEpDesc(desc, 1);
    assert(descriptor_length == 41 && desc[14] == 3);
    assert(in && out && in->wMaxPacketSize == 64 && out->wMaxPacketSize == 64 && in->bInterval == 1 && out->bInterval == 1);
  }
  Out(HID_TYPE_START, token, NULL, 63); assert(!USB_HID_HostReady());
  Out(HID_TYPE_START, token, NULL, 64); assert(USB_HID_HostReady());
  HID_EncodeSample(golden,0x89ABCDEFU,2500,7,ADS1115_TIMEOUT,13,raw,ADS1115_GAIN_4V096,&codec_config);
  assert(golden[24] == 0 && golden[25] == 0x80 && golden[26] == 0xFF && golden[27] == 0xFF);
  assert((int32_t)HID_ReadU32(golden+32) == -4096000);
  assert((int32_t)HID_ReadU32(golden+36) == -125);
  assert(HID_ReadU32(golden+40) == 1024000 && HID_ReadU32(golden+44) == 4095875);
  HID_WriteU32(golden+60,token);
  { FILE *file = fopen(argv[1], "wb"); assert(file); assert(fwrite(golden,1,64,file)==64); fclose(file); }
  memcpy(report,golden,64);
  assert(USB_HID_Queue(report) == USBD_OK);
  memset(report,0xCC,64); /* 模拟调用者马上复用局部数组。 */
  for (i=0;i<16;i++) { memcpy(report,golden,64); HID_WriteU32(report+4,i); assert(USB_HID_Queue(report)==USBD_OK); }
  assert(USB_HID_Queue(report)==USBD_BUSY);
  before=usb_upload_skipped;
  USB_Telemetry_Send(100,ADS1115_OK,13,raw,ADS1115_GAIN_4V096,&config);
  assert(usb_upload_skipped==before+1);
  Drain(); assert(sent==17);
  assert(memcmp(completed[0],golden,64)==0);
  for(i=0;i<16;i++) assert(HID_ReadU32(completed[i+1]+4)==i);
  next_tx_result=USBD_FAIL; before=transfers;
  assert(USB_HID_Queue(golden)==USBD_OK); assert(allocated.state==CUSTOM_HID_IDLE && transfers==before);
  USB_HID_Poll(); Drain(); assert(transfers==before+1);
  /* 重连清掉待发队列，但不能提前改写上一连接仍在发送的缓冲。 */
  before=usb_upload_skipped;
  assert(USB_HID_Queue(golden)==USBD_OK);
  assert(USB_HID_Queue(golden)==USBD_OK);
  assert(USB_HID_Queue(golden)==USBD_OK);
  Out(HID_TYPE_START,token+1,NULL,64);
  assert(usb_upload_skipped==before+2);
  assert(USB_HID_Queue(golden)==USBD_OK);
  Drain();
  assert(HID_ReadU32(completed[sent-2]+60)==token);
  assert(HID_ReadU32(completed[sent-1]+60)==token+1);
  token++;
  Command(&config,token,"CFG,1,8,8,8,3\n","ACK,1,ERR_FIXED,0,0,6,7,8\r\n");
  Command(&config,token,"CFG,2,8,8,8,8\n","ACK,2,ERR_FIXED,0,0,6,7,8\r\n");
  Command(&config,token,"CFG,3,9,8,8,8\n","ACK,3,ERR_RANGE,0,0,6,7,8\r\n");
  Command(&config,token,"CFG,4,0,1\n","ACK,4,ERR_FORMAT,0,0,6,7,8\r\n");
  Out(HID_TYPE_COMMAND,token,"CFG,5,4,",64); MeasurementControl_Poll(&config);
  assert(config.revision==0);
  Command(&config,token,"8,8,8\n","ACK,5,ERR_FIXED,0,0,6,7,8\r\n");
  Command(&config,token,"CFG,12,0,6,7,8\n","ACK,12,ERR_FIXED,0,0,6,7,8\r\n");
  assert(config.mux[0]==0 && config.mux[1]==6 && config.mux[2]==7 && config.mux[3]==8);
  Out(HID_TYPE_COMMAND,token,"GET,6\nGET,7\n",64);
  for(i=0;i<2;i++) { MeasurementControl_Poll(&config); MeasurementControl_SendReply(); Drain(); }
  assert(memcmp(completed[sent-2]+3,"ACK,6,OK,",9)==0 && memcmp(completed[sent-1]+3,"ACK,7,OK,",9)==0);
  Out(HID_TYPE_COMMAND,token,"GET,8\n",64); MeasurementControl_Poll(&config);
  Out(HID_TYPE_START,token+1,NULL,64); before=sent;
  MeasurementControl_SendReply(); Drain(); assert(sent==before); /* 旧 ACK 不能跨连接。 */
  token++;
  Out(HID_TYPE_COMMAND,token-1,"CFG,9,0,8,8,8\n",64);
  MeasurementControl_Poll(&config); assert(config.mux[0]==0);
  Command(&config,token,"GET,10\n","ACK,10,OK,0,0,6,7,8\r\n");
  {
    Measurement_Config max_config = MEASUREMENT_FIXED_CONFIG;
    max_config.revision=UINT32_MAX;
    Command(&max_config,token,"GET,4294967295\n","ACK,4294967295,OK,4294967295,0,6,7,8\r\n");
  }
  {
    USBD_SetupReqTypedef request = { .bmRequest=USB_REQ_TYPE_CLASS, .bRequest=CUSTOM_HID_REQ_SET_REPORT, .wValue=0x0200, .wLength=63 };
    before=stalls; assert(USBD_CUSTOM_HID.Setup(&hUsbDeviceFS,&request)==USBD_FAIL && stalls==before+1);
    request.wLength=64; request.wValue=0x0300;
    assert(USBD_CUSTOM_HID.Setup(&hUsbDeviceFS,&request)==USBD_FAIL);
    request.wValue=0x0200;
    assert(USBD_CUSTOM_HID.Setup(&hUsbDeviceFS,&request)==USBD_OK && control_pointer==allocated.Report_buf);
    rx_length=63;
    assert(USBD_CUSTOM_HID.EP0_RxReady(&hUsbDeviceFS)==USBD_FAIL && allocated.IsReportAvailable==0);
    assert(USBD_CUSTOM_HID.Setup(&hUsbDeviceFS,&request)==USBD_OK);
    HID_EncodeText(control_pointer,HID_TYPE_COMMAND,(const uint8_t *)"GET,11\n",7);
    HID_WriteU32(control_pointer+60,token); rx_length=64;
    assert(USBD_CUSTOM_HID.EP0_RxReady(&hUsbDeviceFS)==USBD_OK);
    MeasurementControl_Poll(&config); MeasurementControl_SendReply(); Drain();
    assert(memcmp(completed[sent-1]+3,"ACK,11,OK,",10)==0);
  }
  tick=0xFFFFFFF0U; Out(HID_TYPE_START,token,NULL,64);
  {
    DAC8560_HandleTypeDef dac = {0};
    DAC8560_Port port = {NULL, DacTransfer};
    Command(&config,token,"DACGET,20\n","DAC,20,ERR_NOT_READY,0,2500000,0\r\n");
    MeasurementControl_BindDac(&dac);
    Command(&config,token,"DACSET,21,1\n","DAC,21,ERR_NOT_READY,0,2500000,0\r\n");
    assert(DAC8560_Init(&dac, &port) == DAC8560_OK && dac_transfers == 3U);
    Command(&config,token,"DACGET,22\n","DAC,22,OK,0,2500000,1\r\n");
    assert(dac_transfers == 3U); /* A query must not reapply a retained setting. */
    Command(&config,token,"DACSET,23,32768\n","DAC,23,OK,32768,2500000,1\r\n");
    assert(dac.last_code == 32768U && dac_transfers == 4U);
    Command(&config,token,"DACSET,24,65535\n","DAC,24,OK,65535,2500000,1\r\n");
    before = dac_transfers;
    Command(&config,token,"DACSET,25,65536\n","DAC,25,ERR_RANGE,65535,2500000,1\r\n");
    Command(&config,token,"DACSET,26,-1\n","DAC,26,ERR_FORMAT,65535,2500000,1\r\n");
    Command(&config,token,"DACSET,27,1junk\n","DAC,27,ERR_FORMAT,65535,2500000,1\r\n");
    Command(&config,token,"DACGET,28,1\n","DAC,28,ERR_FORMAT,65535,2500000,1\r\n");
    Command(&config,token,"DACSET,29,4294967296\n","DAC,29,ERR_FORMAT,65535,2500000,1\r\n");
    assert(dac_transfers == before && dac.last_code == 65535U);
    dac_transfer_result = DAC8560_TIMEOUT;
    Command(&config,token,"DACSET,30,0\n","DAC,30,ERR_TIMEOUT,65535,2500000,0\r\n");
    Command(&config,token,"DACGET,31\n","DAC,31,OK,65535,2500000,0\r\n");
    dac_transfer_result = DAC8560_OK;
    before = dac_transfers;
    Command(&config,token,"DACSET,4294967295,0\n","DAC,4294967295,OK,0,2500000,1\r\n");
    assert(dac_transfers == before + 4U); /* Reinitialize uncertain reference, then write. */
    before = dac_transfers;
    Out(HID_TYPE_COMMAND,token-1,"DACSET,32,123\n",64);
    MeasurementControl_Poll(&config);
    assert(dac_transfers == before);
    Out(HID_TYPE_COMMAND,token,"DACSET,33,",64); MeasurementControl_Poll(&config);
    Out(HID_TYPE_START,token+1,NULL,64); token++;
    Out(HID_TYPE_COMMAND,token,"123\n",64); MeasurementControl_Poll(&config);
    MeasurementControl_SendReply(); Drain();
    assert(dac_transfers == before && dac.last_code == 0U);
    tick = 100U;
    Command(&config,token,"ENGET,100\n","EN,100,ERR_NOT_READY,0,0,0\r\n");
    MeasurementControl_BindEn(SetEn, EnOutput, EnPin);
    assert(en_writes == 0U && en_level == 0U); /* Binding does not change boot default. */
    Command(&config,token,"ENGET,101\n","EN,101,OK,0,0,1\r\n");
    assert(en_writes == 0U);
    Command(&config,token,"ENSET,102,1\n","EN,102,OK,1,1,1\r\n");
    Command(&config,token,"ENSET,103,2\n","EN,103,ERR_RANGE,1,1,1\r\n");
    Command(&config,token,"ENSET,104,-1\n","EN,104,ERR_FORMAT,1,1,1\r\n");
    Command(&config,token,"ENGET,105,0\n","EN,105,ERR_FORMAT,1,1,1\r\n");
    assert(en_writes == 1U);
    Out(HID_TYPE_COMMAND,token-1,"ENSET,106,0\n",64);
    MeasurementControl_Poll(&config); assert(en_writes == 1U);
    en_fault = 1U;
    Command(&config,token,"ENSET,107,0\n","EN,107,ERR_GPIO,0,1,1\r\n");
    en_fault = 0U;
    Command(&config,token,"ENSET,108,0\n","EN,108,OK,0,0,1\r\n");
    Out(HID_TYPE_START,token+1,NULL,64); token++;
    assert(en_level == 0U); /* Opening a new HID session never changes EN. */
    MeasurementControl_BindLoad(SetLoad);
    Command(&config,token,"LOADARM,40\n","LOAD,40,ERR_ADC,0,0,100,1,0\r\n");
    assert(!load_output_enabled);
    MeasurementControl_UpdateAdcReady(1U);
    Command(&config,token,"LOADARM,41\n","LOAD,41,OK,1,0,100,1,0\r\n");
    assert(load_output_enabled && MeasurementControl_LoadEnabled());
    Command(&config,token,"ENSET,109,0\n","EN,109,ERR_BUSY,0,0,1\r\n");
    Command(&config,token,"ENSET,110,1\n","EN,110,OK,1,1,1\r\n");
    assert(!MeasurementControl_LoadEnabled() && !load_output_enabled && dac.last_code == 0U);
    Command(&config,token,"ENSET,111,0\n","EN,111,OK,0,0,1\r\n");
    Command(&config,token,"LOADARM,112\n","LOAD,112,OK,1,0,100,1,0\r\n");
    Command(&config,token,"DACSET,42,1\n","DAC,42,ERR_LOAD_BUSY,0,2500000,1\r\n");
    Command(&config,token,"LOADSET,43,32768\n","LOAD,43,OK,1,32768,100,1,0\r\n");
    before = dac_transfers;
    Command(&config,token,"LOADSET,44,65536\n","LOAD,44,ERR_RANGE,1,32768,100,1,0\r\n");
    Command(&config,token,"LOADSET,76,39323\n","LOAD,76,ERR_RANGE,1,32768,100,1,0\r\n");
    Command(&config,token,"LOADSET,45,-1\n","LOAD,45,ERR_FORMAT,1,32768,100,1,0\r\n");
    assert(dac_transfers == before && load_output_enabled);
    tick = 500U;
    Command(&config,token,"LOADPING,46\n","LOAD,46,OK,1,32768,500,1,0\r\n");
    tick = 2499U; MeasurementControl_LoadSafetyPoll(); assert(load_output_enabled);
    tick = 2500U; MeasurementControl_LoadSafetyPoll();
    assert(!load_output_enabled && dac.last_code == 0U);
    Command(&config,token,"LOADGET,47\n","LOAD,47,OK,0,0,2500,1,1\r\n");
    Command(&config,token,"LOADSET,48,1\n","LOAD,48,ERR_NOT_ARMED,0,0,2500,1,1\r\n");
    Command(&config,token,"LOADARM,49\n","LOAD,49,OK,1,0,2500,1,0\r\n");
    before = dac_transfers;
    MeasurementControl_UpdateAdcReady(0U);
    assert(!load_output_enabled && dac_transfers == before);
    MeasurementControl_LoadSafetyPoll(); assert(dac.last_code == 0U);
    Command(&config,token,"LOADGET,50\n","LOAD,50,OK,0,0,2500,1,3\r\n");
    MeasurementControl_UpdateAdcReady(1U);
    Command(&config,token,"LOADARM,51\n","LOAD,51,OK,1,0,2500,1,0\r\n");
    dac_transfer_result = DAC8560_TIMEOUT;
    Command(&config,token,"LOADSET,52,100\n","LOAD,52,ERR_SPI,0,0,2500,0,4\r\n");
    assert(!load_output_enabled);
    dac_transfer_result = DAC8560_OK;
    Command(&config,token,"LOADARM,53\n","LOAD,53,OK,1,0,2500,1,0\r\n");
    Command(&config,token,"LOADSET,54,100\n","LOAD,54,OK,1,100,2500,1,0\r\n");
    before = dac_transfers;
    irq_mask = 1U; Out(HID_TYPE_STOP,token,NULL,64); irq_mask = 0U;
    assert(!load_output_enabled && dac_transfers == before); /* IRQ only switches GPIO. */
    MeasurementControl_LoadSafetyPoll(); assert(dac.last_code == 0U);
    Out(HID_TYPE_START,token,NULL,64);
    Command(&config,token,"LOADGET,55\n","LOAD,55,OK,0,0,2500,1,2\r\n");
    tick=0xFFFFFF00U;
    Command(&config,token,"LOADARM,56\n","LOAD,56,OK,1,0,4294967040,1,0\r\n");
    tick=1743U;MeasurementControl_LoadSafetyPoll();assert(load_output_enabled);
    tick=1744U;MeasurementControl_LoadSafetyPoll();assert(!load_output_enabled);
    Command(&config,token,"LOADSTOP,57\n","LOAD,57,OK,0,0,1744,1,5\r\n");
    Command(&config,token,"LIMITGET,58\n","LIMIT,58,OK,120,250,2500\r\n");
    Command(&config,token,"LIMITSET,59,0,250,2500\n","LIMIT,59,ERR_RANGE,120,250,2500\r\n");
    Command(&config,token,"LIMITSET,60,120,250\n","LIMIT,60,ERR_FORMAT,120,250,2500\r\n");
    Command(&config,token,"LIMITSET,61,120,250,2500\n","LIMIT,61,OK,120,250,2500\r\n");
    Command(&config,token,"LOADARM,62\n","LOAD,62,OK,1,0,1744,1,0\r\n");
    Command(&config,token,"LIMITSET,63,200,500,3000\n","LIMIT,63,ERR_BUSY,120,250,2500\r\n");
    MeasurementControl_UpdateLoadSample(12000,500000); /* 120mA, 2V, 240mW: valid boundary. */
    assert(load_output_enabled);
    before = dac_transfers;
    MeasurementControl_UpdateLoadSample(12001,500000);
    assert(!load_output_enabled && dac_transfers == before);
    MeasurementControl_LoadSafetyPoll();
    Command(&config,token,"LOADGET,64\n","LOAD,64,OK,0,0,1744,1,6\r\n");
    Command(&config,token,"LOADSET,65,1\n","LOAD,65,ERR_PROTECT,0,0,1744,1,6\r\n");
    Command(&config,token,"LOADARM,66\n","LOAD,66,OK,1,0,1744,1,0\r\n");
    MeasurementControl_UpdateLoadSample(11000,600000); /* 110mA * 2.4V = 264mW. */
    assert(!load_output_enabled);MeasurementControl_LoadSafetyPoll();
    Command(&config,token,"LOADGET,67\n","LOAD,67,OK,0,0,1744,1,7\r\n");
    Command(&config,token,"LOADARM,68\n","LOAD,68,OK,1,0,1744,1,0\r\n");
    MeasurementControl_UpdateLoadSample(1000,650000); /* 10mA, 2.6V: overvoltage only. */
    assert(!load_output_enabled);MeasurementControl_LoadSafetyPoll();
    Command(&config,token,"LOADGET,69\n","LOAD,69,OK,0,0,1744,1,8\r\n");
    Command(&config,token,"LOADARM,70\n","LOAD,70,OK,1,0,1744,1,0\r\n");
    MeasurementControl_UpdateLoadSample(-13000,500000); /* Signed polarity must not bypass OCP. */
    assert(!load_output_enabled);MeasurementControl_LoadSafetyPoll();
    Command(&config,token,"LOADSTOP,71\n","LOAD,71,OK,0,0,1744,1,5\r\n");
    Command(&config,token,"LIMITSET,72,150,300,2800\n","LIMIT,72,OK,150,300,2800\r\n");
    Command(&config,token,"LOADARM,73\n","LOAD,73,OK,1,0,1744,1,0\r\n");
    MeasurementControl_UpdateLoadSample(13000,500000); /* New limits permit 130mA/260mW. */
    assert(load_output_enabled);
    Command(&config,token,"LOADSTOP,74\n","LOAD,74,OK,0,0,1744,1,5\r\n");
    Command(&config,token,"LIMITSET,75,120,250,2500\n","LIMIT,75,OK,120,250,2500\r\n");
    MeasurementControl_BindLoad(NULL);
    /* Actual board: DAC-only scan session, no EN callback. Protocol enabled
     * tracks the session; GPIO remains unchanged through all exit paths. */
    before = dac_transfers;
    MeasurementControl_UpdateAdcReady(1U);
    Command(&config,token,"LOADARM,77\n","LOAD,77,OK,1,0,1744,1,0\r\n");
    Command(&config,token,"LOADSET,78,1311\n","LOAD,78,OK,1,1311,1744,1,0\r\n");
    assert(!load_output_enabled && MeasurementControl_LoadEnabled());
    assert(dac_transfers == before + 2U);
    tick=3744U;MeasurementControl_LoadSafetyPoll();
    assert(!load_output_enabled && !MeasurementControl_LoadEnabled());
    assert(dac.last_code == 0U);
    Command(&config,token,"LOADARM,79\n","LOAD,79,OK,1,0,3744,1,0\r\n");
    Command(&config,token,"LOADSET,80,1311\n","LOAD,80,OK,1,1311,3744,1,0\r\n");
    MeasurementControl_UpdateLoadSample(13000,500000);
    MeasurementControl_LoadSafetyPoll();
    assert(!load_output_enabled && !MeasurementControl_LoadEnabled() && dac.last_code == 0U);
    Command(&config,token,"LOADARM,81\n","LOAD,81,OK,1,0,3744,1,0\r\n");
    irq_mask=1U;Out(HID_TYPE_STOP,token,NULL,64);irq_mask=0U;
    MeasurementControl_LoadSafetyPoll();
    assert(!load_output_enabled && !MeasurementControl_LoadEnabled() && dac.last_code == 0U);
    Out(HID_TYPE_START,token,NULL,64);
    Command(&config,token,"DACSET,82,0\n","DAC,82,OK,0,2500000,1\r\n");
    {
      Waveform_Config c = {0U,0U,1000U,100U,50U,0U,10U};
      for (uint32_t shape = 0U; shape <= 6U; shape++) {
        c.shape = shape; c.cycles = shape == 1U ? 1U : 0U;
        assert(Waveform_Validate(&c));
        for (uint32_t time = 0U; time < 300U; time++) { assert(Waveform_CodeAt(&c,time) <= 1000U); }
      }
      c.shape = 0U; assert(Waveform_CodeAt(&c,49U) == 0U && Waveform_CodeAt(&c,50U) == 1000U);
      c.shape = 2U; assert(Waveform_CodeAt(&c,0U) == 0U && Waveform_CodeAt(&c,50U) == 1000U && Waveform_CodeAt(&c,75U) == 500U);
      c.shape = 5U; assert(Waveform_CodeAt(&c,25U) == 500U && Waveform_CodeAt(&c,50U) == 1000U && Waveform_CodeAt(&c,75U) == 500U);
      c.shape = 6U; assert(Waveform_CodeAt(&c,55U) == 500U && Waveform_CodeAt(&c,70U) == 1000U && Waveform_CodeAt(&c,95U) == 500U);
      c.high = 39323U; assert(!Waveform_Validate(&c)); c.high = 1000U;
      c.edge = 26U; assert(!Waveform_Validate(&c));
      c.shape = 1U; c.period = 137U; c.edge = 37U; c.duty = 0U; c.cycles = 1U;
      assert(Waveform_Validate(&c));
      assert(Waveform_CodeAt(&c,99U) == 0U && Waveform_CodeAt(&c,100U) == 1000U && Waveform_CodeAt(&c,136U) == 1000U);
      c.edge = 136U; assert(!Waveform_Validate(&c));
      c.shape = 5U; c.edge = UINT32_MAX; c.duty = UINT32_MAX;
      assert(Waveform_Validate(&c) && Waveform_CodeAt(&c,0U) == 0U);
    }
    tick = 10000U;
    Command(&config,token,"WAVEGET,200\n","WAVE,200,ERR_NOT_READY,0,0,1,0,0,3\r\n");
    MeasurementControl_BindWave(WaveWrite, WaveAbort);
    MeasurementControl_UpdateAdcReady(1U);
    Command(&config,token,"WAVESTART,201,0,0,1000,100,50,0,0\n","WAVE,201,OK,1,0,1,0,0,3\r\n");
    Command(&config,token,"LOADSET,202,1\n","LOAD,202,ERR_BUSY,1,0,10000,1,0\r\n");
    Command(&config,token,"DACSET,203,1\n","DAC,203,ERR_LOAD_BUSY,0,2500000,1\r\n");
    tick = 10049U; MeasurementControl_WaveTick(); assert(wave_transfers == 0U);
    tick = 10050U; MeasurementControl_WaveTick(); assert(wave_transfers == 1U && wave_code == 1000U && dac.last_code == 0U);
    MeasurementControl_WaveComplete(1U); assert(dac.last_code == 1000U);
    tick = 10100U; MeasurementControl_WaveTick(); assert(wave_code == 0U);
    tick = 10103U; MeasurementControl_WaveTick(); MeasurementControl_LoadSafetyPoll();
    assert(!MeasurementControl_LoadEnabled() && dac.last_code == 0U && wave_aborts > 0U);
    Command(&config,token,"WAVEGET,204\n","WAVE,204,OK,0,0,1,9,1,3\r\n");
    tick = 11000U;
    Command(&config,token,"WAVESTART,205,1,0,1000,100,50,1,0\n","WAVE,205,OK,1,0,1,0,0,3\r\n");
    tick = 11050U; MeasurementControl_WaveTick(); MeasurementControl_WaveComplete(1U);
    tick = 11100U; MeasurementControl_WaveTick(); MeasurementControl_WaveComplete(1U); MeasurementControl_LoadSafetyPoll();
    Command(&config,token,"WAVEGET,206\n","WAVE,206,OK,0,0,1,10,1,3\r\n");
    Command(&config,token,"WAVESTART,207,5,0,1000,99,50,0,0\n","WAVE,207,ERR_RANGE,0,0,1,10,1,3\r\n");
    Command(&config,token,"ENSET,208,1\n","EN,208,OK,1,1,1\r\n");
    Command(&config,token,"WAVESTART,209,0,0,1000,100,50,0,0\n","WAVE,209,ERR_EN,0,0,1,10,1,3\r\n");
    Command(&config,token,"ENSET,210,0\n","EN,210,OK,0,0,1\r\n");
    Command(&config,token,"WAVESTART,211,0,0,1000,100,50,0,0\n","WAVE,211,OK,1,0,1,0,0,3\r\n");
    MeasurementControl_UpdateLoadSample(12500,500000); /* above scan current limit */
    MeasurementControl_UpdateLoadSample(0,3000000); /* above scan voltage limit */
    MeasurementControl_UpdateLoadSample(11000,600000); /* above scan power limit */
    MeasurementControl_LoadSafetyPoll();
    assert(MeasurementControl_LoadEnabled());
    Command(&config,token,"WAVEPING,212\n","WAVE,212,OK,1,0,1,0,0,3\r\n");
    Command(&config,token,"WAVESTOP,217\n","WAVE,217,OK,0,0,1,5,0,3\r\n");
    Command(&config,token,"WAVESTART,213,0,0,1000,100,50,0,0\n","WAVE,213,OK,1,0,1,0,0,3\r\n");
    tick = 13100U; MeasurementControl_WaveTick(); MeasurementControl_WaveComplete(1U); MeasurementControl_LoadSafetyPoll();
    Command(&config,token,"WAVEGET,214\n","WAVE,214,OK,0,0,1,1,0,3\r\n");
    Command(&config,token,"WAVESTART,215,0,0,1000,100,50,0,0\n","WAVE,215,OK,1,0,1,0,0,3\r\n");
    Command(&config,token,"WAVESTOP,216\n","WAVE,216,OK,0,0,1,5,0,3\r\n");
    assert(dac.last_code == 0U && !MeasurementControl_LoadEnabled());
    Command(&config,token,"LOADARM,218\n","LOAD,218,OK,1,0,13100,1,0\r\n");
    MeasurementControl_UpdateLoadSample(12500,500000);
    MeasurementControl_LoadSafetyPoll();
    Command(&config,token,"LOADGET,219\n","LOAD,219,OK,0,0,13100,1,6\r\n");
    MeasurementControl_BindDac(NULL);
  }
  tick=0xFFFFFFF0U;
  Out(HID_TYPE_START,token,NULL,64);
  tick=500; assert(USB_HID_HostReady());
  tick=16000; USB_HID_Poll(); assert(!USB_HID_HostReady());
  Out(HID_TYPE_KEEPALIVE,token,NULL,64); assert(USB_HID_HostReady());
  Out(HID_TYPE_STOP,token,NULL,64); assert(!USB_HID_HostReady());
  assert(irq_mask==0 && receives>10);
  assert(USBD_CUSTOM_HID.DeInit(&hUsbDeviceFS,0)==USBD_OK && hUsbDeviceFS.pClassData==NULL);
  printf("PASS: actual ST HID class + codec + queue + immutable differential/single-ended map + CFG rejection/GET/ACK + reconnect/token/lease + EP0/OUT validation.\n");
  return 0;
}
