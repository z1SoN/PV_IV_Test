#include "dac8560.h"
#include <stddef.h>

/* 本文件只处理 DAC8560 的协议，不包含 HAL、不直接写 GPIO。
 * 依据 TI SLAS464C 的 7.5/7.6 节：
 * https://www.ti.com/lit/ds/symlink/dac8560.pdf
 */
static int DAC8560_PortValid(const DAC8560_Port *port)
{
  /* && 从左向右短路判断；port 为空时，不会再访问 port->transfer。 */
  return port != NULL && port->transfer != NULL;
}

static DAC8560_Status DAC8560_Send(DAC8560_HandleTypeDef *dev,
                                 const uint8_t *bytes, uint16_t length)
{
  DAC8560_Status status = dev->port.transfer(dev->port.context, bytes, length,
                                            DAC8560_IO_TIMEOUT_MS);
  if (status != DAC8560_OK)
  {
    /* 超时/错误可能发生在第 24 个时钟之后，不能断言 DAC 完全没接收。
     * 保留 last_code 的旧数值用于排查，但撤销“最近发送状态可用”的标记。
     */
    dev->code_sent = 0U;
    dev->reference_sent = 0U;
  }
  return status;
}

static DAC8560_Status DAC8560_SendCode(DAC8560_HandleTypeDef *dev,
                                     uint16_t code, DAC8560_PowerMode mode)
{
  uint8_t bytes[3];
  DAC8560_Status status;
  /* 普通帧：000000 PD1 PD0 | D15..D8 | D7..D0。
   * >>8 取高字节；转成 uint8_t 只保留对应的低 8 位。
   * 例如 code=0x8000、mode=NORMAL，发送 00 80 00，而不是 80 00 00。
   */
  bytes[0] = (uint8_t)mode;
  bytes[1] = (uint8_t)(code >> 8);
  bytes[2] = (uint8_t)code;
  status = DAC8560_Send(dev, bytes, 3U);
  if (status == DAC8560_OK)
  {
    /* 只有正常模式才把 code 看作新 DAC 设定；低功耗帧的数据位不更新
     * 原输出码，退出低功耗时还要用保存的 last_code 恢复。
     */
    if (mode == DAC8560_NORMAL) { dev->last_code = code; }
    dev->power_mode = mode;
    dev->code_sent = 1U;
  }
  return status;
}

static DAC8560_Status DAC8560_SendReference(DAC8560_HandleTypeDef *dev,
                                          uint8_t enable)
{
  /* 表 2～4 的命令是特殊序列，不能按普通 DAC 输出码解释。
   * 基准使能/禁用要求 SYNC 保持低时至少发送 26 个时钟。
   * 8 位 SPI 一次发 4 字节，得到 32 个时钟：前 24 位是命令，后 8 位
   * 补零供额外时钟使用；整个 4 字节不能中途拉高片选。
   */
  static const uint8_t disable[] = {0x48U, 0x04U, 0x01U, 0x00U};
  static const uint8_t enable_first[] = {0x4CU, 0x04U, 0x00U, 0x00U};
  static const uint8_t enable_second[] = {0x49U, 0x04U, 0x01U, 0x00U};
  DAC8560_Status status;
  dev->reference_sent = 0U;
  if (enable != 0U)
  {
    status = DAC8560_Send(dev, enable_first, 4U);
    if (status != DAC8560_OK) { return status; }
    /* 两条使能命令各占一个独立片选窗口，不能连成一条 64 时钟长帧。 */
    status = DAC8560_Send(dev, enable_second, 4U);
  }
  else
  {
    status = DAC8560_Send(dev, disable, 4U);
  }
  if (status == DAC8560_OK)
  {
    dev->internal_reference = enable;
    dev->reference_sent = 1U;
  }
  return status;
}

