#include "measurement_control.h"
#include "usbd_customhid_if.h"
#include "stm32f4xx_hal.h"
#include "waveform.h"
#include <stdio.h>
#include <string.h>

/* HID Output 信封包含接法查询、DAC 和 LOAD 控制文本，按换行解释命令。
 * 因而可直接与 references/cdc-before-hid 的原串口版本对照。
 * 中断只复制有效文本；主循环等到换行才执行可能等待 SPI 的操作。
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
static DAC8560_HandleTypeDef *dac;
static void (*en_write)(uint8_t);
static uint8_t (*en_output)(void), (*en_pin)(void);
void MeasurementControl_BindEn(void (*write_level)(uint8_t),
  uint8_t (*read_output)(void), uint8_t (*read_pin)(void))
{
  en_write = write_level; en_output = read_output; en_pin = read_pin;
}
/* 当前 DAC 扫描会话需持续发送 LOADSET/LOADPING；2 s 无通信时结束会话并清零。
 * 扫描 EN 回调为 NULL；PA9 由独立 ENGET/ENSET 手动控制。enabled 表示会话活动状态。
 * 超时检查在主循环，ADC 失败后的 1 s 重试等待可能另增加约 1 s 延迟。
 */
#define LOAD_LEASE_MS 2000U
/* 3.3 V 模拟供电的保守扫描上限约 1.5 V；OPA2334 输入共模上限为
 * V+ - 1.5 V，此处留余量。独立 DAC 测试在负载禁能时仍可用全量程。
 */
#define LOAD_MAX_DAC_CODE 39322U
static void (*load_set_enabled)(uint8_t enabled);
static volatile uint8_t load_enabled, load_cleanup;
static uint8_t adc_ready;
static volatile uint8_t load_reason;
static volatile uint32_t load_last_seen, load_epoch;
/* 当前低功率调试的起始值；LIMITSET 在禁能时由网页显式设置。
 * 以输入总功率作为保守判据，不把 MOS 的开关额定值当作线性负载额定值。
 */
static uint32_t load_current_limit_ma = 120U;
static uint32_t load_power_limit_mw = 250U;
static uint32_t load_voltage_limit_mv = 2500U;
static Waveform_Config wave_config;
static uint8_t (*wave_write)(uint16_t);
static void (*wave_abort)(void);
static volatile uint8_t wave_active, wave_owned, wave_busy, wave_zero_pending, wave_reason;
static volatile uint16_t wave_pending_code;
static volatile uint32_t wave_start, wave_sent_at;
static volatile uint32_t wave_completed;

void MeasurementControl_BindWave(uint8_t (*write_async)(uint16_t), void (*abort)(void))
{ wave_write = write_async; wave_abort = abort; }

