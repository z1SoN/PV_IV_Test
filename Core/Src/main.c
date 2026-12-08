/* USER CODE BEGIN Header */
/**
  ******************************************************************************
  * @file           : main.c
  * @brief          : Main program body
  ******************************************************************************
  * @attention
  *
  * Copyright (c) 2026 STMicroelectronics.
  * All rights reserved.
  *
  * This software is licensed under terms that can be found in the LICENSE file
  * in the root directory of this software component.
  * If no LICENSE file comes with this software, it is provided AS-IS.
  *
  ******************************************************************************
  */
/* USER CODE END Header */
/* Includes ------------------------------------------------------------------*/
#include "main.h"
#include "usb_device.h"

/* Private includes ----------------------------------------------------------*/
/* USER CODE BEGIN Includes */
/* #include 在编译前读入头文件里的类型和函数声明，不是在这里执行驱动。
 * .h 告诉编译器“函数如何调用”，对应 .c 里的函数体才规定“具体做什么”。
 */
#include "ads1115.h"
#include "ads1115_stm32.h"
#include "dac8560.h"
#include "dac8560_stm32.h"
#include "usb_device.h"
#include "usb_telemetry.h"
#include "measurement_control.h"
/* USER CODE END Includes */

/* Private typedef -----------------------------------------------------------*/
/* USER CODE BEGIN PTD */

/* USER CODE END PTD */

/* Private define ------------------------------------------------------------*/
/* USER CODE BEGIN PD */
/* #define 给一段文本起名字，不占一个可运行时修改的变量位置。
 * 这里选的是枚举名称；ADS1115_RATE_860_SPS 的编码是 7，不是整数 860。
 */
/* ADDR is tied to GND on the current board: 7-bit address 0x48.
 * The STM32 port shifts it once to the HAL address 0x90.
 */
#define ADS1115_EXAMPLE_ADDRESS  ADS1115_ADDRESS_GND
#define ADS1115_EXAMPLE_GAIN     ADS1115_GAIN_4V096
#define ADS1115_EXAMPLE_RATE     ADS1115_RATE_860_SPS
/* USER CODE END PD */

/* Private macro -------------------------------------------------------------*/
/* USER CODE BEGIN PM */

/* USER CODE END PM */

/* Private variables ---------------------------------------------------------*/
I2C_HandleTypeDef hi2c1;
SPI_HandleTypeDef hspi1;

/* USER CODE BEGIN PV */
/* C 声明的基本读法：类型 变量名; 例如 ADS1115_Port 是类型，ads1115_port 是变量。
 * 下面的 static 全局变量只在本 .c 文件内可按名字访问，并在程序运行期间一直存在。
 * “句柄”就是集中保存一个对象有关信息的结构体变量，并非另一种 C 语法。
 */
/* 设备句柄保存 ADC 状态，port 表保存平台操作；它们与 I2C 硬件句柄分工不同。 */
static ADS1115_HandleTypeDef ads1115;
static ADS1115_Port ads1115_port;
static DAC8560_HandleTypeDef dac8560;
static DAC8560_Port dac8560_port;
static DAC8560_STM32_Context dac8560_context;
/* 调试邮箱：先写 requested_code，再改变 request_id；主循环发送后更新 applied_id。
 * 一次请求完成后才提交下一次。这里只用于台架验证，不是 USB 控制接口。
 * status=OK 仅说明 STM32 发完了帧；DAC8560 没有 ACK/读回，需另测 VOUT。
 */
volatile uint16_t dac8560_requested_code;
volatile uint32_t dac8560_request_id;
volatile uint32_t dac8560_applied_id;
volatile DAC8560_Status dac8560_status = DAC8560_ERROR;
volatile uint32_t dac8560_spi_error;
volatile uint32_t dac8560_write_count;
volatile uint32_t dac8560_error_count;
/* Fixed hardware measurements: AIN0-AIN1, AIN2-GND, AIN3-GND.
 * The fourth HID slot is disabled. const stores the input map in Flash,
 * so host commands cannot change it. Differential conversion uses ADC MUX 0.
 */
const Measurement_Config measurement_config = MEASUREMENT_FIXED_CONFIG;
/* 调试器可观察这些值；只有读取成功才更新 raw/voltage。
 * volatile 让这些观察值实际保存在内存中，不提供锁或线程安全。
 * 本帧是否有效要看 valid_mask，不能仅看数组里有没有数值。
 */
