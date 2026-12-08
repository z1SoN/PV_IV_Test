#include "measurement_control.h"
#include "usbd_customhid_if.h"
#include <stdio.h>
#include <string.h>

/* HID Output 报告的信封中装有 CFG/GET 文本。这里继续按换行解释命令，
 * 因而可直接与 references/cdc-before-hid 的原串口版本对照。
 * 中断只把信封内有效文本放进环形缓冲；主循环等到换行才解释 CFG/GET。
 */
#define RX_SIZE 256U
static uint8_t rx[RX_SIZE];
/* static 数组长期存在，不会在 Rx 返回后消失；RX_SIZE=256 是容量，
 * 不表示每次 USB 都送来 256 字节。每次实际长度由 length 参数给出。
 */
/* head 是生产者下一写入处，tail 是消费者下一读取处。
 * 留一格用于区分满/空；共享索引还要配合临界区，不能只靠 volatile。
 */
static volatile uint16_t head, tail;
static volatile uint8_t overflow;
static volatile uint32_t epoch;
/* epoch 表示连接代次，防止断开前的半条命令在重连后继续执行。 */
static uint32_t seen_epoch;
static char line[96];
static uint16_t used;
static uint8_t discard_line;
static char reply[144];
static uint16_t reply_length;
static uint32_t reply_epoch;

void MeasurementControl_ResetRx(void)
{
  /* 从 USB 初始化、断开或 HID START/STOP 处调用；主循环丢弃旧半行。 */
  head = 0U; tail = 0U; overflow = 0U; epoch++;
}

void MeasurementControl_Rx(const uint8_t *data, uint32_t length)
{
  /* 此处是中断路径：不采 ADC、不等待 USB 空闲、不解析配置。 */
  uint32_t i;
  for (i = 0U; i < length; i++)
  {
    uint16_t next = (uint16_t)((head + 1U) % RX_SIZE);
    if (overflow != 0U) { continue; }
    if (next == tail) { overflow = 1U; continue; }
    rx[head] = data[i];
    head = next;
  }
}

static void QueueReply(uint32_t id, const char *status, const Measurement_Config *config)
{
  /* 回复包含命令 id、结果、实际配置和版本；网页可区分“发出”和“设备已接受”。 */
  int length = snprintf(reply, sizeof(reply), "ACK,%lu,%s,%lu,%u,%u,%u,%u\r\n",
    (unsigned long)id, status, (unsigned long)config->revision,
    config->mux[0], config->mux[1], config->mux[2], config->mux[3]);
  reply_length = (length > 0 && length < (int)sizeof(reply)) ? (uint16_t)length : 0U;
  reply_epoch = seen_epoch;
}

static uint8_t ParseNumber(const char **cursor, uint32_t *value)
{
  /* cursor 指向“调用者的字符指针变量”；value 指向“调用者的整数变量”。
   * p=*cursor 先取出当前文本地址，在本函数里逐字符移动 p。
   * 例如文本 "42,"：读'4'得4，再读'2'得42，到逗号停止。
   */
  const char *p = *cursor;
  uint32_t number = 0U;
  if (*p < '0' || *p > '9') { return 0U; }
  while (*p >= '0' && *p <= '9')
  {
    /* *p 是当前字符，'0'也是一个字符常量；字符编码相减得到数字0..9。
     * number*10+digit 把新数字接到十进制末尾；p++ 走向下一个字符。
     */
    uint32_t digit = (uint32_t)(*p - '0');
    /* 下一步要乘 10 加 digit，先反推是否超限，避免溢出后变成另一个合法数。 */
    if (number > (UINT32_MAX - digit) / 10U) { return 0U; }
    number = number * 10U + digit; p++;
  }
  /* 两处 * 都是通过地址写回：既返回解析出的数，也让调用者知道文本读到了哪里。 */
  *cursor = p; *value = number;
  return 1U;
}

