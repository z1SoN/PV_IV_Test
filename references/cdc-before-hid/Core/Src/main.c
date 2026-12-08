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
#define ADS1115_EXAMPLE_ADDRESS  ADS1115_ADDRESS_GND
#define ADS1115_EXAMPLE_GAIN     ADS1115_GAIN_4V096
#define ADS1115_EXAMPLE_RATE     ADS1115_RATE_860_SPS
/* USER CODE END PD */

/* Private macro -------------------------------------------------------------*/
/* USER CODE BEGIN PM */

/* USER CODE END PM */

/* Private variables ---------------------------------------------------------*/
I2C_HandleTypeDef hi2c1;

/* USER CODE BEGIN PV */
/* C 声明的基本读法：类型 变量名; 例如 ADS1115_Port 是类型，ads1115_port 是变量。
 * 下面的 static 全局变量只在本 .c 文件内可按名字访问，并在程序运行期间一直存在。
 * “句柄”就是集中保存一个对象有关信息的结构体变量，并非另一种 C 语法。
 */
/* 设备句柄保存 ADC 状态，port 表保存平台操作；它们与 I2C 硬件句柄分工不同。 */
static ADS1115_HandleTypeDef ads1115;
static ADS1115_Port ads1115_port;
/* M1..M4 初始选择 AIN0..AIN3 对地；网页以后可在扫描边界替换这些 MUX。 */
/* Measurement_Config 包含两个成员：mux[4] 数组和 revision 整数。
 * 双层花括号分别初始化它们：mux={4,5,6,7}，revision=0。
 * 数字后的 U 表示无符号整数常量；它不是额外的单位。
 */
Measurement_Config measurement_config = {{4U, 5U, 6U, 7U}, 0U};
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
/* USER CODE BEGIN PFP */

/* USER CODE END PFP */

/* Private user code ---------------------------------------------------------*/
/* USER CODE BEGIN 0 */
/* 阅读路线：网页 CFG -> USB 接收缓冲 -> 主循环更新 measurement_config
 * -> 按位置调用 ADS1115_Read -> raw/voltage -> USB_Telemetry_Send -> 网页保存。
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
  /* 本板外部晶振 8 MHz：8/8*336=336 MHz，/2 得 CPU 168 MHz，
   * /7 得 USB 需要的 48 MHz；时钟正确后再初始化 I2C 和 USB 外设。
   */
  /* USER CODE END SysInit */

  /* Initialize all configured peripherals */
  MX_GPIO_Init();
  MX_I2C1_Init();
  MX_USB_DEVICE_Init();
  /* USER CODE BEGIN 2 */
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

    /* 一轮采样开始前才换配置：避免 M1 用旧接法、M2 用新接法，却上传成同一帧。
     * 命令先在中断中入队，完整解析、回 ACK 和改变测量方式都在主循环做。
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
  RCC_OscInitStruct.PLL.PLLN = 336;
  RCC_OscInitStruct.PLL.PLLP = RCC_PLLP_DIV2;
  RCC_OscInitStruct.PLL.PLLQ = 7;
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
  RCC_ClkInitStruct.APB1CLKDivider = RCC_HCLK_DIV4;
  RCC_ClkInitStruct.APB2CLKDivider = RCC_HCLK_DIV2;

  if (HAL_RCC_ClockConfig(&RCC_ClkInitStruct, FLASH_LATENCY_5) != HAL_OK)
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
static void MX_GPIO_Init(void)
{
  /* USER CODE BEGIN MX_GPIO_Init_1 */

  /* USER CODE END MX_GPIO_Init_1 */

  /* GPIO Ports Clock Enable */
  __HAL_RCC_GPIOH_CLK_ENABLE();
  __HAL_RCC_GPIOA_CLK_ENABLE();
  __HAL_RCC_GPIOB_CLK_ENABLE();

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