volatile int16_t ads1115_raw[4];
volatile float ads1115_voltage[4];
volatile ADS1115_Status ads1115_status = ADS1115_ERROR;
volatile uint32_t ads1115_i2c_error;
volatile uint32_t ads1115_error_count;
volatile uint32_t ads1115_scan_count;
volatile uint8_t ads1115_valid_mask;
/* USER CODE END PV */

/* Private function prototypes -----------------------------------------------*/
void SystemClock_Config(void);
static void MX_GPIO_Init(void);
static void MX_I2C1_Init(void);
static void MX_SPI1_Init(void);
/* USER CODE BEGIN PFP */

/* USER CODE END PFP */

/* Private user code ---------------------------------------------------------*/
/* USER CODE BEGIN 0 */
static void EnWriteLevel(uint8_t level)
{
  HAL_GPIO_WritePin(EN_GPIO_Port, EN_Pin, level ? GPIO_PIN_SET : GPIO_PIN_RESET);
}
static uint8_t EnReadOutput(void) { return (EN_GPIO_Port->ODR & EN_Pin) != 0U; }
static uint8_t EnReadPin(void) { return HAL_GPIO_ReadPin(EN_GPIO_Port, EN_Pin) == GPIO_PIN_SET; }
static uint8_t wave_spi_bytes[3];
static volatile uint8_t wave_spi_pending;
static void WaveSyncDelay(void)
{
  /* Fixed bounded delay, no HAL_Delay or tick wait in an interrupt. */
  for (volatile uint32_t n = 0U; n < 96U; n++) { __NOP(); }
}
static uint8_t WaveWriteAsync(uint16_t code)
{
  if (wave_spi_pending || HAL_SPI_GetState(&hspi1) != HAL_SPI_STATE_READY) { return 1U; }
  wave_spi_bytes[0] = 0U; wave_spi_bytes[1] = (uint8_t)(code >> 8);
  wave_spi_bytes[2] = (uint8_t)code;
  wave_spi_pending = 1U;
  HAL_GPIO_WritePin(DAC_SYNC_GPIO_Port, DAC_SYNC_Pin, GPIO_PIN_RESET);
  WaveSyncDelay();
  if (HAL_SPI_Transmit_IT(&hspi1, wave_spi_bytes, 3U) != HAL_OK) {
    HAL_GPIO_WritePin(DAC_SYNC_GPIO_Port, DAC_SYNC_Pin, GPIO_PIN_SET);
    wave_spi_pending = 0U; return 2U;
  }
  return 0U;
}
static void WaveAbort(void)
{
  if (wave_spi_pending) { (void)HAL_SPI_Abort(&hspi1); }
  HAL_GPIO_WritePin(DAC_SYNC_GPIO_Port, DAC_SYNC_Pin, GPIO_PIN_SET);
  wave_spi_pending = 0U;
}
void HAL_SPI_TxCpltCallback(SPI_HandleTypeDef *spi)
{
  if (spi == &hspi1 && wave_spi_pending) {
    WaveSyncDelay(); HAL_GPIO_WritePin(DAC_SYNC_GPIO_Port, DAC_SYNC_Pin, GPIO_PIN_SET);
    wave_spi_pending = 0U; MeasurementControl_WaveComplete(1U);
  }
}
void HAL_SPI_ErrorCallback(SPI_HandleTypeDef *spi)
{
  if (spi == &hspi1 && wave_spi_pending) {
    HAL_GPIO_WritePin(DAC_SYNC_GPIO_Port, DAC_SYNC_Pin, GPIO_PIN_SET);
    wave_spi_pending = 0U; MeasurementControl_WaveComplete(0U);
  }
}
/* 阅读路线：固定 measurement_config -> ADS1115_Read
 * -> raw/voltage -> USB_Telemetry_Send -> 网页保存。
 * 主循环安排慢任务；SysTick 提供计时，USB 中断及时处理总线收发。
 * 主循环中的 while(1) 是持续测量，不会在“烧录完成”后自行结束。
 */
/* USER CODE END 0 */

/**
  * @brief  The application entry point.
  * @retval int
  */