static void LoadDisable(uint8_t reason)
{
  if (wave_owned) {
    if (wave_active) { wave_zero_pending = 1U; }
    wave_active = 0U; wave_reason = reason;
  }
  if (load_set_enabled != NULL) { load_set_enabled(0U); }
  load_enabled = 0U; load_cleanup = 1U; load_reason = reason;
}
void MeasurementControl_BindLoad(void (*set_enabled)(uint8_t enabled))
{
  load_set_enabled = set_enabled;
  wave_active = 0U; wave_owned = 0U; wave_busy = 0U; wave_zero_pending = 0U;
  load_enabled = 0U; load_cleanup = 0U; adc_ready = 0U; load_reason = 0U;
  if (load_set_enabled != NULL) { load_set_enabled(0U); }
}
uint8_t MeasurementControl_LoadEnabled(void) { return load_enabled; }
static DAC8560_Status LoadZero(void)
{
  DAC8560_Status status = DAC8560_ERROR;
  /* Tick must stop starting transfers before the synchronous zero command. */
  wave_active = 0U; wave_zero_pending = 0U;
  if (wave_abort != NULL) { wave_abort(); }
  wave_busy = 0U;
  /* 结束会话后写零；扫描不改写手动 EN，零码不代表 MOS 已物理关断。 */
  load_cleanup = 0U;
  if (dac != NULL && dac->initialized != 0U) { status = DAC8560_WriteCode(dac, 0U); }
  if (status != DAC8560_OK) { load_reason = 4U; }
  return status;
}
void MeasurementControl_WaveComplete(uint8_t success)
{
  if (!wave_busy) { return; }
  if (success && dac != NULL) {
    dac->last_code = wave_pending_code; dac->code_sent = 1U;
    dac->power_mode = DAC8560_NORMAL;
  } else {
    if (dac != NULL) { dac->code_sent = 0U; }
    LoadDisable(4U);
  }
  wave_busy = 0U;
}
void MeasurementControl_WaveTick(void)
{
  uint32_t now = HAL_GetTick();
  uint16_t code = 0U;
  if (wave_write == NULL) { return; }
  if (wave_active) {
    uint32_t elapsed = now - wave_start;
    if (load_epoch != epoch || (uint32_t)(now - load_last_seen) >= LOAD_LEASE_MS) {
      LoadDisable(load_epoch != epoch ? 2U : 1U);
    } else {
      wave_completed = elapsed / wave_config.period;
      if (wave_config.cycles && wave_completed >= wave_config.cycles) {
        LoadDisable(5U); wave_reason = 10U; /* normal finite completion */
      } else { code = Waveform_CodeAt(&wave_config, elapsed); }
    }
    if (wave_busy && (uint32_t)(now - wave_sent_at) >= 3U) {
      LoadDisable(4U); wave_reason = 9U; /* SPI did not finish within 3 ticks */
    }
  }
  if (wave_busy || (!wave_active && !wave_zero_pending)) { return; }
  if (wave_active && dac != NULL && dac->code_sent && code == dac->last_code) { return; }
  wave_pending_code = code; wave_sent_at = now; wave_busy = 1U;
  if (!wave_active) { wave_zero_pending = 0U; }
  if (wave_write(code) != 0U) {
    wave_busy = 0U;
    if (dac != NULL) { dac->code_sent = 0U; }
    LoadDisable(4U);
  }
}
void MeasurementControl_LoadSafetyPoll(void)
{
  if (load_enabled != 0U && (load_epoch != epoch ||
      (uint32_t)(HAL_GetTick() - load_last_seen) >= LOAD_LEASE_MS))
  { LoadDisable(load_epoch != epoch ? 2U : 1U); }
  if (load_cleanup != 0U) { (void)LoadZero(); }
}
void MeasurementControl_UpdateAdcReady(uint8_t ready)
{
  adc_ready = ready;
  if (ready == 0U && load_enabled != 0U) { LoadDisable(3U); }
}

void MeasurementControl_UpdateLoadSample(int32_t diff_uv, int32_t ain2_uv)
{
  int64_t current_ua = (int64_t)diff_uv * 10; /* R17=0.1 ohm: uV / ohm -> uA */
  int64_t voltage_uv = (int64_t)ain2_uv * 4;
  /* User-selected waveform operation has no I/V/P exit thresholds.
   * LOAD scans retain their independently configured sampled protection. */
  if (load_enabled == 0U || wave_owned != 0U) { return; }
  if (current_ua < 0) { current_ua = -current_ua; }
  if (voltage_uv < 0) { voltage_uv = -voltage_uv; }
  /* 每轮 ADC 采样即检查，不等网页稳定等待和八次平均结束。
   * 乘积用 64 位；先结束会话，再在 SafetyPoll 中尝试清零，不改写手动 EN。
   */
  if (current_ua > (int64_t)load_current_limit_ma * 1000)
  { LoadDisable(6U); }
  else if (voltage_uv > (int64_t)load_voltage_limit_mv * 1000)
  { LoadDisable(8U); }
  else if (current_ua * voltage_uv > (int64_t)load_power_limit_mw * 1000000000LL)
  { LoadDisable(7U); }
}

