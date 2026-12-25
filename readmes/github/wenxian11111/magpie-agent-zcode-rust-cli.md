# magpie-agent-zcode-rust-cli

Magpie (喜鹊) Agent 插件：为独立版 **ZCode Rust CLI**（`@mbearo/zcode`）提供一键模型切换，直接将默认模型路由到 Magpie 本地网关。

A [Magpie](https://usemagpie.ai) agent plugin that lets you switch the default model of the standalone **ZCode Rust CLI** (`@mbearo/zcode`) directly from Magpie.

## 功能 / Features

- 在 Magpie 的 **Agents** 页面和 CLI 中新增 **`ZCode Rust CLI`**（ID：`zcode-rust-cli`）
- 切换模型时仅更新 `~/.zcode/v2/provider_config.json` 中的 `config.defaultModelSelection`（设置 `providerId: "magpie"` 与对应的 `modelId`），完整保留其余配置与推理强度选项
- 支持所有通过 Magpie 网关暴露的模型与路由组（`auto/*`、订阅、自定义供应商等）
- 零外部依赖，运行在 Magpie 内置 `moejs` 沙箱中

## 前置条件 / Prerequisites

1. 已安装独立版 ZCode Rust CLI：`npm install -g @mbearo/zcode`
2. 在 Magpie 中已连接内置的 `ZCode` Provider（以便 `~/.zcode/v2/config.json` 与 `provider_config.json` 中已注册 `magpie` 网关）

## 安装 / Install

在 Magpie 插件中心搜索 **ZCode Rust CLI** 安装，或运行命令：

```bash
magpie plugin add github:wenxian11111/magpie-agent-zcode-rust-cli
```

## 使用 / Usage

- 在 Magpie 桌面端的 **Agents** 页面选择 **ZCode Rust CLI** 并切换任意模型；
- 或使用 CLI：

```bash
magpie zcode-rust-cli auto/deepseek-flash
magpie zcode-rust-cli codex/gpt-6.3-astra
```

切换后，新启动的 `zcode` 会话即自动使用新模型。

## License

MIT