int main(void)
{

  /* USER CODE BEGIN 1 */
  /* int main(void) 的读法：名为 main、不接收参数、按声明返回 int 的函数。
   * MCU 先执行启动代码，再来到 main；下面每个带 () 的名字都是一次函数调用。
   * 调用普通函数时先去执行它的函数体，返回后再执行下一句。
   */
  /* USER CODE END 1 */

  /* MCU Configuration--------------------------------------------------------*/

  /* Reset of all peripherals, Initializes the Flash interface and the Systick. */
  HAL_Init();

  /* USER CODE BEGIN Init */
  /* HAL_Init 已建立 HAL 毫秒时基，后续超时判断和延时依赖它继续运行。 */
  /* USER CODE END Init */

  /* Configure the system clock */
  SystemClock_Config();

  /* USER CODE BEGIN SysInit */
  /* 本板外部晶振 8 MHz：8/8*192=192 MHz，/2 得 CPU 96 MHz，
   * /4 得 USB 需要的 48 MHz；时钟正确后再初始化 I2C 和 USB 外设。
   */
  /* USER CODE END SysInit */

  /* Initialize all configured peripherals */
  MX_GPIO_Init();
  MX_I2C1_Init();
  MX_SPI1_Init();
  MX_USB_DEVICE_Init();
  /* USER CODE BEGIN 2 */
  /* PA9 推挽输出；按用户要求上电默认 0（运放使能），1 关断。
   * 上电先写零码并显式开启 2.5 V 内部基准；MCU 复位不等于 DAC 断电复位。
   * 本板 DAC 当前用 3.3 V 跳线供电，2.5 V 输出范围仍在允许供电范围内。
   */
  DAC8560_STM32_BindPort(&dac8560_port, &dac8560_context, &hspi1,
                       DAC_SYNC_GPIO_Port, DAC_SYNC_Pin);
  dac8560_status = DAC8560_Init(&dac8560, &dac8560_port);
  dac8560_spi_error = HAL_SPI_GetError(&hspi1);
  if (dac8560_status != DAC8560_OK) { dac8560_error_count++; }
  MeasurementControl_BindDac(&dac8560);
  /* 不绑定扫描 EN 回调；LOADARM 只开启 DAC 扫描会话，不操作 PA9。
   * 协议 enabled 表示会话活动状态，不代表外部 EN 的实际电平。
   */
  MeasurementControl_BindLoad(NULL);
  MeasurementControl_BindEn(EnWriteLevel, EnReadOutput, EnReadPin);
  MeasurementControl_BindWave(WaveWriteAsync, WaveAbort);
  /* 先告诉核心“如何使用 hi2c1”，再探测、配置并验证外部 ADC。
   * USB 已先初始化，ADC 未连接时主循环仍可接收命令和报告错误。
   */
  /* &ads1115_port 取得变量的内存地址；函数收到地址后，可填写这个原变量。
   * &hi2c1 同理，指向 MCU 内存中的总线信息，不是 ADC 的 I2C 地址 0x48。
   */
  ADS1115_STM32_BindPort(&ads1115_port, &hi2c1);
  /* 等号右边先执行 Init；返回的状态再存入 ads1115_status。
   * 这个返回值说明“操作成功吗”，ADC 数值要由后面的 Read 另外取得。
   */
  ads1115_status = ADS1115_Init(&ads1115, &ads1115_port, ADS1115_EXAMPLE_ADDRESS,
                               ADS1115_EXAMPLE_GAIN, ADS1115_EXAMPLE_RATE);
  ads1115_i2c_error = HAL_I2C_GetError(&hi2c1);
  /* USER CODE END 2 */

  /* Infinite loop */
  /* USER CODE BEGIN WHILE */
  while (1)
  {
    /* USER CODE END WHILE */

    /* USER CODE BEGIN 3 */
    /* uint8_t 是 8 位无符号整数，int16_t 是 16 位有符号整数。
     * raw 此时没有显式初值；代码只会在 Read 返回成功后使用它。
     */
    uint8_t channel;
    int16_t raw;
    MeasurementControl_LoadSafetyPoll();

    if (dac8560_request_id != dac8560_applied_id)
    {
      uint32_t request_id = dac8560_request_id;
      uint16_t code = dac8560_requested_code;
      dac8560_status = MeasurementControl_LoadEnabled() != 0U ? DAC8560_BUSY :
        DAC8560_WriteCode(&dac8560, code);
      dac8560_spi_error = HAL_SPI_GetError(&hspi1);
      if (dac8560_status == DAC8560_OK) { dac8560_write_count++; }
      else { dac8560_error_count++; }
      /* applied 表示请求已处理；成功与否仍需看 status，不能只看编号。 */
      dac8560_applied_id = request_id;
    }

    /* GET reports the immutable input map. CFG is rejected with ERR_FIXED.
     * Commands are queued in the USB ISR and parsed in the main loop.
     */
    MeasurementControl_Poll(&measurement_config);
    MeasurementControl_SendReply();
    USB_Telemetry_Poll();
    /* 每轮从“都未成功”开始，后面读成功一个位置才给它置位。 */
    ads1115_valid_mask = 0U;
    if (ads1115_status != ADS1115_OK)
    {
      /* != 是“不相等”的判断，和给变量赋值的 = 不同。
       * ADS1115_OK 的值是 0，因此不能把 if(status) 误当成“成功”。
       */
      /* 器件离线或采样失败，约 1 s 后重新探测。这个等待会延后主循环处理命令，
       * 但不是关中断死循环，USB 中断和 SysTick 仍可运行。
       */
      ads1115_error_count++;
      HAL_Delay(1000U);
      ads1115_status = ADS1115_Init(&ads1115, &ads1115_port, ADS1115_EXAMPLE_ADDRESS,
                                   ADS1115_EXAMPLE_GAIN, ADS1115_EXAMPLE_RATE);
      ads1115_i2c_error = HAL_I2C_GetError(&hi2c1);
    }

    if (ads1115_status == ADS1115_OK)
    {
      for (channel = 0U; channel < 4U; channel++)
      {
        /* for 的三部分：从 channel=0 开始；小于 4 就执行；每轮结束加 1。
         * 因此依次访问数组下标 0、1、2、3；长度为 4 的数组不能访问下标 4。
         */
        /* channel 是测量位置编号；它的 MUX 决定真正接入 ADC 的引脚组合。
         * 只有一个转换器，因此四个位置依次测量，时间点不同。
         */
        /* 点号 . 取结构体成员，[] 取数组元素；== 判断相等。
         * continue 跳过这一次循环的剩余语句，继续检查下一个测量位置。
         */
        if (measurement_config.mux[channel] == MEASUREMENT_DISABLED) { continue; }
        /* (ADS1115_Mux) 把保存的整数按输入枚举类型传入；&raw 交出结果的存放地址。
         * Read 用 return 返回状态，同时通过这个地址把新原始码写回 raw。
         */
        ads1115_status = ADS1115_Read(&ads1115, (ADS1115_Mux)measurement_config.mux[channel], &raw);
        ads1115_i2c_error = HAL_I2C_GetError(&hi2c1);
        if (ads1115_status != ADS1115_OK)
        {
          /* 不用失败读数覆盖旧值；已成功的前面几个位置仍由有效位保留下来。 */
          /* break 只退出最近的 for 循环；外层 while(1) 仍会继续下一轮。 */
          break;
        }
        ads1115_raw[channel] = raw;
        /* 普通实参 raw 传数值；ads1115.gain 用点号取当前量程。
         * RawToVolts 的返回值就是电压，因此这里直接存入浮点数组。
         */
        ads1115_voltage[channel] = ADS1115_RawToVolts(raw, ads1115.gain);
        /* 1 左移 channel 位，产生 0001/0010/0100/1000；|= 保留原有位再置这一位。
         * 例如已有 M1 成功(0001)，再标记 M3 成功(0100)，结果为 0101。
         */
        ads1115_valid_mask |= (uint8_t)(1U << channel);
      }
      if (ads1115_status == ADS1115_OK)
      {
        ads1115_scan_count++;
      }
    }
    MeasurementControl_SendReply();
    MeasurementControl_UpdateAdcReady((uint8_t)(ads1115_status == ADS1115_OK &&
      (ads1115_valid_mask & 0x03U) == 0x03U));
    if (ads1115_status == ADS1115_OK && (ads1115_valid_mask & 0x03U) == 0x03U)
    {
      /* +/-4.096 V 量程为 125 uV/LSB；AIN3 是 NTC，不参与负载 I/V/P。 */
      MeasurementControl_UpdateLoadSample((int32_t)ads1115_raw[0] * 125,
                                         (int32_t)ads1115_raw[1] * 125);
    }
    MeasurementControl_LoadSafetyPoll();
    /* 一次扫描带一个时间戳和配置版本上传；并非给每个位置单独打采样时间戳。 */
    /* 数组名 ads1115_raw 传参时通常转为首元素地址；不会自动复制四个数。
     * Send 已约定读四个元素；传入 &measurement_config 让它读取当前配置。
     */
    USB_Telemetry_Send(HAL_GetTick(), ads1115_status, ads1115_valid_mask,
                        ads1115_raw, ADS1115_EXAMPLE_GAIN, &measurement_config);
    /* 不额外插入扫描间隔。860 SPS 是 ADC 标称转换率，实际吞吐还包括
     * 转换启动、I2C 通信、OS 轮询和上传处理，不能理解为每个位置各 860 SPS。
     */
  }
  /* USER CODE END 3 */
}

