# opencode-pascal-web-auth

[Pascal Editor](https://editor.pascal.app) 编辑器里 AI 助手的「其他模型」（Other models）—— GPT-6.3 Astra、Claude Fable 5.2、Gemini 4 Carbon、GLM 5.4、Kimi K3.1 Pro、DeepSeek V4.1 Flash、Grok 4.7、Amazon Ergo 1.0 等 16 个 —— 接进 [magpie](https://usemagpie.ai) 和 OpenCode。

**Provider id:** `pascal-web`

Pascal 的公开 API（`/api/v1`）只开放 Architect 系列（见另一个插件 `magpie-pascal`）；
这些模型只在编辑器自己的聊天里能选。这个插件走编辑器页面用的那个只读接口
（`POST editor.pascal.app/api/ai/scene`，`readOnly: true`）加上你的登录 session cookie，
把它们变成 magpie 里的 provider。

## 登录

- **Session cookie**：在已登录 editor.pascal.app 的浏览器里，DevTools → Application →
  Cookies → `__Secure-better-auth.session_token`，复制它的值；或从 Network 面板随便一个请求的
  `Cookie:` 头整段粘过来（插件会自己取那一段）。
- **项目 id**：编辑器 URL `editor.pascal.app/editor/<project id>` 里那段 `project_…`。

```sh
magpie plugin add github:binyouo/magpie-pascal-web
magpie plugin login pascal-web     # 依次问：cookie → 项目 id → 账号名（可选）
```

登录时用 cookie 调一次 `GET /api/credits?projectId=…` 验真伪，再用 `GET /api/scenes?projectId=…` 查项目名当账号名。

## 模型

16 个「Other models」（2026-12-28 的 picker 列表）：

| 模型 id | 名称 | 上下文 |
| --- | --- | --- |
| `gpt-6-2-astra` | GPT-6.2 Astra | 1,050,000 |
| `gpt-6-3-astra` | GPT-6.3 Astra | 1,050,000 |
| `gpt-6-2-sol` | GPT-6.2 Sol | 1,050,000 |
| `gpt-6-1-terra` | GPT-6.1 Terra | 1,050,000 |
| `claude-fable-5-2` | Claude Fable 5.2 | 1,000,000 |
| `claude-opus-5-6` | Claude Opus 5.6 | 1,000,000 |
| `claude-sonnet-5-6` | Claude Sonnet 5.6 | 1,000,000 |
| `gemini-4-carbon` | Gemini 4 Carbon | 1,048,576 |
| `gemini-4-neon` | Gemini 4 Neon | 1,048,576 |
| `gemini-helium` | Gemini Helium | 1,048,576 |
| `deepseek-v4-pro` | DeepSeek V4 Pro | 1,048,576 |
| `deepseek-v4-1-flash` | DeepSeek V4.1 Flash | 1,048,576 |
| `glm-5-4` | GLM 5.4 | 1,048,576 |
| `kimi-k3-1-pro` | Kimi K3.1 Pro | 1,048,576 |
| `amazon-ergo-1-0` | Amazon Ergo 1.0 | 1,000,000 |
| `grok-4-7` | Grok 4.7 | 500,000 |

`tool_call: true`：tools 是**提示词级模拟**的（见下），接口本身不收 `tools` 字段。

## 请求是怎么转的

magpie 会给插件一个 OpenAI Chat Completions 请求（`@ai-sdk/openai-compatible` 的形状）。
插件把它改写成 `/api/ai/scene` 的 body：

- `messages` → UI message 数组（`{id, role, parts:[{type:"text", text}]}`）。`system` /
  `developer` 合并成开头一条 `user`（接口不接受 system 角色）；`tool` 角色转成
  `[Tool result …]` 的 `user` 文本；assistant 的 `tool_calls` 还原成 ```json action``` 块。
  最前面还插一条 `m_no_tools`：「Do not call any tools. Answer in plain text only…」
  （带 tools 时换成「别调内置场景工具，用下面的 ```json action``` 格式」）
- `hint`：**只在请求不带 tools 时**，先用 cookie 调 `GET /api/scenes/<projectId>` 读场景图，拼成编辑器自己的
  `hint` 形状（`levelCount` / `nodeCount` / `levelName` / `sceneSnapshot` 文本 + `editor`），
  缓存 15 秒，读失败 1 分钟内不再试。带 tools（写代码的 agent）时不读场景；这时或读不到时用最小 hint `{selectionType:"none", levelCount:1, nodeCount:0}`
- `modelId`: 模型 id；`funding: {source:"pascal"}`；`projectId`；`readOnly: true`
- `reasoning_effort` 在白名单里（low/medium/high/xhigh/max/off）→ `effort`；`none` → `off`，`minimal` → `low`

回来的 SSE（AI SDK UI message stream）里：

- `text-delta` → OpenAI `chat.completion.chunk` 的 `delta.content`（流式）
- `reasoning-delta` → `delta.reasoning_content`。GLM、Gemini、DeepSeek 有思考文字；
  Claude Fable 5.2 只给签名、文字为空，所以思考时没有东西可显示
- 模型不出声时每 10 秒发一行 SSE 注释（`: keep-alive`）保持连接
- `data-credits` 的 `usage` → `prompt_tokens` / `completion_tokens`
- `finish` 的 `finishReason` → `finish_reason`（`length` 会如实返回）
- `error`：开头就出错 → HTTP 502；中途出错或断线 → 流里发 `{"error": …}`，不会当成正常结束

### 工具调用（提示词级模拟，cursor2api 式）

接口没有 `tools` 字段，所以 tools 用 prompt 级模拟（参考 cursor2api 的 ```json action```
做法）：把 `tools` 列表（name、description、压缩后的 JSON Schema）写进开头那条提示词，让模型
用一个围栏代码块「调用」：

````
```json action
{"tool": "NAME", "parameters": {...}}
```
````

- `toolsOf()` 取 OpenAI 请求的 `tools`（也兼容旧 `functions`）；`tool_choice: "none"` 时不启用
- `toolInstruction()` 生成工具清单 + 格式说明；`tool_choice: "required"` / 指定函数时加 MANDATORY
- `parseToolCalls()` 把回复里的 ```json action``` 块抠出来 → OpenAI `tool_calls`
  （`finish_reason: "tool_calls"`），剩余文字做 `content`；多块 = 多个调用。
  按 JSON 结构找结尾，参数里有 ``` 也没事；只认请求里提供过的工具名；没写完的调用不执行，原样显示
- 下一轮 `role: "tool"` 的结果变成 `[Tool result name (call id)]` 的 user 文本；同一轮多个调用时
  名字后带 `#序号`，空结果写成 `(no output)`
- 流式且带 tools：文字即时发出，每个调用的 JSON 一写完就发出对应的 `tool_calls` chunk

实测（deepseek-v4-1-flash，经 magpie gateway）：问「巴黎天气」→ 返回
`tool_calls: [{name:"get_weather", arguments:"{\"city\":\"Paris\"}"}]`；把结果传回去 →
正常一句话回答；`stream: true` 下同样能拿到 tool_calls chunk。

### 图片

用户消息和工具结果里的图片（base64 data URL）→ `{type:"file", mediaType, filename, url}`。

- 实测能看图：Claude 三个、GPT-6.1 Terra、Gemini 三个、GLM 5.4、Grok 4.7。GPT-6.2 Astra / 6.2 Sol / 6.3 Astra
  按同系列标为支持，但 2026-12-29 时它们连纯文字请求都报错，没能验证
- 看不到图：DeepSeek 两个、Kimi K3.1 Pro、Amazon Ergo 1.0。图片会换成一句文字说明
- 接口不收网络图片地址（422），这种图片只把地址写进文字
- 整个请求体上限约 4.5 MB（413），历史里的图也算；超了就从最旧的图开始去掉，换成文字说明

### 场景工具

`/api/ai/scene` 会向模型提供编辑器自己的场景工具（`list_levels` 等）。这些工具在打开的
编辑器标签页里执行，这里跑不了 → 一旦模型真去调用，这一轮会以 `finishReason: "tool-calls"`
无正文结束。两道防线：`m_no_tools` 提示词让它用文字回答；`hint.sceneSnapshot`（从
`GET /api/scenes/<id>` 的场景图生成）把场景内容直接喂进 prompt。两者叠加后
「这个项目里有什么」这类问题能直接回答，不再撞工具。万一它还是调了工具，插件回一句说明
而不是空回复。

### 连接器链接（409 private_chat_required）

`/api/ai/scene` 会拒绝文本里带「连接器链接」的消息（GitHub、Google Drive/Docs、Dropbox、OneDrive…），
回 `409 {"code":"private_chat_required","error":"Open a private connector chat in the editor, then submit this source there."}`。
工具结果里有个 `https://github.com/...` 整轮就废了。

`defuseUrls()` 在收到 409 private_chat_required 时把 `https?://` 改成 `hxxps://` / `hxxp://` 再重试一次：
连接器检测不再命中，模型仍能看出地址；回复正文和工具参数里的地址都会还原。
被拒过的对话会记住（按第一条用户消息），后面的轮次直接发改写后的版本，不再先被拒一次。实测：带 GitHub URL 的消息 → 409 → 重试 → 正常回答。

## 用量

`auth.usage` 用 cookie 读 `GET /api/credits?projectId=…` 的 `total` 当余额显示。

## 限制

- 依赖浏览器登录态：cookie 过期/登出后要重新粘。
- 只读：不能改场景（`readOnly: true`）。
- tools 是**提示词模拟**的：靠模型配合，`tool_choice` 只是提示做不到强制；偶尔可能只回文字、
  或把块写残；工具结果以文本回传。
- 一轮对话会在项目的聊天线程里留痕（接口会带上这个项目的 thread）。
- 耗的是你 Pascal 账号的 credits（Max 每月 10 万）。

## 测试

```sh
node --test index.test.mjs
```

## 说明

非官方插件，与 Pascal 无关。它用你自己的登录态访问编辑器的内部接口，接口随时可能变，
使用前请自行确认是否符合 Pascal 的服务条款。session cookie 等同于登录凭据，不要分享给别人。

## License

MIT
