<div align="center">

![magpie-perplexity-cli](./docs/assets/banner.png)

# magpie-perplexity-cli

[![version](https://img.shields.io/badge/version-0.2.1-14b8a6)](./package.json)
[![license](https://img.shields.io/badge/license-MIT-green)](./LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D22-22c55e)](https://nodejs.org)
[![tests](https://img.shields.io/badge/tests-node%20--test-blue)](#测试)

[English](#english) · [中文](#中文)

</div>

---

## English

> **Unofficial.** This project is not affiliated with, endorsed by or supported by Perplexity. "Perplexity" is used only to name the software this plugin runs.
>
> **Check the terms yourself before using it.** Perplexity's [Acceptable Use Policy](https://www.perplexity.ai/hub/legal/aup) and [Terms of Service](https://www.perplexity.ai/hub/legal/terms-of-service) restrict, among other things, products similar to or substituting for its services, and any use the terms don't expressly permit. Whether this plugin is allowed is not settled here. Your account could be limited or suspended, and you carry that risk.

A [Magpie](#requirements) provider plugin that runs the official [Perplexity CLI](https://github.com/perplexityai/perplexity) and serves its models as `perplexity-cli/<model>` on Magpie's OpenAI-compatible Chat Completions endpoint.

```mermaid
flowchart LR
    C[Client] --> M[Magpie provider]
    M --> P[Plugin: prompt + tools + history]
    P --> CLI[perplexity cloud session]
    CLI -->|tool_call text| T[Client-side tool execution]
    T --> M
    CLI -->|text + media| M
```


### How it works

- Each request starts `perplexity computer exec` with `--device cloud --incognito --on-interaction fail`, in an empty temporary folder that is removed afterwards.
- Tool definitions and history are written into the prompt. The model asks for a tool with a `<tool_call>` text block, and the plugin turns that into standard `tool_calls`. Your client decides whether to run it. The plugin never runs model-written commands.
- Later turns and tool results continue the same cloud session with only the new messages. Small edits to the system prompt or the tool definitions are sent along as changes. Edits to earlier messages are too, when a tool call ID made by this plugin proves it is the same conversation. The model is also told when the client withdrew its last user message, when turns were answered elsewhere, and when part of its last reply never reached the client. If the conversation can't be matched with confidence, or too much changed, a new session gets everything again. Sessions are remembered for up to an hour, 64 at most, compressed into a mode-600 `sessions.store` under the cache directory, so a plugin reload doesn't lose the thread. That file holds conversation text; delete it to forget everything.
- Images in user messages (`image_url` with a `data:`, `http(s):` or `file:` URL) are decoded into attachments, which the cloud takes in as real vision input — pixels, not a file path. The same image keeps one content-hashed name and isn't uploaded again in a resumed session; at most 24 media files a request (the newest are kept), 20 MB each. One that is unreadable, too large or over the limit is announced in the text instead of being dropped.
- Files the cloud generates (images, videos, audio) come back at turn end: images are embedded as inline data URLs the client renders in place, other files become download links — at most 8 MB a file and 12 MB a turn; a larger one is named in the answer with its size. Internal `pplx://` links are stripped from answers.
- Input over about 36,000 characters goes into one text attachment, because the CLI takes at most 30 per message. The cloud reads it with its own file tool, no shell involved. That tool has a size limit per read and cuts lines after 2,000 characters, so the prompt lists the exact pages to read and overlong lines are split and marked. Up to about 1.28M characters of English or 320K of dense Chinese are read in one parallel step, longer input in several. At least twelve random check codes are planted through the file, one at the end of every page; the answer must begin with a `READ:` line echoing them all. A missing code costs one retry, then the reply is refused. The codes prove that every page was read, not that every detail was remembered: during a stepped read the cloud compacts its own memory.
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

CLI 2026.12.23, macOS on Apple silicon, December 2026. Input was made-up text with planted random codes to find.

| Model | Limit in characters | What was tested |
|---|---|---|
| Claude Opus 5.6 | 4,500,000 | 4.51M characters of mixed Chinese and English: all check codes at the first try, 7 of 7 planted facts, 281 seconds (one run) |
| Claude Sonnet 5.6 | 3,000,000 | Not tested with the current paging |
| All others | 3,000,000 | Gemini Helium passed 3M with an earlier version; not repeated with the current paging |

First-turn times for Opus 5.6 at medium effort, one or two runs each:

| Input | Time |
|---|---|
| English, 1.1M characters | 34 and 36 s |
| Code, JSON and Chinese mixed, 393K characters, 30 tools | 24 s |
| Dense Chinese, 1.1M characters | 97 s |
| Dense Chinese, 1.97M characters | 148 s |
| English and Chinese mixed, 4.51M characters | 281 s |

Later turns that continue the session usually take a few seconds. When the cloud compacts a long session first, such a turn took 33-35 seconds.

The default is 1M context (2,000,000 characters); the measured higher ceilings in the table are opt-in via `contextChars`. These are the plugin's limits, not the models' context windows. Longer input is refused with `context_length_exceeded`; nothing is cut. Finding codes doesn't prove that every instruction in a long text is followed.

Tool calls: 10 of 10 varied single-turn requests gave the expected call (5 per model). That is a small sample.

### Known limits

- Tool calling is a text protocol, not a native feature. A damaged call is corrected once and then reported as an error.
- The cloud's own tools can't be switched off, so shell and command execution are banned outright — attachments are read natively and never need it. Only the read-only ingest tools (`read`/`grep`/`glob`/`cite`), the cloud's own memory compaction and, when the user asks for media, the generation pipeline pass. Anything else is stopped when its event is seen, the output discarded, retried once, then failed. A cloud action may already have happened by then.
- **Your prompts, tool definitions, tool results and history go to Perplexity. Long content is uploaded as attachments.** Don't send secrets.
- With tools, the reply is held until it has been checked, even when streaming. Without tools, the plugin passes text on as the CLI prints it, but the CLI usually prints the whole answer at once.
- Images, PDFs, audio and video in user messages become attachments: images arrive as real vision, documents and media through the cloud's own ingestion. `data:`, `http(s):` and `file:` URLs are supported.
- Remote images are downloaded by your computer. Addresses on this computer or the local network are refused, redirects included. Behind a proxy, the proxy resolves names, so a public name it resolves to a private address can't be detected. `file:` accepts only regular files whose content is media.
- A complete example of a `<tool_call>` block in an answer is treated as a call or an error while tools are on. A bare tag in backticks is plain text.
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
- 后续轮次和工具结果会续接同一个云端会话，只发送新消息。系统提示或工具定义有小改动时，把改动一起发送；此前的消息有改动时，只有本插件生成的工具调用 ID 能证明是同一个对话，才会这样做。客户端撤掉最后一条用户消息、中间有几轮由别处回答、上一条回答有部分没送到客户端时，也会告诉模型。无法确定是哪个对话或改动过大时，新开会话重新发送全部内容。会话记录最多保留一小时、64 个，压缩存进缓存目录的 `sessions.store`（权限 600），插件重载不丢上下文。该文件含对话内容，删除即全部遗忘。
- 用户消息里的图片（`image_url`，支持 data:、http(s):、file:）会解码成附件发给云端，是真正的视觉输入——模型直接看到像素，不是文件路径。同一内容哈希同一文件名，续接轮不重复上传；一次请求最多 24 个媒体文件（超出时留最新的）、单个最大 20 MB。读不到、过大或超出数量的在正文里明示，不会静默丢弃。
- 云端生成的文件（图片、视频、音频）在轮次结束时拉回：图片以 data URL 内嵌进回答正文，客户端直接渲染；其他文件变成可下载链接；单文件最大 8 MB、一轮合计最大 12 MB，超限的在回答里写明文件名和大小。回答里 `pplx://` 内部链接会被剥掉。
- 超过约 36,000 字符的输入会放进一个文本附件，因为 CLI 每条消息最多收 30 个附件。云端用自带的文件阅读工具读取，完全不用 shell。这个工具单次读取有大小上限，还会把超过 2,000 字符的行截断，所以提示里直接列出要读的分页，超长行先拆开并标明。英文约 128 万字符、密集中文约 32 万字符以内一次并行读完，再长就分步读。附件里埋了至少 12 个随机校验码，每页末尾必有一个，模型回答必须以 `READ:` 行回显全部校验码；缺一个就重试一次，仍缺就拒绝这次回答。校验码证明每页都读到过，不保证细节全部记住：分步读时，云端途中会压缩自己的记忆。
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

测试条件：CLI 2026.12.23，Apple 芯片 macOS，2026 年 12 月。输入为自造文本，埋入随机码让模型找出。

| 模型 | 字符上限 | 测试内容 |
|---|---|---|
| Claude Opus 5.6 | 4,500,000 | 中英混合 451 万字符：校验码一次通过，7 个随机码全对，281 秒（一次） |
| Claude Sonnet 5.6 | 3,000,000 | 没有用现在的分页方式测过 |
| 其他模型 | 3,000,000 | 早先版本用 Gemini Helium 测过 300 万字符，没有用现在的分页方式复测 |

Opus 5.6（medium）首轮耗时，每项只有一两次：

| 输入 | 耗时 |
|---|---|
| 英文 110 万字符 | 34、36 秒 |
| 代码、JSON、中文混合 39 万字符，带 30 个工具 | 24 秒 |
| 密集中文 110 万字符 | 97 秒 |
| 密集中文 197 万字符 | 148 秒 |
| 中英混合 451 万字符 | 281 秒 |

续接会话的后续轮次通常只要几秒；云端先压缩长会话的那一轮实测 33-35 秒。

默认上下文为 1M（2,000,000 字符），表中更高的上限用 `contextChars` 开启。这是插件的上限，不是模型的上下文窗口。超出时返回 `context_length_exceeded`，不会截断。能找出随机码，不代表长文本里的每条指令都会被遵守。

工具调用：10 次不同的单轮请求都得到了预期调用（每个模型 5 次）。样本很小。

### 已知限制

- 工具调用靠文本协议转换，不是原生功能。损坏的调用会纠正一次，仍不行就报错。
- 云端自带的工具无法完全关闭，所以 shell 和命令执行被**全面禁止**——附件原生摄取根本不需要 shell。只放行只读摄取工具（read/grep/glob/cite）、云端压缩自己记忆的动作，和用户要求时的媒体生成链路（产物不出云端工作区，由插件自己拉回）。看到其他动作就停止，丢弃结果，重试一次，再犯就报错。停止时，云端动作可能已经发生。
- **你的提示、工具定义、工具结果和历史都会发送给 Perplexity，长内容会作为附件上传。** 请勿发送机密。
- 带工具时，即使用流式，也要等回答校验完才给出。不带工具时，CLI 输出多少就转发多少，但 CLI 通常一次给出整段回答。
- 用户消息里的图片、PDF、音频、视频会成为附件，支持 `data:`、`http(s):`、`file:` URL。远程图片由你的电脑下载，指向本机或局域网的地址一律不取，跳转后也会重新检查。使用代理时由代理解析域名，代理把公网域名解析到内网的情况拦不住。`file:` 只接受内容确实是媒体的普通文件。
- 工具开启时，回答里写出完整的 `<tool_call>` 示例会被当成调用或报错；单独写在反引号里的标签按普通文字处理。
- 支持 `stop`、`max_tokens`（作为指导）、`response_format`、`parallel_tool_calls` 和 `stream_options.include_usage`。`temperature`、`top_p`、`logprobs`、`seed`、各种 penalty 和 `n>1` 会被接受并忽略。
- `usage` 中的 token 数是估算，CLI 不提供。

### 测试

`node --test` 使用假 CLI，不联网。

### 致谢

- **Alma**，AI 助手：参与了需求拆解、任务协调和验收。

## License

[MIT](LICENSE)
