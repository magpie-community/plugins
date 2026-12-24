<p align="center">
  <img src="./icon.svg" alt="Magpie QwenWork" width="88" height="88" />
</p>

<h1 align="center">Magpie QwenWork</h1>

<p align="center">
  在 Magpie 和 OpenCode 中使用千问办公（QwenWork）的模型。
</p>

<p align="center">
  国内版 · 国际版 · 企业 VPC<br/>
  Windows · macOS · Linux
</p>

---

## 项目介绍

Magpie QwenWork 是一款面向 AI 编程与日常工作流的模型接入插件。安装后，使用自己的千问办公账号登录，即可在支持的客户端中选择模型、发起对话、执行工具调用。

项目专注于保持请求内容的完整性，让模型收到调用方实际发送的消息、系统提示词、工具定义与采样参数，适用于日常使用、Agent 开发以及需要可重复结果的模型评测。

## 核心功能

- **多站点接入**：支持国内公有云、企业专属网关与国际站。
- **请求体透传**：保留原始 `messages`、`system`、`tools`、`temperature`、`top_p`、`stop`、`response_format` 等字段，插件不主动改写请求体或插入额外系统提示词。
- **动态模型列表**：登录后按账号可用的模型目录加载模型及其能力。
- **多协议支持**：根据模型格式使用 Chat Completions、Messages 或 Responses 接口，支持流式返回。
- **便捷登录**：支持复用本人已有的本机登录态、浏览器设备授权和企业域名登录。
- **登录态维护**：支持凭据自动刷新，以及 Magpie 宿主提供的使用量查询能力。

## 快速开始

> 使用前，请准备已安装的 [Magpie](https://github.com/yetone/magpie) 或 [OpenCode](https://opencode.ai) 客户端，以及拥有相应模型使用权限的 QwenWork 账号。

### Magpie

从源码安装：

```bash
git clone https://github.com/xiao-hans/magpie-qwenwork.git
magpie plugin add ./magpie-qwenwork
```

npm 包名为 `magpie-qwen`，也可直接通过 npm 安装：

```bash
magpie plugin add magpie-qwen
```

安装完成后，按所使用的站点登录：

```bash
# 国内版（公有云）
magpie plugin login qwenwork

# 企业版（VPC / 专属域名）
magpie plugin login qwenwork-enterprise

# 国际版
magpie plugin login qwenwork-intl
```

登录成功后，在客户端的模型列表中选择所需模型即可使用。

### OpenCode

本项目提供 OpenCode 1.x 和 2.x 的插件入口。

- **2.x**：可通过 GitHub 安装插件包，参见 [插件安装文档](https://opencode.ai/docs/plugins/)。

  ```bash
  opencode plugin add github:xiao-hans/magpie-qwenwork
  ```

- **1.x**：可将 `magpie-qwen` 加入 `opencode.json` 的 `plugin` 数组，参见 [1.x 插件文档](https://opencode.ai/v1/docs/plugins/)。

  ```json
  {
    "plugin": ["magpie-qwen"]
  }
  ```

在宿主的账号连接界面中选择对应站点，完成登录，再使用可用模型。

## 支持的站点

| 站点 | Provider ID |
| :--- | :--- |
| 国内版（公有云） | `qwenwork` |
| 企业版（企业 VPC / 专属域名） | `qwenwork-enterprise` |
| 国际版（qwenwork.ai） | `qwenwork-intl` |

登录时可选择以下方式：

| 登录方式 | 适用场景 |
| :--- | :--- |
| 复用本机登录态 | 本机已经登录可用的 QwenWork 账号 |
| 浏览器设备授权 | 首次使用或需要重新登录 |
| 企业专属域名 | 使用企业 VPC 或专属部署 |

本机桌面登录态的自动读取受平台及凭据格式限制。Windows 支持相应桌面凭据读取；macOS 和 Linux 可优先使用浏览器设备授权。

## 开发与测试

```bash
git clone https://github.com/xiao-hans/magpie-qwenwork.git
cd magpie-qwenwork
bun install
bun test
```

| 模块 | 职责 |
| :--- | :--- |
| `index.mjs` | Provider 注册与宿主插件逻辑 |
| `opencode.mjs` / `opencode2.mjs` | 客户端入口及版本适配 |
| `lib/auth.mjs` | 登录、凭据刷新与账号信息 |
| `lib/models.mjs` | 模型目录与协议配置 |
| `lib/passthrough.mjs` | 请求透传、会话及错误处理 |

## 使用说明

- 本项目为非官方开源插件。请仅使用自己的账号或已获授权的企业账号，并遵守服务条款。
- 实际可用模型、额度与结构化输出等能力取决于账号权限、上游服务和宿主支持。
- 请求体透传不代表上游一定执行所有参数；插件不会伪造模型不支持的能力。
- 项目依赖 QwenWork 网关接口，上游接口调整可能需要同步更新。请勿公开账号凭据或包含敏感信息的日志。

遇到问题时，欢迎在 [Issues](https://github.com/xiao-hans/magpie-qwenwork/issues) 提交环境信息、客户端版本及脱敏后的错误描述。

## License

[MIT License](./LICENSE)。第三方依赖及相关版权说明见 LICENSE 文件。