void MeasurementControl_BindDac(DAC8560_HandleTypeDef *dev) { dac = dev; }
static void QueueLoadReply(uint32_t id, const char *status)
{
  uint8_t known = (uint8_t)(dac != NULL && dac->initialized != 0U &&
    dac->code_sent != 0U && dac->reference_sent != 0U && dac->internal_reference != 0U);
  /* 时间在 SPI 完成后记录，用于丢弃设定前积压的采样帧。
   * enabled 是 DAC 扫描会话状态，不是运放 EN 或 MOS 电流的回读。
   */
  int length = snprintf(reply, sizeof(reply), "LOAD,%lu,%s,%u,%u,%lu,%u,%u\r\n",
    (unsigned long)id, status, load_enabled, dac != NULL ? dac->last_code : 0U,
    (unsigned long)HAL_GetTick(), known, load_reason);
  reply_length = (length > 0 && length < (int)sizeof(reply)) ? (uint16_t)length : 0U;
  reply_epoch = seen_epoch;
}
static void QueueLimitReply(uint32_t id, const char *status)
{
  int length = snprintf(reply, sizeof(reply), "LIMIT,%lu,%s,%lu,%lu,%lu\r\n",
    (unsigned long)id, status, (unsigned long)load_current_limit_ma,
    (unsigned long)load_power_limit_mw, (unsigned long)load_voltage_limit_mv);
  reply_length = (length > 0 && length < (int)sizeof(reply)) ? (uint16_t)length : 0U;
  reply_epoch = seen_epoch;
}

static void QueueDacReply(uint32_t id, const char *status)
{
  /* known 表示主机最近成功发过输出和基准命令，不是实际 VOUT 回读。
   * 回包短于 HID 的 57 字节文本上限，不改变原 ADC 采样报告布局。
   */
  uint8_t known = (uint8_t)(dac != NULL && dac->initialized != 0U &&
    dac->code_sent != 0U && dac->reference_sent != 0U &&
    dac->internal_reference != 0U && dac->power_mode == DAC8560_NORMAL);
  int length = snprintf(reply, sizeof(reply), "DAC,%lu,%s,%u,%lu,%u\r\n",
    (unsigned long)id, status, dac != NULL ? dac->last_code : 0U,
    (unsigned long)DAC8560_INTERNAL_REFERENCE_UV, known);
  reply_length = (length > 0 && length < (int)sizeof(reply)) ? (uint16_t)length : 0U;
  reply_epoch = seen_epoch;
}

static void QueueEnReply(uint32_t id, const char *status)
{
  uint8_t known = (uint8_t)(en_write != NULL && en_output != NULL && en_pin != NULL);
  int length = snprintf(reply, sizeof(reply), "EN,%lu,%s,%u,%u,%u\r\n",
    (unsigned long)id, status, known ? en_output() : 0U, known ? en_pin() : 0U, known);
  reply_length = (length > 0 && length < (int)sizeof(reply)) ? (uint16_t)length : 0U;
  reply_epoch = seen_epoch;
}
static void QueueWaveReply(uint32_t id, const char *status)
{
  uint32_t saved = __get_PRIMASK();
  __disable_irq();
  uint8_t running = wave_active;
  uint8_t known = (uint8_t)(dac != NULL && dac->initialized && dac->code_sent && dac->reference_sent);
  uint16_t code = dac != NULL ? dac->last_code : 0U;
  uint8_t reason = wave_reason;
  uint32_t completed = wave_completed;
  __set_PRIMASK(saved);
  int length = snprintf(reply, sizeof(reply), "WAVE,%lu,%s,%u,%u,%u,%u,%lu,3\r\n",
    (unsigned long)id, status, running, code, known, reason, (unsigned long)completed);
  reply_length = (length > 0 && length < (int)sizeof(reply)) ? (uint16_t)length : 0U;
  reply_epoch = seen_epoch;
}

