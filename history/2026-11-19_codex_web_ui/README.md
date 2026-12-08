# Codex 原版网页前端归档

2026-11-19，前端界面重构前封存。

包含重构前 `web/` 目录下的全部网页源码（`web/dist/`）、本地静态服务器（`web/server.mjs`）、测试（`web/tests/`）及预览截图，对应固定三路采样（`AIN0−AIN1` 差分、`AIN2` 分压、`AIN3`）、DAC8560 手动控制、PA9 运放 EN 控制、负载波形发生器与硬件负载扫描页面。

解压 `ADS1115_codex_web_ui.zip` 到独立目录后即可运行；先用 `SHA256.txt` 校验压缩包，再按 `HISTORY_MANIFEST.json` 核对全部 44 个文件。所有清单内文件均已从 ZIP 读回并校验 SHA256 哈希。

启动命令为 `node web/server.mjs`，默认地址 `http://127.0.0.1:8765`。
