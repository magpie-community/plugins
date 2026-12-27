# magpie-plugin-Pirten-compact

为 Pirten 的 GPT-6.3 Astra 提供 Responses 上下文交接，并附带 T3 Code 本地转发入口。其他模型和已有供应商配置保持原样。

## 在 Magpie 里使用

需要 Magpie 和 Python 3.10+。Windows 默认寻找 `python`，其他系统寻找 `python3`。找不到时，在 Magpie 插件设置中把 `python` 设为解释器的完整路径。

```sh
magpie plugin add github:wtz44/magpie-plugin-Pirten-compact
magpie plugin login pirten-compact
```

用 Pirten API key 登录，在 Magpie 的 Agent 页面为 Codex 选择 **`pirten-compact/gpt-6.3-astra`**。同一个 `pirten-compact` 供应商可添加多个 Pirten 账号，由 Magpie 负责选择线路和故障切换。插件不会接管原有 `pirten` 供应商。若要让一个 Magpie 路由组统一选线，请将压缩线路添加到该组，直接指向原供应商的线路仍按原行为运行。

## 让 T3 Code 使用同一条线路

安装并登录上述 Magpie 插件。在 Magpie 中新建一个仅允许 `pirten-compact/gpt-6.3-astra` 的网关 key。下载此仓库或解包发行文件，然后在项目目录运行以下命令。

```sh
python runtime/bridge.py --relay
```

Linux/macOS 可将命令中的 `python` 换为 `python3`。命令会用隐藏输入提示分别输入 T3 本地 API key 和刚建的 Magpie 网关 key。无人值守运行时可由自己的凭据管理器注入 `PIRTEN_COMPACT_T3_KEY` 与 `PIRTEN_COMPACT_T3_MAGPIE_KEY`。两者需要不同。插件随 Magpie 请求启动，T3 转发进程需手动启动。

| T3 Code / Codex Free 实例的设置 | 值 |
| --- | --- |
| OpenAI Responses base URL | `http://127.0.0.1:18742/codex/v1` |
| API key | 启动 T3 转发时使用的本地 API key |
| 模型 | `pirten/gpt-6.3-astra` |
| 续聊方式 | 客户端在 `input` 回放历史 |

默认 Magpie 网关端口为 `3425`。可用 `--gateway-port` 和 `--port` 分别修改 Magpie 和转发监听端口。此入口仅监听本机，兼容 `/codex/v1/models` 和 `/codex/v1/responses`，与既有 `18741` 转发服务独立。它不会改写 T3 Code 配置，也不会提供原转发器的其他模型。

## 触发条件和数据范围

- 采用已有 Pirten 适配器的 872,000 token 窗口配置。输入达到窗口的 **95%（828,400 token）**，或当前上游分段已收到 **78 次成功响应**时，下一次请求使用新的上游会话 ID。78 次留出了距 100 轮上限的余量，有工具调用时一次用户消息可能产生多次模型请求。
- 原客户端会话保持原样。上游收到历史交接、客户端指令、工具定义及最近的原始消息。完整的调用和输出尽量成对保留。明确的上下文或轮数拒绝，若尚未向客户端发送任何回复，可以在新分段再尝试一次。其他错误交给 Magpie 处理。
- 默认用本地摘录交接。若愿意将历史摘录交给 KEY RUO，可向 **Magpie 插件宿主**注入 `PIRTEN_COMPACT_KEYRUO_KEY`，重启插件宿主后生效。模型摘要只会请求 `https://api.keyruo.com/v1/responses` 上的 `gpt-6.3-astra`，不带 Codex 系统提示词、工具定义、Pirten key 或 Magpie key。摘录含任务和工具输出片段，过滤规则无法识别所有敏感信息。请仅对允许共享给 KEY RUO 的会话启用。KEY RUO 不可用时仍使用本地摘录。
- 计量默认结合上游已报告的使用量和本地估算。可选的 `tiktoken` 与本地 `o200k_base` 词表可提高估算精度。运行时不下载词表。`PIRTEN_COMPACT_ENCODING_DIR` 可指向预先准备的词表目录。
- 历史和会话状态仅保留在插件进程内存中，重启后按客户端回放重建计数。请求应提供稳定的会话 ID 或 `prompt_cache_key`。只有 `previous_response_id` 或 `conversation` 的服务端续聊无法安全交接。本地不会读取 Magpie 或 T3 的账号文件及历史记录。

首版未运行 Pirten、KEY RUO 或 T3 Code 的端到端在线测试。安装方式见 [Magpie 插件文档](https://usemagpie.ai/docs/plugins)。
