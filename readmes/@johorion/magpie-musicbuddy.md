# magpie-musicbuddy

MusicBuddy（腾讯音乐人 AI 音乐创作平台）的 magpie provider 插件。

## 安装

```bash
magpie plugin add github:Johorion/magpie-musicbuddy
```

## 使用

- 浏览器登录只取令牌，运行期纯 HTTP。聊天走 AG-UI SSE；音乐生成走 `/v1/audio/speech`；支持额度卡片、邀请选项、每日登录奖励与导出账号动作。
- 请求带 `tools` 或工具历史时默认走提示词工具桥接：工具清单写进第一条用户消息的 `<client_tools>` 块，发往上游的 `tools` 仍为空数组；模型正文里的 `<client_tool_call>` 解析成标准 OpenAI `tool_calls`，工具历史改写为 `<client_tool_result>` 文本。这是提示词模拟，不是上游原生执行客户端工具。
- 工具清单提示词预算 48,000 字符，只桥接放得下的工具，避免宿主超大工具清单触发上游 `invalid_body`；桥接请求跳过人格清洗。可通过 `toolBridge:false` 内部开关关闭。
- 流开头零产出 `RUN_ERROR code=safety_revoke` 时，用同一 thread、新 runId 重试一次；已经产出正文后的拦截不重试。连续拦截返回 `400 audit_blocked`。
- 上游非 2xx、业务错误、流内错误与流式错误帧带发往上游的 raw model id：响应头 `x-magpie-error-model`、`error.model`，错误消息带 `model_id=…`。
- 长 system 提示词裁剪、整段误判音乐内容不拦截、上游 501 / `invalid_body` 换新会话重试。

## 模型与计费

- 7 个对话模型 + 3 个语音/音乐模型；按积分计费。
- 公开 id 与上游 raw id 分离：`ds-v4.1-flash-official` → `deepseek-v4.1-flash-1214`，`tokenhub-kimi-k3.1-pro` → `kimi-k3.1-pro`，`tokenhub-glm-5.3-flash-conversation` → `glm-5.3-flash`；旧 raw id 仍可请求。发往上游统一映射回 raw id，响应回显统一为公开 id。
- 未知新模型自动去掉 `tokenhub-` 前缀与 `-conversation` 后缀，并从实时目录记住 raw id。显示名包含公开 id 的字母数字指纹。
- 文本/歌词模型：`limit.context = 1_000_000`（上游实测 1,048,576，展示按标准归一），`limit.output = 32_768`；声明 `reasoning: true`、`toolcall/tool_call: true`。音频/音乐模型保持只输出音频、`toolcall: false`，`mureka` 仍标 `300 积分/首`。
- 远程目录拉取失败时回落内置 10 条并设置宿主回退标记。

## 已知限制

- 上游不执行客户端原生工具；工具桥接依赖模型遵守 `<client_tool_call>` 文本约定，预算外的工具不桥接，不是原生工具执行。
- MV/视频接口未接；其他限制见 `docs/protocol.md`。

## 许可

MIT