/**
  * @brief System Clock Configuration
  * @retval None
  */
void SystemClock_Config(void)
{
  RCC_OscInitTypeDef RCC_OscInitStruct = {0};
  RCC_ClkInitTypeDef RCC_ClkInitStruct = {0};

  /** Configure the main internal regulator output voltage
  */
  __HAL_RCC_PWR_CLK_ENABLE();
  __HAL_PWR_VOLTAGESCALING_CONFIG(PWR_REGULATOR_VOLTAGE_SCALE1);

  /** Initializes the RCC Oscillators according to the specified parameters
  * in the RCC_OscInitTypeDef structure.
  */
  RCC_OscInitStruct.OscillatorType = RCC_OSCILLATORTYPE_HSE;
  RCC_OscInitStruct.HSEState = RCC_HSE_ON;
  RCC_OscInitStruct.PLL.PLLState = RCC_PLL_ON;
  RCC_OscInitStruct.PLL.PLLSource = RCC_PLLSOURCE_HSE;
  RCC_OscInitStruct.PLL.PLLM = 8;
  RCC_OscInitStruct.PLL.PLLN = 192;
  RCC_OscInitStruct.PLL.PLLP = RCC_PLLP_DIV2;
  RCC_OscInitStruct.PLL.PLLQ = 4;
  if (HAL_RCC_OscConfig(&RCC_OscInitStruct) != HAL_OK)
  {
    Error_Handler();
  }

  /** Initializes the CPU, AHB and APB buses clocks
  */
  RCC_ClkInitStruct.ClockType = RCC_CLOCKTYPE_HCLK|RCC_CLOCKTYPE_SYSCLK
                              |RCC_CLOCKTYPE_PCLK1|RCC_CLOCKTYPE_PCLK2;
  RCC_ClkInitStruct.SYSCLKSource = RCC_SYSCLKSOURCE_PLLCLK;
  RCC_ClkInitStruct.AHBCLKDivider = RCC_SYSCLK_DIV1;
  RCC_ClkInitStruct.APB1CLKDivider = RCC_HCLK_DIV2;
  RCC_ClkInitStruct.APB2CLKDivider = RCC_HCLK_DIV1;

  if (HAL_RCC_ClockConfig(&RCC_ClkInitStruct, FLASH_LATENCY_3) != HAL_OK)
  {
    Error_Handler();
  }
}

