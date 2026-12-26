# magpie-perplexity-cli

[English](#english) · [中文](#中文)

## English

> **Unofficial.** This project is not affiliated with, endorsed by or supported by Perplexity. "Perplexity" is used only to name the software this plugin runs.
>
> **Check the terms yourself before using it.** Perplexity's [Acceptable Use Policy](https://www.perplexity.ai/hub/legal/aup) and [Terms of Service](https://www.perplexity.ai/hub/legal/terms-of-service) restrict, among other things, products similar to or substituting for its services, and any use the terms don't expressly permit. Whether this plugin is allowed is not settled here. Your account could be limited or suspended, and you carry that risk.

A [Magpie](#requirements) provider plugin that runs the official [Perplexity CLI](https://github.com/perplexityai/perplexity) and serves its models as `perplexity-cli/<model>` on Magpie's OpenAI-compatible Chat Completions endpoint.

### How it works

- Each request starts `perplexity computer exec` with `--device cloud --incognito --on-interaction fail`, in an empty temporary folder that is removed afterwards.
- Tool definitions and history are written into the prompt. The model asks for a tool with a `<tool_call>` text block, and the plugin turns that into standard `tool_calls`. Your client decides whether to run it. The plugin never runs model-written commands.
- Later turns and tool results continue the same cloud session with only the new messages. Small edits to the system prompt, the tool definitions or earlier messages are sent along as changes; a merely trimmed or extended message earns a short note instead of a full copy. If the conversation can't be matched with confidence, or too much changed, a new session gets everything again. Sessions are remembered for up to an hour, 64 at most, gzipped into a mode-600 `sessions.store` under the cache directory, so a plugin reload no longer loses the thread. Delete that file to forget everything.
- Images in user messages (`image_url` with a `data:`, `http(s):` or `file:` URL) are decoded into attachments, which the cloud takes in as real vision input — pixels, not a file path. The same image keeps one content-hashed name and is never uploaded twice in a session; at most 24 images a turn, 12 MB each. An unreadable image is announced in the text instead of being dropped.
- Files the cloud generates (images, videos, audio) come back at turn end: images are embedded as inline data URLs the client renders in place, other files become download links — at most 8 MB a file and 12 MB a turn. Internal `pplx://` links are stripped from answers.
- Input over about 36,000 characters goes into one text attachment, because the CLI takes at most 30 per message. The cloud ingests it natively with its own file reading — no shell at all (4.5M characters measured in 19 seconds). Twelve random check codes are planted through the file; the answer must begin with a `READ:` line echoing them all, and a single missing code refuses the reply — reading is verified, not trusted.
- The plugin doesn't read the CLI's sign-in files. The CLI handles its own sign-in.

### Requirements

- Magpie
- The official Perplexity CLI, and an account with access to it
- macOS. Linux may work but hasn't been tested. Windows isn't supported.

### Install

1. Install the CLI as its [official guide](https://github.com/perplexityai/perplexity/blob/main/docs/getting-started/install-and-update.md) describes:

   ```sh
   curl -fsSL https://releases.perplexity.ai/install.sh | sh
   ```

2. Sign in to your account only. This doesn't connect your computer as a device, and this plugin doesn't need that:

   ```sh
   perplexity login --account-only
   perplexity account status
   ```

3. Add the plugin in Magpie and sign in to it:

   ```sh
   magpie plugin add github:ly6656/magpie-perplexity-cli
   magpie plugin login perplexity-cli
   ```

   发布到 npm 后，也会出现在 Magpie 的插件搜索里，可直接点「安装」或用 `magpie plugin add magpie-perplexity-cli`。

   Once published to npm, it also appears in Magpie's Plugins search and installs with `magpie plugin add magpie-perplexity-cli`.

   Or from a local copy: `magpie plugin add /path/to/magpie-perplexity-cli`. If your CLI login lives in a custom `PPLX_HOME`, set it as a plugin option: `magpie plugin options github:ly6656/magpie-perplexity-cli '{"pplxHome":"/path/to/profile"}'`.

### Settings

| Plugin option | Environment variable | Default |
|---|---|---|
| `bin` | | `~/.local/bin/perplexity` by default; set `bin` to override |
| `pplxHome` | `PPLX_HOME` | the CLI's own default (`~/.perplexity`) |
| `maxConcurrent` | | `2` |
| `timeoutMs` | | `600000` |
| `stopOnCredits` | | `false`. When `true`, sending stops after a session is seen to cost credits. The check follows the answer, so the first charge isn't prevented. |
| `sessionStore` | | `$XDG_CACHE_HOME/magpie-perplexity-cli/sessions.store` or `~/.cache/...`: gzipped conversation snapshots used for resuming, mode 600. |
| `contextChars` | | `2000000` by default: 1M context at 2 chars/token. Raise to `3000000` or `4500000` to opt into the measured ceilings below. |

`magpie plugin options <plugin> '<json>'` sets plugin options. Environment variables must be visible to the Magpie app, not only to your shell. Requests use your Perplexity account's usage and credits.

### Models

The list comes from `perplexity computer models`, so it depends on your account. The test account (December 2026) returned GPT-6.3 Astra, GPT-6.2 Sol, Gemini 4 Neon, Gemini Helium, Claude Fable 5.2, Claude Opus 5.5, Claude Opus 5.6, Claude Sonnet 5.6, Computer-1, GLM 5.3, Kimi K3, Grok 4.7, DeepSeek V4.1 Flash 1214 and Amazon Ergo 1.0. Only Opus 5.6 and Sonnet 5.6 have been tested with this plugin.

### Tested limits

CLI 2026.12.23, macOS on Apple silicon, December 2026. Input was random mixed Chinese and English text with six planted codes to find.

| Model | Limit in characters | What was tested |
|---|---|---|
| Claude Opus 5.6 | 4,500,000 | 1.5M, 3M and 4.5M characters of mixed Chinese and English, every sentinel found, 19-23 seconds |
| Claude Sonnet 5.6 | 3,000,000 | Same method as Opus |
| All others | 3,000,000 | Gemini Helium measured: all sentinels at 3M, 15 seconds |

The default is 1M context (2,000,000 characters); the measured higher ceilings in the table are opt-in via `contextChars`. These are the plugin's limits, not the models' context windows. Longer input is refused with `context_length_exceeded`; nothing is cut. Finding codes doesn't prove that every instruction in a long text is followed.

Tool calls: 10 of 10 varied single-turn requests gave the expected call (5 per model). That is a small sample.

### Known limits

- Tool calling is a text protocol, not a native feature. A damaged call is corrected once and then reported as an error.
- The cloud's own tools can't be switched off, so shell and command execution are banned outright — attachments are read natively and never need it. Only the read-only ingest tools (`read`/`grep`/`glob`/`cite`) and, when the user asks for media, the generation pipeline pass. Anything else is stopped when its event is seen, the output discarded, retried once, then failed. A cloud action may already have happened by then.
- **Your prompts, tool definitions, tool results and history go to Perplexity. Long content is uploaded as attachments.** Don't send secrets.
- With tools, the reply is held until it has been checked, even when streaming. Without tools, the plugin passes text on as the CLI prints it, but the CLI usually prints the whole answer at once.
- Images, PDFs, audio and video in user messages become attachments: images arrive as real vision, documents and media through the cloud's own ingestion. `data:`, `http(s):` and `file:` URLs are supported.
- `stop` sequences, `max_tokens`/`max_completion_tokens` (as guidance), `response_format` (`json_object` and `json_schema`, validated with one correction), `parallel_tool_calls` and `stream_options.include_usage` are honored. Identical tool calls are deduplicated, arguments are validated against the tool's JSON schema with lenient coercion of quoted primitives. `temperature`, `top_p`, `logprobs`, `seed`, penalties and `n>1` are accepted and ignored: the CLI offers no control over them.
- Text output only in the API sense: generated media arrive embedded in the markdown, not as separate binary parts.
- Token counts in `usage` are estimates. The CLI reports none.

### Tests

`node --test` uses a stand-in CLI and no network.

### Acknowledgements

- **Alma**, an AI assistant: helped break down the requirements, coordinate the work and carry out acceptance checks.

## 中文

> **非官方项目。** 与 Perplexity 没有关联，未获其认可或支持。名称中的 “Perplexity” 只用来说明本插件运行的是哪个软件。
>
> **使用前请自行确认条款。** Perplexity 的[可接受使用政策](https://www.perplexity.ai/hub/legal/aup)和[服务条款](https://www.perplexity.ai/hub/legal/terms-of-service)限制了与其服务相似或可替代其服务的产品，也限制条款未明确允许的用法。本项目不能断定这种用法是否被允许。账号可能被限制或停用，风险由你承担。

这是一个 Magpie 供应商插件。它运行官方 [Perplexity CLI](https://github.com/perplexityai/perplexity)，把其中的模型以 `perplexity-cli/<模型>` 的形式接到 Magpie 兼容 OpenAI 的 Chat Completions 接口上。

### 原理

- 每次请求启动一次 `perplexity computer exec`，固定使用 `--device cloud --incognito --on-interaction fail`，在空的临时目录中运行，结束后删除该目录。
- 工具定义和历史写进提示。模型用 `<tool_call>` 文本块请求工具，插件把它转成标准 `tool_calls`。是否执行由你的客户端决定，插件从不执行模型写的命令。
- 后续轮次和工具结果会续接同一个云端会话，只发送新消息。系统提示、工具定义或此前的消息有小改动时，把改动一起发送；只是被截短或加长的消息只发一条说明和新尾巴。无法确定是哪个对话或改动过大时，新开会话重新发送全部内容。会话记录最多保留一小时、64 个，gzip 压缩存进缓存目录的 `sessions.store`（权限 600），插件重载不再丢上下文；删除该文件即全部遗忘。
- 用户消息里的图片（`image_url`，支持 data:、http(s):、file:）会解码成附件发给云端，是真正的视觉输入——模型直接看到像素，不是文件路径。同一内容哈希同一文件名，续接轮不重复上传；一轮最多 24 张、单张最大 12 MB。读不到的图片在正文里明示，不会静默丢弃。
- 云端生成的文件（图片、视频、音频）在轮次结束时拉回：图片以 data URL 内嵌进回答正文，客户端直接渲染；其他文件变成可下载链接；单文件最大 8 MB、一轮合计最大 12 MB。回答里 `pplx://` 内部链接会被剥掉。
- 超过约 36,000 字符的输入会放进一个文本附件，因为 CLI 每条消息最多收 30 个附件。云端用自带的文件阅读能力**原生全量摄取**，完全不用 shell（实测 450 万字符 19 秒读完）。附件里按间隔埋了 12 个随机校验码，模型回答必须以 `READ:` 行回显全部校验码，缺一个就拒绝这次回答——读没读完不再是信任问题。
- 插件不读取 CLI 的登录文件，登录由 CLI 自己处理。

### 环境要求

- Magpie
- 官方 Perplexity CLI，以及有权使用它的账号
- macOS。Linux 或许可用，但没有测试。不支持 Windows。

### 安装

1. 按[官方说明](https://github.com/perplexityai/perplexity/blob/main/docs/getting-started/install-and-update.md)安装 CLI：

   ```sh
   curl -fsSL https://releases.perplexity.ai/install.sh | sh
   ```

2. 只登录账号。这样不会把你的电脑连接成设备，本插件也不需要连接设备：

   ```sh
   perplexity login --account-only
   perplexity account status
   ```

3. 从本目录的本地副本添加插件，再在 Magpie 中登录：

   ```sh
   magpie plugin add /path/to/magpie-perplexity-cli
   magpie plugin login perplexity-cli
   ```

### 设置

| 插件选项 | 环境变量 | 默认值 |
|---|---|---|
| `bin` | | 默认 `~/.local/bin/perplexity`，可用 `bin` 覆盖 |
| `pplxHome` | `PPLX_HOME` | CLI 自己的默认位置（`~/.perplexity`） |
| `maxConcurrent` | | `2` |
| `timeoutMs` | | `600000` |
| `stopOnCredits` | | `false`。设为 `true` 后，发现会话扣了积分就停止发送。检查在回答之后，所以拦不住第一笔。 |
| `sessionStore` | | `$XDG_CACHE_HOME/magpie-perplexity-cli/sessions.store` 或 `~/.cache/...`：gzip 压缩的会话快照，用于续接，权限 600。 |
| `contextChars` | | 默认 `2000000` 字符，即 Magpie 侧 1M token（按 2 字符 = 1 token）；可按下方实测上限调到 `3000000` 或 `4500000`。 |

插件选项用 `magpie plugin options <插件> '<json>'` 设置。环境变量必须对 Magpie 应用可见，只在终端里设置不够。请求会消耗你 Perplexity 账号的用量和积分。

### 可用模型

列表来自 `perplexity computer models`，因账号而异。测试账号在 2026 年 12 月返回了 GPT-6.3 Astra、GPT-6.2 Sol、Gemini 4 Neon、Gemini Helium、Claude Fable 5.2、Claude Opus 5.5、Claude Opus 5.6、Claude Sonnet 5.6、Computer-1、GLM 5.3、Kimi K3、Grok 4.7、DeepSeek V4.1 Flash 1214 和 Amazon Ergo 1.0。其中只有 Opus 5.6 和 Sonnet 5.6 用本插件测试过。

### 实测上限

测试条件：CLI 2026.12.23，Apple 芯片 macOS，2026 年 12 月。输入为随机中英混合文本，埋入六个随机码让模型找出。

| 模型 | 字符上限 | 测试内容 |
|---|---|---|
| Claude Opus 5.6 | 4,500,000 | 150 万、300 万、450 万字符中英混合，哨兵码全部命中，19-23 秒 |
| Claude Sonnet 5.6 | 3,000,000 | 参考 Opus 测试方法 |
| 其他模型 | 400,000 | 未测试 |

这是插件的上限，不是模型的上下文窗口。超出时返回 `context_length_exceeded`，不会截断。能找出随机码，不代表长文本里的每条指令都会被遵守。

工具调用：10 次不同的单轮请求都得到了预期调用（每个模型 5 次）。样本很小。

### 已知限制

- 工具调用靠文本协议转换，不是原生功能。损坏的调用会纠正一次，仍不行就报错。
- 云端自带的工具无法完全关闭，所以 shell 和命令执行被**全面禁止**——附件原生摄取根本不需要 shell。只放行只读摄取工具（read/grep/glob/cite）和用户要求时的媒体生成链路（产物不出云端工作区，由插件自己拉回）。看到其他动作就停止，丢弃结果，重试一次，再犯就报错。停止时，云端动作可能已经发生。
- **你的提示、工具定义、工具结果和历史都会发送给 Perplexity，长内容会作为附件上传。** 请勿发送机密。
- 带工具时，即使用流式，也要等回答校验完才给出。不带工具时，CLI 输出多少就转发多少，但 CLI 通常一次给出整段回答。
- 只支持文本。图片会换成一句模型能看到的说明。
- `usage` 中的 token 数是估算，CLI 不提供。

### 测试

`node --test` 使用假 CLI，不联网。

### 致谢

- **Alma**，AI 助手：参与了需求拆解、任务协调和验收。

## License

[MIT](LICENSE)
