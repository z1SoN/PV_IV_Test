# VS Code 下载与调试

> 当前目标已改为 STM32F411CEU6，8 MHz HSE / 96 MHz CPU / 48 MHz USB。下文标明日期的 F407 烧录记录仅为历史记录，不能作为新板验证结果。见 [F411 移植说明](README_F411_PORT_CN.md)。

## 本板复位接线与本次修正

用户已确认：NRST 只有板上手动复位按键，**没有连接 ST-Link**。因此当前任务与调试配置采用 SWD 软件系统复位，不依赖探针的 NRST 输出。不要将下载任务改回 `mode=UR reset=HWrst` 或 `-hardRst`。

实测旧任务下载和校验都成功，但硬件复位后 CPU 留在 HardFault 状态，USB 未枚举；执行软件系统复位并运行后，应用正常启动，当时的 CDC 固件恢复为 COM8。当前已迁移为 HID，烧录新固件后应识别为 ADS1115 Custom HID，不再出现该 COM 口。

当前只烧录任务使用：

```text
-c port=SWD sn=37FF71064E5734363D971243 mode=NORMAL reset=SWrst freq=1000
-w <工程目录>/build/Debug/ADS1115_TestProject.elf -v -rst -run
```

成功日志包含 `File download complete`、`Download verified successfully`、`Software reset is performed` 和 `Core run`。仅有下载完成不能证明应用已经正常启动。

已写入固件、仅需重新启动时，使用任务 **STM32: 仅复位并运行（不烧录）**。运行前同样先停止当前调试。

本工程使用 `.vscode/launch.json` 中的官方 ST-LINK 调试配置。
当前 `STM32: Build firmware` 任务先执行 `cmake --preset Debug`，再执行 `cmake --build --preset Debug --parallel`。
构建、调试和 ST Build Analyzer 统一使用 `build/Debug/ADS1115_TestProject.elf` 与同目录的 `.map`。
`tools/build_firmware.ps1` 仍保留为独立的旧构建入口，输出 `build/firmware/`，当前 F5 流程不再调用它。
自定义驱动源文件在根目录 `CMakeLists.txt` 中登记。当前 USB 类已切换为 Custom HID，CubeMX 管理的类源文件/包含路径也已同步；以后重新生成时须按 HID 迁移说明核对这些配置。

## 选择入口

**只需烧录、希望完成后窗口任务结束：** 先按 Shift+F5 停止当前调试，释放 ST-Link；然后从“终端 → 运行任务”选择 **STM32: 只烧录并运行**。
该任务会配置并构建 CMake Debug、调用官方 STM32CubeProgrammer 下载、校验并复位；成功后退出，不保持 GDB 调试连接。
`File download complete`、`Download verified successfully` 是下载与校验完成标志；“继续”按钮仅恢复 CPU 执行，不重新下载固件。

在 VS Code 左侧“运行和调试”（Ctrl+Shift+D）的下拉框中选择：

- **STM32: 下载并运行（USB测试）**：编译、下载后直接运行，不自动停在 main。USB 测试优先选这个。
- **STM32: 下载并调试（停在 main）**：编译、下载、校验、软件复位后停在 main，按 F5 继续。
- 需要调试时可先用 F9 设置断点，再启动；调试会话完全建立后，“继续”按钮或 F5 才用于继续运行。

当前配置明确关闭 Live Watch。断点、单步、暂停后的变量查看仍可使用。
当前配置指定 ST-Link 序列号 `37FF71064E5734363D971243`；更换探针时修改 `serverSerialNumber`。
两个配置均设置 `serverReset: "Software system reset"`，并通过 `preRunCommands: ["monitor reset"]` 在写入后再次复位，由适配器继续运行。已开启 `serverVerify`，关闭增量下载、RTOS、semihosting，SWD 频率设为 1000 kHz，退出时自动结束该会话的 GDB Server。
`quickReset` 也已分别指定为复位并运行、复位停在 main，避免空入口生成错误断点。

本例程序持续循环采样，因此调试面板显示“正在运行”不会自行结束；只烧录需求应使用任务入口。

## 从旧的失败会话恢复

1. 关闭报错弹窗。
2. 按 Shift+F5 停止现有调试；多个调试会话要逐一停止。
3. 在下拉框中选择“STM32: 下载并运行（USB测试）”。
4. 按一次 F5，等待编译、下载和调试初始化完成。

若仍提示 Server 已运行，先在命令面板执行 `Developer: Reload Window`，让扩展重新加载，再启动一次。
不要同时手动运行 ST-LINK GDB Server，也不要从另一个窗口重复启动相同探针的调试。
`stlinkserver.exe` 是探针共享服务，不等同于正在占用 61234/61235 的 `ST-LINK_gdbserver.exe`，不要仅凭它存在就结束它。
下载失败、编译失败或 Live Watch 启动失败后，F5 可能尝试重新启动会话，不能仅凭日志出现 main 临时断点认定“继续”已可用。

## 本次修复

- ST 调试扩展 1.5.0 的 Live Watch 默认开启；已显式设置 `liveWatch.enabled=false`，跳过出错的第二个 GDB 客户端启动阶段。
- 编译任务改为本项目 CMake Debug 构建，ELF 明确指向 `build/Debug/ADS1115_TestProject.elf`，与构建分析器路径一致。
- CubeMX 重新生成后出现两份 `OTG_FS_IRQHandler`；已只保留生成版及其 `hpcd_USB_OTG_FS` 句柄。
- 在生成版 CDC 的 USER CODE 区恢复 DTR/线编码处理、空指针检查和持久发送缓冲，避免未枚举时访问空类句柄或异步发送栈内存。
- GCC 启动文件移入 `tools/gcc/`，避免 CubeMX 清理 Drivers 模板时使构建脚本失效。

修改前的配置和相关源文件位于 `build/vscode-config-before-fix-20261027/`。
已用与当前 VS Code task 相同的 CMake Debug 预设命令完成完整编译和链接，并确认 ELF、MAP 与编译数据库均在 `build/Debug/`。
路径统一前的配置另保存在 `build/config-before-cmake-unification-20261027/`。
## 2026-10-27 实机验证

- 修正后的 CLI 下载、逐字节校验、软件复位及运行均成功。
- 独立读回 26156 字节 Flash 范围；全部 7 个需下载段、共 26148 字节与 ELF 逐字节一致。其余 8 字节是对齐空隙，不属于需下载数据。
- 使用官方 GDB Server/GDB 实际下载并校验，能够命中 main，再继续到 `USB_Telemetry_Send`。
- 当时采样状态为 `ADS1115_OK`、有效位 `0x0F`、完整扫描计数为 1；VTOR 为 `0x08000000`、CFSR 为 0；USB 枚举为 COM8。

ELF 包含调试符号，文件大小不等于 Flash 中的程序大小；本例约需 25.5 KiB，无需把整片 1 MiB Flash 全部写满。

修正前配置、诊断日志和读回结果位于 `build/flash-check/`。验证使用 CLI/GDB 命令链，未自动点击 VS Code 按钮。

官方参考：[ST 调试与运行说明](https://dev.st.com/stm32cube-docs/stm32cubeide-vscode/latest/en/docs/markup/development/debug.html)。参数名另与本机 ST 调试扩展 1.5.0 的配置定义核对。