void MeasurementControl_ResetRx(void)
{
  /* 从 USB 初始化、断开或 HID START/STOP 处调用；主循环丢弃旧半行。 */
  head = 0U; tail = 0U; overflow = 0U; epoch++;
  /* 中断中结束会话；不改写手动 EN。SPI 清零交给主循环。 */
  if (load_enabled != 0U) { LoadDisable(2U); }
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

static void ApplyLine(const Measurement_Config *config, uint32_t input_epoch)
{
  /* Validate the full request. GET is read-only; CFG never changes the map. */
  const char *p;
  uint32_t id = 0U, values[4];
  uint8_t i;
  if (strncmp(line, "WAVE", 4U) == 0)
  {
    uint8_t start = (uint8_t)(strncmp(line, "WAVESTART,", 10U) == 0);
    uint8_t stop = (uint8_t)(strncmp(line, "WAVESTOP,", 9U) == 0);
    uint8_t ping = (uint8_t)(strncmp(line, "WAVEPING,", 9U) == 0);
    uint8_t get = (uint8_t)(strncmp(line, "WAVEGET,", 8U) == 0);
    uint32_t fields[7] = {0};
    p = line + (start ? 10U : get ? 8U : 9U);
    if ((!start && !stop && !ping && !get) || !ParseNumber(&p, &id) || id == 0U)
    { QueueWaveReply(id, "ERR_FORMAT"); return; }
    if (start) {
      for (i = 0U; i < 7U; i++) {
        if (*p++ != ',' || !ParseNumber(&p, &fields[i]))
        { QueueWaveReply(id, "ERR_FORMAT"); return; }
      }
    }
    if (*p != '\0') { QueueWaveReply(id, "ERR_FORMAT"); return; }
    if (input_epoch != epoch) { return; }
    if (get) { QueueWaveReply(id, wave_write ? "OK" : "ERR_NOT_READY"); return; }
    if (stop) {
      if (load_enabled && !wave_owned) { QueueWaveReply(id, "ERR_BUSY"); return; }
      LoadDisable(5U); wave_reason = 5U;
      QueueWaveReply(id, LoadZero() == DAC8560_OK ? "OK" : "ERR_SPI"); return;
    }
    if (ping) {
      if (!wave_active || !load_enabled || load_epoch != epoch) {
        QueueWaveReply(id, wave_reason >= 6U && wave_reason <= 9U ? "ERR_PROTECT" : "OK"); return;
      }
      load_last_seen = HAL_GetTick(); QueueWaveReply(id, "OK"); return;
    }
    Waveform_Config config_wave = {fields[0],fields[1],fields[2],fields[3],fields[4],fields[5],fields[6]};
    if (!Waveform_Validate(&config_wave)) { QueueWaveReply(id, "ERR_RANGE"); return; }
    if (load_enabled || load_cleanup || wave_busy) { QueueWaveReply(id, "ERR_BUSY"); return; }
    if (!wave_write || !wave_abort || !dac || !dac->initialized || !dac->reference_sent || !dac->internal_reference)
    { QueueWaveReply(id, "ERR_NOT_READY"); return; }
    if (!adc_ready) { QueueWaveReply(id, "ERR_ADC"); return; }
    if (!en_output || !en_pin || en_output() != 0U || en_pin() != 0U)
    { QueueWaveReply(id, "ERR_EN"); return; }
    uint16_t initial = Waveform_CodeAt(&config_wave, 0U);
    if (DAC8560_WriteCode(dac, initial) != DAC8560_OK)
    { LoadDisable(4U); (void)LoadZero(); wave_reason = 4U; QueueWaveReply(id, "ERR_SPI"); return; }
    uint32_t saved = __get_PRIMASK();
    __disable_irq();
    if (input_epoch == epoch) {
      wave_config = config_wave; wave_start = HAL_GetTick(); wave_completed = 0U;
      wave_reason = 0U; wave_zero_pending = 0U; wave_owned = 1U;
      load_reason = 0U; load_last_seen = wave_start; load_epoch = epoch;
      load_enabled = 1U; wave_active = 1U;
    }
    __set_PRIMASK(saved);
    if (input_epoch == epoch) { QueueWaveReply(id, "OK"); }
    else { LoadDisable(2U); (void)LoadZero(); }
    return;
  }
  if (strncmp(line, "ENGET,", 6U) == 0 || strncmp(line, "ENSET,", 6U) == 0)
  {
    uint8_t write = (uint8_t)(line[2] == 'S');
    p = line + 6;
    if (!ParseNumber(&p, &id) || id == 0U ||
        (write && (*p++ != ',' || !ParseNumber(&p, &values[0]))) || *p != '\0')
    { QueueEnReply(id, "ERR_FORMAT"); return; }
    if (input_epoch != epoch) { return; }
    if (write && values[0] > 1U) { QueueEnReply(id, "ERR_RANGE"); return; }
    if (en_write == NULL || en_output == NULL || en_pin == NULL)
    { QueueEnReply(id, "ERR_NOT_READY"); return; }
    if (write)
    {
      /* Do not enable during a scan. Shutdown is always allowed and stops it. */
      if (values[0] == 0U && (load_enabled || load_cleanup))
      { QueueEnReply(id, "ERR_BUSY"); return; }
      en_write((uint8_t)values[0]);
      if (values[0] == 1U && load_enabled) { LoadDisable(5U); (void)LoadZero(); }
      if (en_output() != values[0] || en_pin() != values[0])
      { QueueEnReply(id, "ERR_GPIO"); return; }
    }
    QueueEnReply(id, "OK"); return;
  }
  if (strncmp(line, "LIMITGET,", 9U) == 0 || strncmp(line, "LIMITSET,", 9U) == 0)
  {
    uint8_t write = (uint8_t)(line[5] == 'S');
    p = line + 9;
    if (!ParseNumber(&p, &id) || id == 0U)
    { QueueLimitReply(id, "ERR_FORMAT"); return; }
    if (write != 0U)
    {
      for (i = 0U; i < 3U; i++)
      {
        if (*p++ != ',' || !ParseNumber(&p, &values[i]))
        { QueueLimitReply(id, "ERR_FORMAT"); return; }
      }
    }
    if (*p != '\0') { QueueLimitReply(id, "ERR_FORMAT"); return; }
    if (input_epoch != epoch) { return; }
    if (write != 0U)
    {
      if (load_enabled != 0U || load_cleanup != 0U)
      { QueueLimitReply(id, "ERR_BUSY"); return; }
      /* 这是协议参数边界，不是电路经过验证的额定工作范围。 */
      if (values[0] < 1U || values[0] > 1000U || values[1] < 1U || values[1] > 5000U ||
          values[2] < 100U || values[2] > 12000U)
      { QueueLimitReply(id, "ERR_RANGE"); return; }
      load_current_limit_ma = values[0]; load_power_limit_mw = values[1];
      load_voltage_limit_mv = values[2];
    }
    QueueLimitReply(id, "OK"); return;
  }
  if (strncmp(line, "LOAD", 4U) == 0)
  {
    uint8_t arm = (uint8_t)(strncmp(line, "LOADARM,", 8U) == 0);
    uint8_t stop = (uint8_t)(strncmp(line, "LOADSTOP,", 9U) == 0);
    uint8_t set = (uint8_t)(strncmp(line, "LOADSET,", 8U) == 0);
    uint8_t ping = (uint8_t)(strncmp(line, "LOADPING,", 9U) == 0);
    uint8_t get = (uint8_t)(strncmp(line, "LOADGET,", 8U) == 0);
    uint32_t code = 0U;
    p = line + (stop != 0U || ping != 0U ? 9U : 8U);
    if ((!arm && !stop && !set && !ping && !get) || !ParseNumber(&p, &id) || id == 0U ||
        (set != 0U && (*p++ != ',' || !ParseNumber(&p, &code))) || *p != '\0')
    { QueueLoadReply(id, "ERR_FORMAT"); return; }
    if (code > LOAD_MAX_DAC_CODE) { QueueLoadReply(id, "ERR_RANGE"); return; }
    if (input_epoch != epoch) { return; }
    if (stop != 0U)
    {
      LoadDisable(5U);
      QueueLoadReply(id, LoadZero() == DAC8560_OK ? "OK" : "ERR_SPI"); return;
    }
    if (get != 0U) { QueueLoadReply(id, "OK"); return; }
    if (wave_active) { QueueLoadReply(id, "ERR_BUSY"); return; }
    if (dac == NULL || dac->initialized == 0U)
    { QueueLoadReply(id, "ERR_NOT_READY"); return; }
    if (arm != 0U)
    {
      DAC8560_Status status;
      if (load_enabled != 0U) { QueueLoadReply(id, "ERR_BUSY"); return; }
      if (adc_ready == 0U) { QueueLoadReply(id, "ERR_ADC"); return; }
      wave_owned = 0U;
      LoadDisable(0U);
      status = dac->reference_sent != 0U && dac->internal_reference != 0U ?
        LoadZero() : DAC8560_Init(dac, &dac->port);
      load_cleanup = 0U;
      if (status != DAC8560_OK) { load_reason = 4U; QueueLoadReply(id, "ERR_SPI"); return; }
      /* 零码发送期间若 USB 已断开，不能再开启 DAC 扫描会话。 */
      uint32_t saved = __get_PRIMASK();
      __disable_irq();
      if (input_epoch == epoch)
      {
        load_last_seen = HAL_GetTick(); load_epoch = epoch; load_reason = 0U;
        if (load_set_enabled != NULL) { load_set_enabled(1U); }
        load_enabled = 1U;
      }
      __set_PRIMASK(saved);
      if (input_epoch == epoch) { QueueLoadReply(id, "OK"); }
      return;
    }
    if (load_enabled == 0U || load_epoch != epoch)
    { QueueLoadReply(id, load_reason >= 6U ? "ERR_PROTECT" : "ERR_NOT_ARMED"); return; }
    load_last_seen = HAL_GetTick();
    if (set != 0U && DAC8560_WriteCode(dac, (uint16_t)code) != DAC8560_OK)
    {
      LoadDisable(4U); (void)LoadZero(); QueueLoadReply(id, "ERR_SPI"); return;
    }
    if (input_epoch == epoch) { QueueLoadReply(id, "OK"); }
    return;
  }
  if (strncmp(line, "DACGET,", 7U) == 0 || strncmp(line, "DACSET,", 7U) == 0)
  {
    uint8_t write = (uint8_t)(line[3] == 'S');
    uint32_t code = 0U;
    p = line + 7;
    if (!ParseNumber(&p, &id) || id == 0U ||
        (write != 0U && (*p++ != ',' || !ParseNumber(&p, &code))) || *p != '\0')
    { QueueDacReply(id, "ERR_FORMAT"); return; }
    if (code > 65535U) { QueueDacReply(id, "ERR_RANGE"); return; }
    /* 解析完成后再次检查连接代次，丢弃断开前遗留的请求。
     * 已开始的 SPI 帧会完整发送；断开 USB 不撤销已执行的设定。
     */
    if (input_epoch != epoch) { return; }
    if (dac == NULL || dac->initialized == 0U)
    { QueueDacReply(id, "ERR_NOT_READY"); return; }
    if (write != 0U)
    {
      if (load_enabled != 0U || load_cleanup != 0U)
      { QueueDacReply(id, "ERR_LOAD_BUSY"); return; }
      /* 上次 SPI 失败后基准发送状态不确定。用户明确再次设置时，
       * 先重新发送零码及完整基准使能序列，再写目标码；不自动重试旧请求。
       */
      DAC8560_Status status = DAC8560_OK;
      if (dac->reference_sent == 0U || dac->internal_reference == 0U)
      { status = DAC8560_Init(dac, &dac->port); }
      if (status == DAC8560_OK) { status = DAC8560_WriteCode(dac, (uint16_t)code); }
      const char *result = status == DAC8560_OK ? "OK" :
        status == DAC8560_BUSY ? "ERR_BUSY" :
        status == DAC8560_TIMEOUT ? "ERR_TIMEOUT" : "ERR_SPI";
      QueueDacReply(id, result);
    }
    else { QueueDacReply(id, "OK"); }
    return;
  }
  if (strncmp(line, "GET,", 4U) == 0)
  {
    /* GET reports the fixed configuration without changing it. */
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
  }
  if (*p != '\0') { QueueReply(id, "ERR_FORMAT", config); return; }
  /* The input map lives in Flash. Even a valid CFG from an old host cannot
   * change it; return the actual map so the host can diagnose the mismatch.
   */
  if (input_epoch == epoch) { QueueReply(id, "ERR_FIXED", config); }
}

void MeasurementControl_Poll(const Measurement_Config *config)
{
  /* 每次最多解析一条完整命令；上一条 ACK 未交给 USB 时，暂缓取下一条。
   * 这样一个 reply 缓冲不会被后续命令覆盖，采样主循环也能继续执行。
   */
  for (;;)
  {
    uint8_t byte = 0U, available = 0U, lost;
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