DAC8560_Status DAC8560_Init(DAC8560_HandleTypeDef *dev,
                          const DAC8560_Port *port)
{
  DAC8560_Status status;
  DAC8560_Port selected_port;
  if (dev == NULL) { return DAC8560_ERROR; }
  if (!DAC8560_PortValid(port))
  {
    *dev = (DAC8560_HandleTypeDef){0};
    return DAC8560_ERROR;
  }
  /* 先复制接口，再清空句柄：允许调用者用 &dev->port 重新初始化。
   * (DAC8560_HandleTypeDef){0} 按 C 规则清零全部成员，包括指针。
   */
  selected_port = *port;
  *dev = (DAC8560_HandleTypeDef){0};
  dev->port = selected_port;
  /* 先清零输出，再使能基准。负载是否允许工作由板级 EN 决定，
   * 零码本身不是独立的硬件安全关断。
   */
  status = DAC8560_SendCode(dev, 0U, DAC8560_NORMAL);
  if (status != DAC8560_OK) { return status; }
  status = DAC8560_SendReference(dev, 1U);
  if (status == DAC8560_OK) { dev->initialized = 1U; }
  return status;
}

DAC8560_Status DAC8560_WriteCode(DAC8560_HandleTypeDef *dev, uint16_t code)
{
  if (dev == NULL || dev->initialized == 0U || !DAC8560_PortValid(&dev->port))
  {
    return DAC8560_ERROR;
  }
  /* 每次输出码帧的 PD 位都为 00，因此也会请求退出低功耗模式。 */
  return DAC8560_SendCode(dev, code, DAC8560_NORMAL);
}

DAC8560_Status DAC8560_SetInternalReference(DAC8560_HandleTypeDef *dev,
                                          uint8_t enable)
{
  if (dev == NULL || dev->initialized == 0U || !DAC8560_PortValid(&dev->port))
  {
    return DAC8560_ERROR;
  }
  if (enable > 1U) { return DAC8560_RANGE; }
  /* 禁用内部基准后，VREF 是外部基准输入；不要同时驱动两个基准源。 */
  return DAC8560_SendReference(dev, enable);
}

DAC8560_Status DAC8560_SetPowerMode(DAC8560_HandleTypeDef *dev,
                                  DAC8560_PowerMode mode)
{
  if (dev == NULL || dev->initialized == 0U || dev->code_sent == 0U ||
      !DAC8560_PortValid(&dev->port)) { return DAC8560_ERROR; }
  if ((unsigned int)mode > (unsigned int)DAC8560_POWER_DOWN_HIGH_Z)
  {
    return DAC8560_RANGE;
  }
  return DAC8560_SendCode(dev, dev->last_code, mode);
}

DAC8560_Status DAC8560_MicrovoltsToCode(uint32_t voltage_uv,
                                      uint32_t reference_uv, uint16_t *code)
{
  uint64_t rounded;
  if (code == NULL) { return DAC8560_ERROR; }
  if (reference_uv == 0U || voltage_uv > reference_uv) { return DAC8560_RANGE; }
  /* 先用 64 位乘法避免 uint32_t 溢出；加半个除数实现四舍五入。
   * 只有成功时才写 *code，参数错误不会覆盖调用者原来的值。
   */
  rounded = ((uint64_t)voltage_uv * 65536U + reference_uv / 2U) / reference_uv;
  if (rounded > 65535U) { rounded = 65535U; }
  *code = (uint16_t)rounded;
  return DAC8560_OK;
}

uint32_t DAC8560_CodeToMicrovolts(uint16_t code, uint32_t reference_uv)
{
  return (uint32_t)(((uint64_t)code * reference_uv + 32768U) / 65536U);
}

DAC8560_Status DAC8560_WriteMicrovolts(DAC8560_HandleTypeDef *dev,
                                     uint32_t voltage_uv, uint32_t reference_uv)
{
  uint16_t code;
  DAC8560_Status status = DAC8560_MicrovoltsToCode(voltage_uv, reference_uv, &code);
  if (status != DAC8560_OK) { return status; }
  return DAC8560_WriteCode(dev, code);
}