/**
  * @brief I2C1 Initialization Function
  * @param None
  * @retval None
  */
static void MX_I2C1_Init(void)
{

  /* USER CODE BEGIN I2C1_Init 0 */

  /* USER CODE END I2C1_Init 0 */

  /* USER CODE BEGIN I2C1_Init 1 */
  /* 400 kHz 是数字总线速度，860 SPS 是 ADC 转换速度，两者含义不同。
   * 七位地址模式下，ADS1115 适配层再按 HAL 参数约定左移地址一次。
   */
  /* USER CODE END I2C1_Init 1 */
  hi2c1.Instance = I2C1;
  hi2c1.Init.ClockSpeed = 400000;
  hi2c1.Init.DutyCycle = I2C_DUTYCYCLE_2;
  hi2c1.Init.OwnAddress1 = 0;
  hi2c1.Init.AddressingMode = I2C_ADDRESSINGMODE_7BIT;
  hi2c1.Init.DualAddressMode = I2C_DUALADDRESS_DISABLE;
  hi2c1.Init.OwnAddress2 = 0;
  hi2c1.Init.GeneralCallMode = I2C_GENERALCALL_DISABLE;
  hi2c1.Init.NoStretchMode = I2C_NOSTRETCH_DISABLE;
  if (HAL_I2C_Init(&hi2c1) != HAL_OK)
  {
    Error_Handler();
  }
  /* USER CODE BEGIN I2C1_Init 2 */

  /* USER CODE END I2C1_Init 2 */

}

