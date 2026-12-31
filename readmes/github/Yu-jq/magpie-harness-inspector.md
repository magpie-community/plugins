# 模型请求检查器 · Magpie

调试 Agent 时，可以在 Magpie 里查看 Harness 发出的 HTTP 请求头、系统指令、消息、工具定义和工具结果。选择同一会话的两次请求，还可以对比上下文和请求头的变化。

## 安装

在 Magpie 的「插件 → 发现 → 非官方插件 · GitHub」里搜索 **模型请求检查器** 或 `magpie-harness-inspector`。也可以直接从 GitHub 安装。

```sh
magpie plugin add github:Yu-jq/magpie-harness-inspector
```

## 手动接入目标 Agent

1. 在 Magpie 中配置好可用模型，从侧栏打开「模型请求检查器」，等待本地入口就绪。
2. 记下目标 Agent 原来的 Base URL，在该 Agent 中手动填写下表里的地址。模型名和鉴权方式沿用本机 Magpie 网关的接入配置。
3. 点击「开始录制」，用这个 Agent 发送一条模型请求。在时间线中选择这条记录，查看请求头、正文和响应。
4. 点击「暂停录制」后，入口继续转发请求。结束调试时，在 Agent 中恢复原来的 Base URL。

| 客户端 | Base URL |
| --- | --- |
| OpenAI 兼容客户端，自动追加 `/chat/completions` 或 `/responses` | `http://127.0.0.1:34962/v1` |
| Anthropic 兼容客户端，自动追加 `/v1/messages` | `http://127.0.0.1:34962` |

插件仅处理发往本机 `127.0.0.1:34962` 的请求，再转发给本机 Magpie 网关。其他 Agent 直连网关的请求绕过检查器。录制默认关闭，每次启动插件服务后需要重新开启。

## 查看与重放

- **请求头** 保留进入检查器时的字段大小写和重复项。网关转给模型提供商时可能改写部分字段。
- **正文与响应** 支持 Chat Completions、Responses、Anthropic Messages 的 HTTP JSON 请求和 SSE 流式响应。当前版本仅支持 HTTP 传输，请在客户端选择 HTTP 模式。
- **上下文与对比** 展示各部分的 Token 估算、系统指令变化、工具调用及其结果。
- **重放** 可以修改正文和自定义请求头。确认发送会通过 Magpie 发起一次新的模型请求，可能产生费用。重放使用本地调试身份。

## 本地数据

记录保存在本机 SQLite 数据库中，存储目录见「设置」。鉴权、Cookie、API Key 等字段默认遮盖，也可以在设置中添加需要遮盖的字段名。提示词、代码和工具结果可能包含私密内容，分享前请检查。

请求和响应的正文各有 16 MiB 的保存上限。超限或解析失败时，记录会显示省略原因。插件按约 14 天和 512 MiB 的目标定期清理，也可以手动删除记录。

## 代码来源

协议适配和服务启动逻辑参考并使用了 [D-message](https://github.com/DeePunk42/D-message) 的代码。上下文解析和差异比较使用了 [Context Inspector](https://github.com/CHZarles/magpie-context-inspector) 的代码。相关许可和第三方声明见 [licenses](./licenses)。