static void ApplyLine(Measurement_Config *config, uint32_t input_epoch)
{
  /* 先完整验证，再一次性提交；遇到坏字段不应只修改前几个测量位置。 */
  const char *p;
  uint32_t id = 0U, values[4];
  uint8_t i, enabled = 0U;
  if (strncmp(line, "GET,", 4U) == 0)
  {
    /* GET 只查询设备当前配置；CFG 才携带四个新的 MUX 值。 */
    p = line + 4;
    if (!ParseNumber(&p, &id) || *p != '\0' || id == 0U)
    { QueueReply(id, "ERR_FORMAT", config); return; }
    if (input_epoch == epoch) { QueueReply(id, "OK", config); }
    return;
  }
  if (strncmp(line, "CFG,", 4U) != 0)
  { QueueReply(0U, "ERR_FORMAT", config); return; }
  p = line + 4;
  if (!ParseNumber(&p, &id) || id == 0U)
  { QueueReply(id, "ERR_FORMAT", config); return; }
  for (i = 0U; i < 4U; i++)
  {
    /* *p++ 按 *(p++) 理解：检查当前位置字符，再让指针前进一步。
     * || 有短路规则，分隔符不是逗号时不继续调用 ParseNumber。
     */
    if (*p++ != ',' || !ParseNumber(&p, &values[i]))
    { QueueReply(id, "ERR_FORMAT", config); return; }
    if (values[i] > MEASUREMENT_DISABLED)
    { QueueReply(id, "ERR_RANGE", config); return; }
    if (values[i] != MEASUREMENT_DISABLED) { enabled++; }
  }
  if (*p != '\0') { QueueReply(id, "ERR_FORMAT", config); return; }
  if (enabled == 0U) { QueueReply(id, "ERR_ALL_OFF", config); return; }
  /* 解析时允许 USB 中断，连接可能已经重置；提交前再次核对连接代次。
   * 只在复制四个设置和递增版本的短临界区内关中断，并恢复原来的中断状态。
   */
  {
    uint32_t primask = __get_PRIMASK();
    __disable_irq();
    if (input_epoch != epoch) { __set_PRIMASK(primask); return; }
    for (i = 0U; i < 4U; i++) { config->mux[i] = (uint8_t)values[i]; }
    config->revision++;
    if (config->revision == 0U) { config->revision = 1U; }
    __set_PRIMASK(primask);
  }
  QueueReply(id, "OK", config);
}

void MeasurementControl_Poll(Measurement_Config *config)
{
  /* 每次最多解析一条完整命令；上一条 ACK 未交给 USB 时，暂缓取下一条。
   * 这样一个 reply 缓冲不会被后续命令覆盖，采样主循环也能继续执行。
   */
  for (;;)
  {
    uint8_t byte, available = 0U, lost;
    uint32_t input_epoch, primask = __get_PRIMASK();
    __disable_irq();
    input_epoch = epoch;
    if (seen_epoch != input_epoch)
    {
      seen_epoch = input_epoch; used = 0U; discard_line = 0U; reply_length = 0U;
    }
    lost = overflow;
    if (lost != 0U) { tail = head; overflow = 0U; }
    else if (reply_length == 0U && tail != head)
    { byte = rx[tail]; tail = (uint16_t)((tail + 1U) % RX_SIZE); available = 1U; }
    __set_PRIMASK(primask);
    if (lost != 0U)
    {
      /* 丢失任意字节后已无法信任剩余半行，丢到下个换行再恢复边界。 */
      used = 0U; discard_line = 1U;
      QueueReply(0U, "ERR_OVERFLOW", config); return;
    }
    if (available == 0U) { return; }
    if (byte == '\n')
    {
      /* USB 可一次送半行或几行；只有换行符定义应用层的一条命令。 */
      if (discard_line != 0U) { discard_line = 0U; used = 0U; continue; }
      if (used == 0U) { continue; }
      line[used] = '\0'; used = 0U;
      /* '\0' 是值为0的结束字符，不是数字字符'0'；补上它后 line 才有完整字符串边界。 */
      ApplyLine(config, input_epoch); return;
    }
    if (discard_line != 0U || byte == '\r') { continue; }
    if (byte < 32U || byte > 126U || used >= sizeof(line) - 1U)
    { used = 0U; discard_line = 1U; QueueReply(0U, "ERR_FORMAT", config); return; }
    line[used++] = (char)byte;
  }
}

void MeasurementControl_SendReply(void)
{
  /* USBD_BUSY 时保留 reply，下轮再试；成功表示已复制/提交，不是网页已处理。 */
  uint32_t saved = __get_PRIMASK();
  __disable_irq();
  /* START/STOP 可能刚在 USB 中断里发生。旧连接的 ACK 不应盖上新连接编号。
   * 检查与入队放在同一个短临界区，防止检查完成后连接代次又改变。
   */
  if (reply_epoch != epoch) { reply_length = 0U; }
  if (reply_length != 0U && USB_HID_SendReply((uint8_t *)reply, reply_length) == USBD_OK)
  { reply_length = 0U; }
  __set_PRIMASK(saved);
}
