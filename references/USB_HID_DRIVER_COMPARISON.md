# USB HID 官方例程对照入口

这组文件与 `ti-ads1115-official` / `ADS1115_DRIVER_COMPARISON.md` 的学习资料分开保存。

- [ST 官方原版目录](st-customhid-official/)：完整 CustomHID_Standalone 应用目录、CustomHID 类文件、许可证和下载清单，原文件没有加注释或改字节。
- [原版 ZIP](ST_CUSTOMHID_OFFICIAL_94cae6e8.zip)：固定 STM32CubeF4 v1.28.3，提交 `94cae6e83f00e276a11957e7833c01ac3d0bd7af`。
- [中文对照索引](st-customhid-review/README_CN.md)：原版与迁移版的对应文件、阅读顺序。
- [类驱动补丁](st-customhid-review/st-class.patch)：初始化、长度校验、发送失败处理的实际差异。
- [接口迁移补丁](st-customhid-review/st-interface.patch)：LED/板载 ADC 示例到 ADS1115 接口的实际差异。
- [迁移源码快照](st-customhid-review/migration-snapshot/)：独立副本，可与主项目或官方原版并排打开。
- [中文初学者讲解](../README_USB_HID_CN.md)：从原始码到报告字节、队列、完成中断、网页读数、命令与 ACK。
- [最小网页例程](../examples/hid-webhid/README_CN.md)：独立运行，只看通信，不含图表/数据库。
- [修改前 CDC 备份](cdc-before-hid/README_SNAPSHOT_CN.md)：原代码、原网页、原说明和旧 COM 测试脚本。
- [验证范围](st-customhid-review/VALIDATION.md)：区分软件测试与真实硬件验证。

当前工程替换的是 USB CDC → HID 以及 Web Serial → WebHID；ADS1115 的 I²C 核心与 STM32 适配层没有修改。采样上传改为 64 字节二进制报告，CFG/GET/ACK 保留文本内容并装入固定 HID 信封。

校验：项目根目录运行 `python tools/verify_hid_reference.py`。有意更新迁移副本时加 `--refresh`；它不会改写官方原文件。
