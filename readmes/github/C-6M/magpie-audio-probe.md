# Magpie Audio Probe · 音频真伪检测

一个用于 [Magpie](https://github.com/magpie-ai) 的本地页面插件，通过**免工具原生音频输入**检测中转站、订阅账号或自定义供应商是否真正支持 `gpt-6.3-astra` 原生音频理解，快速识别**静默降级、网关剥离音频、以及混池掺假**。

> A Magpie page plugin that tests whether configured providers and accounts truly understand native `input_audio` over `/v1/responses` with zero tool calls—making it easy to spot `gpt-6.3-astra` downgrades, stripped audio payloads, and mixed account pools.

## 核心特性 / Features

- **动态语音防盲猜、日常语义防拒答**：每次检测本地实时合成全新的 8kHz WAV 短语音，提供 3 种听写模式（全程不含「验证码 / CAPTCHA」敏感词，避免触发安全拒答）：
  - **颜色 + 动物 + 水果短句（默认）**：例如 `"An amber turtle brought a fresh coconut to the park."`
  - **随机三词听写**：从动物 / 水果 / 日常物品词库随机抽词
  - **日常数字朗读**：纯笔记口吻朗读 3 个随机两位数
- **零工具原生直传**：通过 Magpie 本地网关 `/v1/responses` 直接发送 `type: "input_audio"`（`audio_url: "data:audio/wav;base64,..."` + `format: { type: "audio/wav" }`），不挂载任何工具，并附带官方 Codex 客户端请求头避免中转站误拦 403。
- **多账号 & 多 Key 自动拆分**：自动读取 Magpie `/v1/magpie/accounts`，将同一供应商下的多个订阅账号（如多个 ChatGPT Team / ProLite 号）或多把 API Key 拆成独立卡片，并通过 `X-Magpie-Account` 定向路由测试；同时保留停用账号并标注 `已停用`（一键全选自动跳过，支持手动单测恢复状态）。
- **多选并发批量检测 + 试听回放**：支持搜索筛选、全选 6.3a、反选、1/3/5 路并发检测、随时停止，结果表内可直接播放当次合成的原音频并一键单条重测（方便查混池）。
- **自动回显状态 + 持久化备注**：每张卡片自动展示最近一次检测结论徽章（`✓ 真6.3a` / `✗ 无音频` / `! 异常`），支持页内弹窗为任意账号添加持久化自定义备注。
- **安全边界**：服务仅监听 `127.0.0.1:3498`，所有请求均走 Magpie 本地网关，**永不读取或明文存储任何供应商 API Key / OAuth 令牌**。

## 安装 / Install

在终端运行：

```bash
magpie plugin add github:C-6M/magpie-audio-probe
```

或在 Magpie 桌面端的 **插件 → 添加插件** 中填入：

```text
github:C-6M/magpie-audio-probe
```

安装完成后，在 Magpie 左侧边栏点击 **「音频真伪检测」**（或在任意供应商菜单点击 **「音频真伪检测」**）即可使用。

## 配置项 / Options

可在 Magpie 插件选项中修改本地监听端口（默认 `3498`）：

```json
{
  "port": 3498
}
```

## 运行环境 / Requirements

- **Magpie**（本地网关默认监听 `127.0.0.1:3425`，支持从 `gateway.json` 自动读取自定义地址）
- **本地语音合成**：
  - **Windows**：零依赖，直接调用系统内置 `System.Speech`（支持英文 Zira / 中文 Huihui）
  - **macOS**：调用系统内置 `say` 命令（WAV 输出）
  - **Linux**：支持 `espeak-ng` 或 `espeak`

## License

MIT