/**
  * @brief GPIO Initialization Function
  * @param None
  * @retval None
  */
static void MX_SPI1_Init(void)
{
  /* PB3=SCLK、PB5=DIN，PB9 由 GPIO 独立控制 /SYNC，不使用硬件 NSS。
   * DAC 在下降沿采样：空闲低电平、第二边沿采样，即 SPI mode 1。
   * APB2=96 MHz，/128 得 750 kHz；1LINE 只发送，不需要 MISO。
   */
  hspi1.Instance = SPI1;
  hspi1.Init.Mode = SPI_MODE_MASTER;
  hspi1.Init.Direction = SPI_DIRECTION_1LINE;
  hspi1.Init.DataSize = SPI_DATASIZE_8BIT;
  hspi1.Init.CLKPolarity = SPI_POLARITY_LOW;
  hspi1.Init.CLKPhase = SPI_PHASE_2EDGE;
  hspi1.Init.NSS = SPI_NSS_SOFT;
  hspi1.Init.BaudRatePrescaler = SPI_BAUDRATEPRESCALER_128;
  hspi1.Init.FirstBit = SPI_FIRSTBIT_MSB;
  hspi1.Init.TIMode = SPI_TIMODE_DISABLE;
  hspi1.Init.CRCCalculation = SPI_CRCCALCULATION_DISABLE;
  hspi1.Init.CRCPolynomial = 7U;
  if (HAL_SPI_Init(&hspi1) != HAL_OK) { Error_Handler(); }
}

static void MX_GPIO_Init(void)
{
  GPIO_InitTypeDef GPIO_InitStruct = {0};
  /* USER CODE BEGIN MX_GPIO_Init_1 */

  /* USER CODE END MX_GPIO_Init_1 */

  /* GPIO Ports Clock Enable */
  __HAL_RCC_GPIOH_CLK_ENABLE();
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOB_CLK_ENABLE();

  /* PA9 is manual push-pull EN: preload 0, then select output mode. */
  HAL_GPIO_WritePin(DAC_SYNC_GPIO_Port, DAC_SYNC_Pin, GPIO_PIN_SET);
  /* Preload low before selecting output mode: boot default EN = 0. */
  HAL_GPIO_WritePin(EN_GPIO_Port, EN_Pin, GPIO_PIN_RESET);
  GPIO_InitStruct.Pin = EN_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_OUTPUT_PP;
  GPIO_InitStruct.Pull = GPIO_NOPULL;
  GPIO_InitStruct.Speed = GPIO_SPEED_FREQ_LOW;
  HAL_GPIO_Init(EN_GPIO_Port, &GPIO_InitStruct);
  GPIO_InitStruct.Pin = DAC_SYNC_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_OUTPUT_PP;
  HAL_GPIO_Init(DAC_SYNC_GPIO_Port, &GPIO_InitStruct);
  GPIO_InitStruct.Pin = RDY_Pin;
  GPIO_InitStruct.Mode = GPIO_MODE_INPUT;
  HAL_GPIO_Init(RDY_GPIO_Port, &GPIO_InitStruct);

  /* USER CODE BEGIN MX_GPIO_Init_2 */

  /* USER CODE END MX_GPIO_Init_2 */
}

/* USER CODE BEGIN 4 */

/* USER CODE END 4 */

/**
  * @brief  This function is executed in case of error occurrence.
  * @retval None
  */
void Error_Handler(void)
{
  /* USER CODE BEGIN Error_Handler_Debug */
  /* 这里用于时钟/外设初始化等无法继续的错误，关中断后保留现场。
   * 普通 ADC 通信失败走上方的重试分支，不调用此函数。
   */
  /* User can add his own implementation to report the HAL error return state */
  __disable_irq();
  while (1)
  {
  }
  /* USER CODE END Error_Handler_Debug */
}
#ifdef USE_FULL_ASSERT
/**
  * @brief  Reports the name of the source file and the source line number
  *         where the assert_param error has occurred.
  * @param  file: pointer to the source file name
  * @param  line: assert_param error line source number
  * @retval None
  */
void assert_failed(uint8_t *file, uint32_t line)
{
  /* USER CODE BEGIN 6 */
  /* User can add his own implementation to report the file name and line number,
     ex: printf("Wrong parameters value: file %s on line %d\r\n", file, line) */
  /* USER CODE END 6 */
}
#endif /* USE_FULL_ASSERT */
