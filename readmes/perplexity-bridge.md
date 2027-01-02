# perplexity-bridge

<div align="center">

![perplexity-bridge](https://raw.githubusercontent.com/DaBinBinah/perplexity-bridge/main/docs/assets/banner.png)

</div>

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

---

## 一句话说明白

**perplexity-bridge 是一个 Magpie（喜鹊）插件：把 Perplexity 接进喜鹊，让你在喜鹊里直接选它的模型聊天、写代码、处理图片和文件。**

它给你**三条路**，免费账号两条都能用：

| 你的账号 | 走哪条路 | 插件里的名字 | 需要什么 |
| --- | --- | --- | --- |
| **免费版**（推荐） | 官方 **Computer MCP**（Perplexity 官方接口，OAuth 登录） | `perplexity-computer/<模型>` | 账号里有 Computer 额度（GitHub 验证送的 2,500 积分就能用），点一下「允许访问」 |
| **免费版**（备用） | 网页版（perplexity.ai 私有接口） | `perplexity-web/<模型>` | 浏览器里登录过 perplexity.ai，或粘贴一次 Cookie；**有每日搜索次数上限** |
| **Pro / Max / Enterprise** | 官方命令行工具（Perplexity CLI） | `perplexity-bridge/<模型>` | 装好并登录官方 `perplexity` CLI |

三条路都不需要 API Key。插件不保存你的密码；Computer 走官方 OAuth（令牌存 Magpie），网页版只借用浏览器里已登录的会话 Cookie，官方 CLI 的登录完全由 CLI 自己管。

> 这是非官方插件，和 Perplexity 官方没有关系。用的是你自己的 Perplexity 账号，**账号风险自负**。

---

## 它帮你做什么

| 你想要的 | 插件怎么做 |
| --- | --- |
| 在喜鹊里用上 Perplexity 里的模型 | 把官方 CLI 能用的模型以 `perplexity-bridge/<模型名>` 的形式列出来，走标准的 OpenAI Chat Completions 接口 |
| 多聊几轮还记得前面说过什么 | 自动续接同一个云端会话，只把新消息发过去，省流量也省额度 |
| 发图片、PDF、音频、视频给它看 | 图片变成真正的"看图"输入，文档和音视频交给云端自带的文件阅读能力处理 |
| 让 AI 调用你本机的工具（读写文件、跑命令等） | 把模型写的 `<tool_call>` 文本翻译成标准的 `tool_calls`；**真正执行不执行、怎么执行，由你的客户端决定**，插件自己从不执行模型写的命令 |
| 让它画图、生成视频或音频 | 云端生成的图片直接嵌在回答里显示，其他文件变成下载链接 |
| 一份超长的文档或代码想整个丢给它 | 超过约 3.6 万字符的内容会打包成一个附件上传，并埋入"阅读校验码"，确认模型真的把整份内容读完了才给答案（仅 CLI 通道） |

**三条路的差别（说清楚）**：

| | `perplexity-computer`（官方 MCP） | `perplexity-web`（网页版） | `perplexity-bridge`（CLI） |
| --- | --- | --- | --- |
| 账号 | 免费号有 Computer 额度即可（GitHub 送的 2,500 积分） | 免费号 | Pro / Max / Enterprise |
| 接口 | **官方** MCP 端点 + 官方 OAuth | 网页前端私有接口 + Cookie | 官方 CLI（子进程） |
| 模型 | 免费号只有 **Light**（编排模型 DeepSeek V4.1 Flash），可换 `standard/high/ultra`（按账号） | 网页版搜索类 14 个（`turbo`、`pplx_pro`、Claude Sonnet 5.6 等） | CLI 返回的全部模型，含思考档位 |
| 计费 | 扣 **Computer 积分**（不占搜索次数） | 占免费「搜索/回答」次数（约 20 次/天） | 扣 CLI 的 Computer 额度 |
| 会自己干活 | ✅ 联网搜索、写代码并运行、生成文档，**回答里带来源链接** | 只问答（会联网搜） | 看附件、长上下文、生成媒体 |
| 流式 | 非流式（等任务完成一次给）；有进度通知可显示 | 整段回来一次给 | 边生成边给 |
| 工具调用 | ❌（Computer 自己用它的沙箱工具） | 支持（文本协议） | 支持 |
| 图片 / PDF / 超长附件 | ❌ 纯文本；**超长输入会被当任务做** | ❌ 只收文字，上限约 6 万字符 | ✅ 实测最高 450 万字符 |
| 续接同一会话 | ✅ 用返回的 `thread_id` 续接 | 每轮把对话压成一条 prompt | 只发新消息，续接原会话 |
| 生成图片 | 文字回答（可让它给链接） | 只返回文字 | 生成的图片内嵌显示 |

---

## 用之前要准备什么

1. **Magpie（喜鹊）**
2. 一个 Perplexity 账号：
   - 免费号：想用 `perplexity-computer`，账号里要有 Computer 额度（网页「用量与积分」里能看到 GitHub 奖励额度）；或者用 `perplexity-web` 借浏览器登录
   - Pro / Max / Enterprise：装官方 CLI 后走 `perplexity-bridge`
3. **macOS**（Apple 芯片）。Linux 也许能跑，但没测过；Windows 不支持。

---

## 装好它

### 免费账号 · 推荐：Computer MCP（用你的 2,500 GitHub 奖励积分）

前提：账号里有 Computer 额度（网页「用量与积分」→「免费额度」里能看到，例如 GitHub 奖励额度 2,500 积分）。

1. 把插件加进 Magpie 并登录 Computer 通道：

   ```sh
   magpie plugin add perplexity-bridge
   magpie plugin login perplexity-computer
   ```

2. 浏览器会打开 Perplexity 的授权页（`perplexity-bridge 想要连接`），用你的账号点 **「允许访问」**。授权会自动回到本机完成登录，不用复制任何东西。
3. 在 Magpie 模型列表里选 `perplexity-computer/pplx_asi_deepseek_v4_1_flash_1214`（免费号的 Light 模式编排模型）就能用。**不占「搜索/回答」的免费次数**，扣的是 Computer 积分。

> 登录走的是 Perplexity 官方的 Computer MCP（OAuth 2.1 + PKCE + 动态客户端注册，scope `asi:query`）。令牌（access + refresh，30 天有效）存在 Magpie 里，到期前自动续期并写回。想退出：`magpie plugin logout perplexity-computer`。

### 免费账号 · 备用：网页版 Cookie（不占 Computer 积分，但有每日搜索次数上限）

1. 在浏览器（Chrome）里正常登录 https://www.perplexity.ai 。
2. 把插件加进 Magpie 并登录（会读一次 Chrome 里已登录的 Cookie；macOS 第一次可能弹钥匙串授权，点「允许」）：

   ```sh
   magpie plugin add perplexity-bridge
   magpie plugin login perplexity-web
   ```

3. 在 Magpie 模型列表里选 `perplexity-web/turbo`（或 `pplx_pro`、`claude56sonnet` 等）就能聊。

> 不想让插件读 Chrome？选「粘贴 Cookie 登录」：浏览器 F12 → Application → Cookies → `https://www.perplexity.ai`，把 `__Secure-pplx.session.<UUID>=<值>` 和 `__Secure-next-auth.session-token=<值>` 拼成一行粘贴即可。Cookie 等同登录凭据，别发给别人、别写进代码仓库。
>
> **免费网页版有次数上限**：Perplexity 免费号每天只有约 20 次「搜索/回答」（官方提示原文：「您已达到免费搜索次数上限，你的使用权限将在几小时后重置」）。用完后网页版接口会返回 `FREE_TIER_RATE_LIMITED`，插件会显示「网页版免费额度已用完，等一会儿再试」。实测：连续快速发 6～7 条就会触发，之后数小时一直 `remaining: 0`，直到配额窗口重置（官方说"几小时后"）。**这不是插件坏了，是账号的免费次数用完了**——等重置、或换一个账号、或升级 Pro 后用 CLI 通道。
>
> 另外：免费号即使领了 GitHub 验证送的 $25 Computer 额度，也**只能用 Computer（Light 模式）**，用不了 CLI，也不改变网页版「搜索/回答」的次数上限——所以有 Computer 额度时优先用上面的 `perplexity-computer` 通道。

### Pro / Max / Enterprise 账号：装官方 CLI

#### 第 1 步：装好官方 CLI 并登录

按[官方说明](https://github.com/perplexityai/perplexity/blob/main/docs/getting-started/install-and-update.md)安装，一般是一行命令：

```sh
curl -fsSL https://releases.perplexity.ai/install.sh | sh
```

然后只登录账号（不需要把你的电脑连接成设备，本插件也用不到）：

```sh
perplexity login --account-only
perplexity account status
```

#### 第 2 步：把插件加进 Magpie

```sh
magpie plugin add perplexity-bridge
```

也可以从 GitHub 直接装：

```sh
magpie plugin add github:DaBinBinah/perplexity-bridge
```

或者用本地目录：`magpie plugin add /path/to/perplexity-bridge`。

#### 第 3 步：在 Magpie 里点一下登录

```sh
magpie plugin login perplexity-bridge
```

这一步只是**检查**本机 CLI 有没有登录，不会读取也不会保存令牌。

装好之后，在 Magpie 的模型列表里就能看到 `perplexity-bridge/<模型名>`，比如 `perplexity-bridge/pplx_asi_opus_5_6`。

---

## 它是怎么工作的（大白话版）

```mermaid
flowchart LR
    C[你的客户端 / 喜鹊] --> M[Magpie]
    M --> P[本插件：把提示、工具、历史打包]
    P --> CLI[官方 Perplexity CLI（云端会话）]
    CLI -->|写出 tool_call 文本| T[你的客户端决定要不要执行]
    T --> M
    CLI -->|文字 + 生成的文件| M
```

- 每次请求，插件会在一个临时空目录里启动一次 `perplexity computer exec`，固定使用云端模式（`--device cloud --incognito`），跑完就把临时目录删掉。
- 模型本来不会直接"调用工具"，插件就在提示里约定：想用工具，就写一个 `<tool_call>{"name":"...","arguments":{...}}</tool_call>` 文本块。插件看到后把它转成标准格式交给你的客户端，客户端执行完再把结果送回来。
- 后续轮次只发新消息，接着同一个云端会话聊。会话最多记 64 个、每个最多一小时，存在本机缓存里（权限 600），插件重载也不会忘；删掉这个文件就等于全部忘掉。
- 插件在云端只放行"只读地看附件"和"生成媒体"这几件事，**不允许云端执行任何 shell 命令**；一旦看到就立刻停掉，丢结果、重试一次，再犯就报错。

---

## 能调哪些选项

用 `magpie plugin options perplexity-bridge '<JSON>'` 设置；环境变量必须对 Magpie 应用可见，只在终端里设置是不够的。

| 插件选项 | 环境变量 | 默认值 | 通俗解释 |
| --- | --- | --- | --- |
| `bin` | | `~/.local/bin/perplexity` | 官方 CLI 装在哪；装在别处就改这个 |
| `pplxHome` | `PPLX_HOME` | CLI 自己的默认位置（`~/.perplexity`） | 你给 CLI 指定过单独的登录目录时用 |
| `maxConcurrent` | | `2` | 同时最多跑几个请求，超出的排队 |
| `timeoutMs` | | `600000` | 单个请求最多等多久（毫秒） |
| `stopOnCredits` | | `false` | 设成 `true` 后，一旦发现某个会话扣了积分就不再发送。检查发生在回答之后，所以拦不住第一笔 |
| `sessionStore` | | `~/.cache/perplexity-bridge/sessions.store` | 会话快照存哪（gzip 压缩、权限 600，里面有对话内容） |
| `contextChars` | | `2000000` | 最多接受多少字符的输入；默认相当于 Magpie 侧 1M token。可按下面的实测上限调高到 `3000000` 或 `4500000` |
| `cookie` | `PPLX_COOKIE` | 空 | 网页版通道用：直接给 Cookie 串（`name=value; …`），给了就不去读 Chrome |
| `cookieSource` | | `chrome` | 网页版通道用：`chrome` 读本机 Chrome 的登录；`none` 不读 |
| `chromeProfile` | | `Default` | Chrome 多用户时指定 profile 目录名 |
| `computerThreads` | | `~/.cache/perplexity-bridge/computer-threads.json` | Computer 通道：对话指纹 → thread_id 的映射（最多 200 条，权限 600） |

> 请求消耗的是你 Perplexity 账号的用量（网页版是免费额度；CLI 是积分）。

---

## 可用模型

模型列表是实时问官方 CLI（`perplexity computer models`）拿来的，所以**不同账号看到的可能不一样**，CLI 升级后新模型也会自动出现。

上游作者在 2026 年 12 月的测试账号里看到过：GPT-6.3 Astra、GPT-6.2 Sol、Gemini 4 Neon、Gemini Helium、Claude Fable 5.2、Claude Opus 5.5、Claude Opus 5.6、Claude Sonnet 5.6、Computer-1、GLM 5.3、Kimi K3、Grok 4.7、DeepSeek V4.1 Flash 1214、Amazon Ergo 1.0 等。其中只有 Opus 5.6 和 Sonnet 5.6 用这个插件实际测过。

---

## 实测上限（来自上游作者）

测试条件：CLI 2026.12.23、Apple 芯片 macOS、2026 年 12 月。输入是自造的文本，埋了随机校验码让模型找。

| 模型 | 字符上限 | 测试内容 |
| --- | --- | --- |
| Claude Opus 5.6 | 4,500,000 | 中英混合 451 万字符：校验码一次通过，7 个随机码全对，281 秒（一次） |
| Claude Sonnet 5.6 | 3,000,000 | 没用现在的分页方式测过 |
| 其他模型 | 3,000,000 | 早先版本用 Gemini Helium 测过 300 万字符，没有用现在的分页方式复测 |

默认上下文是 1M（2,000,000 字符），表里更高的上限要用 `contextChars` 手动开启。**这是插件的上限，不是模型的上下文窗口**；超出时会直接返回 `context_length_exceeded`，不会偷偷截断。

工具调用：上游用 10 次不同的单轮请求测过，都得到了预期的调用（每个模型 5 次）——样本很小，仅供参考。

---

## 已知限制（说实话）

- **工具调用是靠文本约定转出来的**，不是原生功能。写坏的调用会纠正一次，还不行就报错。
- 云端自带的工具关不干净，所以插件只放行只读的附件阅读、云端自己的记忆压缩，以及你明确要媒体时的生成流程。看到别的动作就停掉；但停止的那一刻，云端动作可能已经发生了。
- **你的提示、工具定义、工具结果和历史都会发给 Perplexity，长内容会作为附件上传。** 别发机密。
- 带工具时，即使开了流式，也要等回答校验完才给出。不带工具时，CLI 输出多少就转发多少，不过它通常一次给整段。
- 用户消息里的图片、PDF、音频、视频会变成附件，支持 `data:`、`http(s):`、`file:` 地址。远程图片由你的电脑下载，指向本机或局域网的地址一律不取，跳转后也会重新检查。用代理时由代理解析域名，代理把公网域名解析到内网的情况拦不住。
- 工具开启时，回答里写出完整的 `<tool_call>` 示例会被当成调用或报错；单独写在反引号里的标签按普通文字处理。
- 支持 `stop`、`max_tokens`（作为指导）、`response_format`（`json_object` / `json_schema`，校验不过纠正一次）、`parallel_tool_calls` 和 `stream_options.include_usage`。`temperature`、`top_p`、`logprobs`、`seed`、各种 penalty 和 `n>1` 会被接受但忽略，因为 CLI 不提供这些控制。
- `usage` 里的 token 数是估算的，CLI 不报。
- **Computer 通道**（`perplexity-computer`）走的是 Perplexity 官方 Computer MCP（`https://www.perplexity.ai/rest/computer/mcp`，Streamable HTTP，OAuth 2.1）。它是官方给 Claude Code、Codex 等客户端用的接口，不是公开 REST API，但比网页版私有接口稳。每条消息调 `call_perplexity_computer`（Light 模式），官方 2 分钟没做完会返回 timeout，插件接着用 `read_thread` 轮询到完成；回复里的 `sources` 会附在正文后面。它**不支持** OpenAI 的 tools 参数（Computer 用它自己的沙箱工具），也没有增量流式。官方 `usage_get` 只报「付费积分余额」，GitHub 奖励这类免费额度不在里面，所以用量卡片里的数字可能是 0.00，以网页「用量与积分」为准。
- **网页版通道**（`perplexity-web`）走的是 `https://www.perplexity.ai/rest/sse/perplexity_ask`，这是网页前端自己用的接口，不是公开 API，Perplexity 随时可能改；改了就需要更新插件。它只收纯文本、没有附件，所以图片/PDF/超长文档在网页版通道下不支持；每轮把整段对话重新发一遍，长对话更费额度；流式是等整段答案回来再一次性给出。模型列表是内置的 14 个常用网页版模型 id，不随网页改版自动更新。

---

## 常见问题

- **提示找不到 CLI（`cli_missing`）**：确认已经装好官方 CLI，或者用 `magpie plugin options perplexity-bridge '{"bin":"/你的路径/perplexity"}'` 告诉插件它在哪。
- **提示未登录（`sign_in_required`）**：在终端跑一次 `perplexity login --account-only`。
- **看不到模型**：先在终端跑 `perplexity computer models` 确认账号能用；列表有 30 分钟缓存，重启 Magpie 或等一会儿会刷新。
- **想让它忘掉之前聊的**：删掉 `~/.cache/perplexity-bridge/sessions.store`（以及同目录的 `models.json`）即可。
- **回答很慢**：首轮通常要几十秒，续接会话只要几秒；超长输入会更久（见上面的实测表）。

---

## 致谢与来源

- 本插件的代码来自 [ly6656/magpie-perplexity-cli](https://github.com/ly6656/magpie-perplexity-cli)（MIT 协议），按原样复制过来，只改了插件名、供应商 ID、缓存目录和这份说明；后续优化在此基础上进行。原项目作者与贡献者（含 AI 助手 Alma）的署名保留在 [LICENSE](LICENSE) 里。
- 感谢 [ly6656](https://github.com/ly6656) 把这么完整的实现开源出来。

---

## 开发者

- 语法检查：`npm run check`
- 测试：`npm test`（`node --test`，用假 CLI / 假 fetch，不联网；121 个用例）
- 目录结构：
  - `index.mjs`：插件入口，向 Magpie 注册供应商、模型、登录与用量卡片
  - `chat.mjs`：OpenAI Chat Completions 接口 → 一次 CLI 运行（含流式、工具调用、JSON 格式、媒体回传）
  - `cli.mjs`：启动官方 CLI、解析 NDJSON 事件、并发排队、超时与取消
  - `guard.mjs`：逐个事件判断云端在干什么，越界就停
  - `prompt.mjs`：把 OpenAI 请求打包成给模型的文本提示；太长时生成带校验码的附件与分页阅读指引
  - `sessions.mjs`：会话匹配与续接（比较历史差异、告诉模型哪里变了）
  - `toolcalls.mjs`：`<tool_call>` 文本 → 标准 `tool_calls`，以及参数 JSON Schema 校验
  - `media.mjs`：图片/文件/音视频 → CLI 附件（含外链下载的地址安全检查）
  - `web.mjs`：网页版通道（免费账号）——读 Chrome Cookie、调 `perplexity_ask` SSE、解析答案、映射限流/登录失效错误
  - `mcp.mjs`：Computer 通道——OAuth 2.1（发现、动态注册、PKCE 授权、换令牌、续期）与 MCP Streamable HTTP 客户端（initialize / tools/call / 进度通知 / read_thread 轮询）
  - `cli-config.toml`：只给本插件用的 CLI 配置（不碰 CLI 自己的配置）
  - `index.mjs` 同时导出三个插件函数：默认导出 `PerplexityCliPlugin`（CLI 通道），具名导出 `PerplexityWebPlugin`（网页版通道）与 `PerplexityComputerPlugin`（Computer MCP 通道）；Magpie 会把模块里每个导出函数都当成一个供应商来加载

## License

[MIT](LICENSE)

---

## English

**perplexity-bridge** is an unofficial Magpie provider plugin that runs the official [Perplexity CLI](https://github.com/perplexityai/perplexity) installed on your Mac and exposes its models to Magpie as `perplexity-bridge/<model>` on the OpenAI-compatible Chat Completions endpoint.

It ships **three providers** from one package:

- **`perplexity-computer` (free accounts with Computer credits, recommended)** — the official Perplexity Computer MCP endpoint over OAuth 2.1 (PKCE + dynamic client registration), scope `asi:query`. One-click consent in the browser; tokens kept by Magpie and refreshed automatically. Each message calls `call_perplexity_computer` in Light mode (the only mode a free account gets), polls `read_thread` when the call times out, continues the same thread via its `thread_id`, and appends the returned sources. Spends Computer credits (the GitHub verification bonus works) instead of the web search allowance. Text only, no client-side tool calls, no incremental streaming.
- **`perplexity-web` (free accounts, fallback)** — talks to the perplexity.ai web endpoint with the session cookie from your local Chrome (one-click sign-in, macOS Keychain read once) or a pasted cookie. Text only, streaming arrives as a whole answer, tool calls via the same text protocol. Shares the free account's daily search allowance (~20 answers), so it returns `rate_limited` once that is used up. No official CLI needed.
- **`perplexity-bridge` (Pro / Max / Enterprise)** — runs the official Perplexity CLI: resumed cloud sessions, vision and files, long-input attachments with read-check codes, generated media inline, incremental streaming.

It does not provide an account and never reads the CLI's sign-in files — the CLI handles its own login. Your prompts use your own Perplexity account's usage and credits. **Use at your own risk.**

### Requirements

- Magpie
- The official Perplexity CLI, signed in with an account that can use it
- macOS (Apple silicon). Linux may work but is untested; Windows is not supported.

### Install

```sh
curl -fsSL https://releases.perplexity.ai/install.sh | sh   # 1. official CLI
perplexity login --account-only                             # 2. sign in the CLI
magpie plugin add perplexity-bridge                         # 3. add the plugin (npm)
magpie plugin login perplexity-bridge                       # 4. check the CLI login
```

From GitHub instead: `magpie plugin add github:DaBinBinah/perplexity-bridge`. From a local checkout: `magpie plugin add /path/to/perplexity-bridge`.

### What it does

- **Same conversation, continued.** Later turns resume the same cloud session and send only new messages; up to 64 sessions are kept for one hour, compressed, mode 600, under the cache directory.
- **Vision and files.** Images become real vision input; PDFs, audio and video are ingested by the cloud's own file reader. `data:`, `http(s):` and `file:` URLs are supported.
- **Client-side tools.** The model writes `<tool_call>` blocks; the plugin turns them into standard `tool_calls` and your client decides whether to run them. The plugin never runs model-written commands, and cloud-side shell execution is stopped outright.
- **Generated media.** Images come back inline as data URLs, other files as download links.
- **Long input.** Content over about 36,000 characters rides one text attachment with planted read-check codes; the answer must echo them, or it is retried once and then refused.

### Options

| Option | Env | Default |
| --- | --- | --- |
| `bin` | | `~/.local/bin/perplexity` |
| `pplxHome` | `PPLX_HOME` | the CLI's own default (`~/.perplexity`) |
| `maxConcurrent` | | `2` |
| `timeoutMs` | | `600000` |
| `stopOnCredits` | | `false` |
| `sessionStore` | | `~/.cache/perplexity-bridge/sessions.store` |
| `contextChars` | | `2000000` |

Set them with `magpie plugin options perplexity-bridge '<json>'`.

### Known limits

- Tool calling is a text protocol, corrected once and then reported as an error.
- Your prompts, tool definitions, tool results and history go to Perplexity; long content is uploaded as an attachment. Don't send secrets.
- With tools, the reply is held until checked, even when streaming.
- `temperature`, `top_p`, `logprobs`, `seed`, penalties and `n>1` are accepted and ignored; `usage` token counts are estimates.
- Measured reliable input ceilings: 4.5M characters for Claude Opus 5.6, 3M for others; higher values are opt-in via `contextChars`. Over the limit returns `context_length_exceeded`; nothing is cut.

### Credits

Based on [ly6656/magpie-perplexity-cli](https://github.com/ly6656/magpie-perplexity-cli) (MIT), copied as-is with the provider renamed to `perplexity-bridge`, cache directories renamed, and this README rewritten. Original authors and contributors are credited in [LICENSE](LICENSE).
