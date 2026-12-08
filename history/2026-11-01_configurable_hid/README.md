# 可配置四测量位置历史包

2026-11-01，固定三路版本修改前封存。

包含当时的固件完整源码、驱动、中间件、CMake/IAR 工程、网页上位机、测试、说明，以及 Debug/Release/备用 GCC 的 ELF/HEX/BIN/MAP 和最近 ADS1115 检查记录。

当前芯片 STM32F411CEU6，8 MHz HSE / 96 MHz CPU，ADS1115 地址 0x49。历史版默认 AIN0～AIN3 四路单端，网页可配置四个测量位置。

解压 ZIP 到独立目录即可查看和构建历史工程；用包内对应固件和网页配套使用。先用 SHA256.txt 检查 ZIP，再按 HISTORY_MANIFEST.json 核对文件。所有清单内文件均已从 ZIP 读回并校验哈希。

网页程序位于 web/，启动命令为 node web/server.mjs；默认地址 http://127.0.0.1:8765。浏览器 IndexedDB 的采集记录由浏览器管理，不属于这份源码与固件包。
