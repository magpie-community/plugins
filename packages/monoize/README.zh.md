# Monoize 的 Magpie 供应商插件

[English](README.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md)

Monoize 是用 Rust 编写的 AI API 网关。
它在 OpenAI Responses、Chat Completions、Anthropic Messages 和 Gemini GenerateContent 之间转换协议。
它将一个逻辑模型路由到多个上游 Channel，并在同一进程内提供管理控制台。

本插件是第三方适配器，用于将一个或多个 Monoize 实例接入 [Magpie](https://usemagpie.ai/)。
每个账号使用一个 Monoize 地址和 API Key。
Magpie 使用 OpenCode v1 供应商格式和密码输入类型。
插件也包含适用于 OpenCode 2 的适配器。

## 安装和登录

在社区包可用之前，请添加本插件目录的绝对路径：

```bash
magpie plugin add /absolute/path/to/plugin-directory
```

社区接收并分发插件后，可按包名安装，或在 Magpie 的插件页面搜索 `Monoize`：

```bash
magpie plugin add @magpie-community/opencode-monoize-auth
```

登录并刷新供应商：

```bash
magpie plugin login monoize
magpie provider refresh monoize
```

使用本地文件夹时，请保留该目录：Magpie 会直接加载它。
按提示输入 Monoize 地址和 API Key。
例如，使用 `http://localhost:8080` 或 `https://monoize.example.com/v1`。
地址可以包含部署子路径。
保存账号前，插件会通过 `GET /v1/models` 验证密钥。
Magpie 将密钥保存在自己的插件认证存储中。
在应用中登录后，请在 Monoize 供应商页面选择「获取模型」。
OpenCode 2 会先保存密钥，再发现模型；登录时不会验证密钥。
其终端界面可能会在输入时显示密钥。

重复登录可添加其他密钥或实例。
添加账号后，请刷新供应商的模型列表。
所有账号共享 `monoize` 供应商的模型池。
Magpie 将模型请求路由到列出该模型 ID 的账号。
请确保不同实例中相同 ID 的模型可以互换。
否则，请在 Magpie 中为每个账号选择合适的模型。

## 模型和请求

插件列出每个密钥有权访问的模型。
如果 `GET /v1beta/models` 提供输入和输出限制，插件也会读取这些限制。
`claude-*` 默认使用 Messages，GPT-5、GPT-6、`o` 系列和 Codex 使用 Responses。
其他模型 ID 默认使用 Chat Completions。
插件也根据模型 ID 推断初始推理设置，因此自定义别名可能需要在 Magpie 中调整。

插件向 Magpie 声明 Chat Completions、Responses 和 Messages 协议。
Magpie 会先将 Gemini 客户端请求转换为声明的协议，再转发给 Monoize。
Magpie 可以透传使用声明协议的受支持客户端请求。
Monoize 仍会应用已配置的路由、转换和模型限制。
模型列表可能包含不支持对话的模型。
请只选择适合客户端和任务的模型。

## 余额和限制

Magpie 可以在账号视图和 `magpie quota` 中显示钱包余额。
如果 API Key 启用了子账户，显示子账户余额；否则显示密钥所有者的余额。
无限余额显示为 `Unlimited`。
余额仅供参考，归零时不会停用账号。
有效套餐或免费模型仍可能允许请求。
API Key 余额端点不提供套餐用量，因此插件不会显示套餐额度窗口。
请在 Monoize 控制台查看套餐用量和实际计费。
