# HappyWan · 音视频参考（临时）

这是 MiniMax Design 的独立自定义视频模型示例。它直连百炼北京区 Token Plan，使用[原生视频生成接口](https://help.aliyun.com/zh/model-studio/happywan-video-generation-api-reference)的 `input.media` 发送混合参考。插件不会自动安装或同步此示例。原有 Magpie HappyWan 入口可继续用于首尾帧。

## 配置

1. 在 Design 中单独配置自定义供应商，基础地址填 `https://token-plan.cn-beijing.maas.aliyuncs.com`。为 `Authorization` 请求头设置 `Bearer ` 前缀（末尾有一个空格），在保密字段填写 Token Plan 密钥。轮换密钥时需单独更新。
2. 添加视频模型，上游模型填 `happywan`，使用本目录的 `spec.json` 和 `adapter.js` 作为模型自己的规格和适配器。每次输出 1 条，轮询间隔 5 秒，超时 60 分钟。
3. 混合参考选择 `reference`，按各类型顺序用“图1”“视频1”“音频1”引用。`edit` 和 `extend` 只放一段视频，比例选自动，编辑时长也选自动。

提交会消耗百炼额度。视频和超过 20 MiB 的图片会上传到 Design 云端，百炼需能读取返回的链接。其余图片和音频以 Base64 直接发给百炼。

Design 4.0.22 的上传器限制单视频最大 100 MiB。音视频每段 2 到 45 秒，每类累计最多 45 秒。适配器无法读取媒体内部的时长、帧率和编码，请在提交前核对。

在 `packages/minimax-design` 目录运行 `node --test happywan-token-plan.test.mjs` 可离线验证请求和响应。测试不会上传文件或生成视频。
