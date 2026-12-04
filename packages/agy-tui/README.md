# agy-tui

用 agy 自己的交互界面（TUI）跑 Antigravity 的模型。每个请求都会在 magpie 提供的终端里（`magpie tui-helper`）启动真正的 `agy`，像人一样把对话粘贴进它的输入框，再从 agy 自己写的对话记录里读出回答。插件本身不调用 Google 的任何接口，全部由 agy 完成，和人在 agy 的提示符前打字一样。

**[English → README.en.md](README.en.md)**

## 用法

1. 安装 [Antigravity CLI](https://antigravity.google/docs/cli)（`agy`），需要 1.5.19 或更新；更旧的 agy 会被拒绝，并提示「Update agy」，登录时会提示运行 `agy update`（1.5.0 之前的 agy 没有 `agy acp --login`）。
2. 在 magpie 的插件页安装本插件，然后在 Providers 里添加 **Antigravity (agy TUI)**，选「使用 Google 登录」：magpie 打开 agy 的登录链接，把页面上显示的代码粘贴回来即可。
3. 模型列表来自 `agy models`：登录时问一次，存在账号目录里，之后只在你刷新列表时再问。
4. `agy models` 里按思考档位分成几个的模型（`claude-opus-5-5-low`、`-medium`、`-high`）只列一次，即 `claude-opus-5-5`，档位作为它的 variants。请求按 agent 要的档位（reasoning effort 或 thinking level；模型没有这一档时取最接近的，一样近取高的）运行 agy；没说档位时用 `high`，这是 Antigravity 自己默认的档位（没有 `high` 的模型用最高档）。以前选过、或在 agent、路由组里写的带档位 id 依然可用，跑的还是那一档。只有一个档位的模型和 Orchestrator 照 agy 列出的样子列。下次登录或刷新列表时才会合并。
5. 额度：在 magpie 里刷新这个账号的额度卡片或行时，插件用 agy 自己的 `agy usage --output-format json`（agy 1.5.22 起有）在账号的 home 里读出额度，和 agy-cli 插件读法相同：每个池子（Gemini、Claude & GPT）的 5 小时和 7 天窗口，以及各模型对应的池子。magpie 不会自己去读。更旧的 agy 会提示更新（`agy update`），不会改用打印模式。

每个账号都有自己的 home（`~/.local/state/magpie-agy-tui/accounts/<id>`），agy 的登录信息以文件形式存在那里。你自己的 `~/.gemini`、skills 和 MCP 服务器都不会被用到，也不会被改动。

agy 运行的是它的默认 agent，不用自定义 agent（`--agent`）：agy 1.5.17 起，自定义 agent 的会话大约按 4 倍额度计费。每轮的临时目录里放一个 `AGENTS.md`（让模型只用文字回答）、一个 `.agents/skills.json`（不加载 agy 自带的 skills），以及一个 PreToolUse hook（`.agents/hooks.json`），拒绝 agy 自带工具的所有调用。agy 启动时还带上拒绝其文件、命令和 URL 工具的权限规则（`--settings` 的 `permissions.deny`）：hook 没给出决定的调用会被直接拒绝，而不是停在 agy 的确认提示上等一个不会来的批准。规则管不到的，agy 才会在自己的界面上问：它的 `ask_question` 工具、是否信任这个目录、某个批准。插件从不回答这些，所以 agy 无论在启动时还是在一轮中停下来问，请求都会立即以错误（502）结束，并带上 agy 问了什么，不会一直等到超时。

## 工具

请求里的工具（`tools`，function 工具）通过 magpie 的工具服务器（`magpie mcp-helper`，由 `tui-helper` 启动）交给模型：agy 把它们列为 `mcp_magpie_<name>`，hook 只放行这些。模型调用其中一个时，响应就以这个工具调用结束（`finish_reason: "tool_calls"`，流式和非流式都一样），agy 保留这一轮，等待带着调用结果的请求（`role: "tool"`，按 `tool_call_id` 对应），然后在同一个 agy 里继续回答。如果结果来时这一轮已经不再等待（默认 10 分钟），就开一轮新的，把对话连同其中的调用和结果整理成文字输入进去。工具服务器的配置放在本轮自己的 HOME 里，其余部分链接到账号的 home，所以同一账号的多轮可以同时运行，账号的 `mcp_config.json` 也不会被改写。`tool_choice: "none"` 时不提供工具。agy 的函数名最长 64 个字符，加上 `mcp_magpie_` 之后放不下的工具名（比如 Claude Code 插件的 MCP 工具 `mcp__plugin_<插件>_<服务器>__<工具>`），会换成由原名开头、整个名字的哈希和原名结尾组成的短名交给 agy，描述开头写明原名；模型调用短名时，响应里的工具调用还是原名（0.1.19 起；之前整个请求返回 400）。工具结果里的文字原样交给模型，图片（data: URL）作为图片交给模型。

## 限制（v0.1）

- 图片（PNG、JPEG、GIF、WebP、BMP、TIFF、SVG，每张不超过 10 MB）和视频（MP4、MOV、WebM、AVI，每个不超过 50 MB）以 data: URL 内联发送，会像拖进 agy 输入框的文件一样作为附件交给 agy：正是 agy 1.5.19 输入框能附加的类型，大小限制也和 agy 自己的一样。图片适用于 Gemini 和 Claude 模型，视频只适用于 Gemini 模型。每个文件写进本轮的临时目录，随目录一起删除。文件的路径每次最多粘贴 20 个，每批都等 agy 附加好再贴下一批：agy 会把超过 20 行的粘贴折叠成 `[Pasted text #1 +21 lines]`，这样的粘贴什么都不附加（0.1.30 起；之前 21 个及以上的文件一个都附加不上，返回 502）。
- 其它 agy 输入框不能附加的内容会被拒绝（400）并说明是什么，不会被悄悄丢掉：PDF、音频、文本或代码文件、HEIC、文件链接（而不是文件本身），以及发给 Claude 模型的视频。这类拒绝带有 `X-Magpie-Shape-Refused: 1`：在 magpie 的路由组里，组会接着问下一个成员（比如 agy-cli），而不是停在这里，agy-tui 也不会因此被歇下。请求本身有错（没有消息、工具重名、工具名里有非法字符等）时不带这个头，组照旧在这里结束。
- 一段对话在 agy 自己的会话里接着进行。一轮得到回答后，会保留它的 agy 会话；这段对话的下一个请求（同样的消息、这条回答，再加上用户的新消息）用 `--conversation` 接着这个会话，只输入新的消息。不管对话已经多长，模型拿到的都是完整的、按轮次组织的之前的对话，会话太长时由 agy 自己压缩。其他请求会开一个新的 agy 会话，把最后一条消息之前的对话整理成文字粘贴进去：新的对话、客户端压缩过、改过或分叉的对话、客户端改过的回答、回答之后出现的系统消息，以及工具调用的结果（它会回到发起调用的那个 agy 里继续）。会话在最后一次回答后保留 24 小时，每个账号最多 32 个（先删最早的）；会话列表放在账号目录里（`agy-tui-conversations.json`），只有哈希和 agy 的会话 id，没有对话内容。每次请求系统指令都会变的对话，总是整段粘贴。
- agy 一条消息最多收 192,000 字节，超出部分会被替换成 `<truncated N bytes>`。180,000 字节以内的对话作为一条消息粘贴。更长的对话，或者最新一条消息单独就超过的，会写进 agy 自己的会话存储，成为一个会话（之前的每一轮是一个步骤，很长的用户消息拆成连续几个步骤），再用 `--conversation` 启动 agy，只输入最新的消息。agy 会把这些步骤按原本的轮次发给模型，所以不管对话多长都不会丢内容。这需要支持 `--conversation` 的 agy（1.5.20 及以上），以及插件宿主里的 SQLite（Bun 或 Node 自带的）。没有这两样、设置了 `AGY_TUI_SEED=0`，或者 agy 没有接受这个会话（它的日志会写明）时，按原来的方式粘贴：最后一条消息完整保留，然后是系统指令，再从最新往前放入之前的对话，放不下的最早几轮会被省略，并留一行说明。此时最后一条消息单独超过 180,000 字节会被拒绝（400）。
- 每个模型宣告的是它在 agy 里自己的上下文窗口：Gemini 1,048,576 token，Claude Opus 和 Sonnet 5.5 1,000,000，Claude 4.6 250,000，GPT-OSS 120B 131,072（0.1.16 之前是一条消息能放下的 64K）。会话超出窗口时由 agy 自己压缩。每次响应都会带上 agy 记录的用量（`usage`：本次调用的输入、缓存读写，以及所有调用的输出和思考）。
- 流式请求边生成边返回：agy 每收到模型的一段回答就写进它自己的对话库（`conversations/<id>.db`），插件只读地读出新增的部分发出去；读不到时在一轮结束后返回完整回答。模型的思考（agy 向 Gemini 要了思考内容）同样边生成边作为 `reasoning_content` 返回，在回答之前；非流式时放在消息的 `reasoning_content` 里。回答写完就结束响应，不等 agy 退出（它退出前会先发完自己的遥测）。
- agy 启动要好几秒（用 Google 账号登录时，它先向 Google 查询账号、套餐和模型，然后才接收消息），所以每个请求都会为下一个账号、模型和工具相同的请求预先启动一个 agy，停在输入框；下一个请求来了只需输入消息。保留了会话的一轮，还会为这段对话的下一个请求预先启动一个带着这个会话的 agy。每种组合最多留一个（总共最多三个），最多等 10 分钟；设置 `AGY_TUI_SPARES=0` 就改回请求来了才启动 agy。
- 需要 magpie 0.1.5538 或更新（`tui-helper` 及其工具服务器从 0.1.5217 起有；0.1.5537 让按档位区分的旧模型 id 继续可用，0.1.5538 在你刷新时读额度）；magpie 太旧时，带工具的请求会说明运行这个插件的 magpie 需要哪个版本（作为远程 magpie 使用时是服务器上的那个；Docker 镜像不会自己更新，插件却每小时更新）。Windows 尚未测试。

## 选项（环境变量）

通过负载均衡使用时，每个请求都应携带对话历史。接单实例如果找不到对应的终端或已保存会话，会用请求携带的消息和工具结果重建。长对话会在支持时写入 agy 的会话存储。切换实例后的首次生成可能需要重新读取上下文。

agy 日志确认同一批工具调用、且所有回调均已到达时，插件可以一次交付整批调用，并接受乱序返回的结果。客户端设置 `parallel_tool_calls: false` 或 agy 逐个提供回调时，插件继续逐个交付。

- `AGY_PATH`：agy 的路径。
- `AGY_TUI_TURN_TIMEOUT_MS`：每次模型生成的时间上限，默认 15 分钟。
- `AGY_TUI_PARK_TIMEOUT_MS`：等待工具调用结果的时间上限，默认 15 分钟。
- `AGY_TUI_TRACE_RESUME=1`：记录请求 ID、续接结果，以及 agy 会话 ID 或回放原因。
- `AGY_TUI_REQUIRE_CALLER=1`：共享服务要求 Magpie 网关提供已认证的调用者 ID。每个用户使用独立的网关密钥，每个会话使用独立且稳定的 `X-Magpie-Session`。已认证请求未提供会话标识时，使用网关根据开场消息生成的对话 ID。网关版本须支持从认证身份生成 `X-Magpie-Caller-ID`；目前还没有 Magpie 版本发送这个请求头，开启后每个请求都会被拒绝。
- `AGY_TUI_ATTACH_TIMEOUT_MS`：agy 附加一批（最多 20 个）图片和视频的最长等待时间，默认 15 秒。
- `AGY_TUI_EXPERIMENTS_MS`：输入消息前等待 agy 加载实验配置的最长时间，默认 10 秒。agy 在发送第一条消息时，根据这些配置决定是否加载工作区的 AGENTS.md 规则、MCP 工具和 hook。agy 日志说拉取失败时不再等待。
- `AGY_TUI_SPARES=0`：不为下一个请求预先启动 agy。
- `AGY_TUI_CARRY=0`：每个请求都开新的 agy 会话、整段粘贴对话，不保留会话。
- `AGY_TUI_KEEP=1`：保留每轮的临时目录（包括图片和视频）和 agy 的对话记录，方便排查。
