# agy-tui

用 agy 自己的交互界面（TUI）跑 Antigravity 的模型。每个请求都会在 magpie 提供的终端里（`magpie tui-helper`）启动真正的 `agy`，像人一样把对话粘贴进它的输入框，再从 agy 自己写的对话记录里读出回答。插件本身不调用 Google 的任何接口，全部由 agy 完成，和人在 agy 的提示符前打字一样。

插件同时提供 Anthropic Messages 与 OpenAI Chat Completions 接口，SDK 对接格式为 `@ai-sdk/anthropic`。

**[English → README.en.md](README.en.md)**

## 用法

1. 安装 [Antigravity CLI](https://antigravity.google/docs/cli)（`agy`），需要 1.5.19 或更新；更旧的 agy 会被拒绝，并提示「Update agy」，登录时会提示运行 `agy update`（1.5.0 之前的 agy 没有 `agy acp --login`）。
2. 在 magpie 的插件页安装本插件，然后在 Providers 里添加 **Antigravity (agy TUI)**，选「使用 Google 登录」：magpie 打开 agy 的登录链接，把页面上显示的代码粘贴回来即可。
3. 模型列表来自 `agy models`：登录时问一次，存在账号目录里，之后只在你刷新列表时再问。
4. `agy models` 里按思考档位分成几个的模型（`claude-opus-5-5-low`、`-medium`、`-high`）只列一次，即 `claude-opus-5-5`，档位作为它的 variants。请求按 agent 要的档位（reasoning effort 或 thinking level；模型没有这一档时取最接近的，一样近取高的）运行 agy；没说档位时用 `high`，这是 Antigravity 自己默认的档位（没有 `high` 的模型用最高档）。以前选过、或在 agent、路由组里写的带档位 id 依然可用，跑的还是那一档。只有一个档位的模型和 Orchestrator 照 agy 列出的样子列。下次登录或刷新列表时才会合并。
5. 额度：在 magpie 里刷新这个账号的额度卡片或行时，插件用 agy 自己的 `agy usage --output-format json`（agy 1.5.22 起有）在账号的 home 里读出额度，和 agy-cli 插件读法相同：每个池子（Gemini、Claude & GPT）的 5 小时和 7 天窗口，以及各模型对应的池子。magpie 不会自己去读。更旧的 agy 会提示更新（`agy update`），不会改用打印模式。

每个账号都有自己的 home（`~/.local/state/magpie-agy-tui/accounts/<id>`），agy 的登录信息以文件形式存在那里。你自己的 `~/.gemini`、skills 和 MCP 服务器都不会被用到，也不会被改动。

agy 运行的是它的默认 agent，不用自定义 agent（`--agent`）：agy 1.5.17 起，自定义 agent 的会话大约按 4 倍额度计费。每轮的临时目录里放一个 `AGENTS.md`（让模型只用文字回答）、一个 `.agents/skills.json`（不加载 agy 自带的 skills），以及一个 PreToolUse hook（`.agents/hooks.json`），拒绝 agy 自带工具的所有调用。agy 启动时还带上拒绝其文件、命令和 URL 工具的权限规则（`--settings` 的 `permissions.deny`）：hook 没给出决定的调用会被直接拒绝，而不是停在 agy 的确认提示上等一个不会来的批准。只有 hook 没及时给出决定、规则也管不到时，agy 才会在自己的界面上问。遇到这样的提问，请求会立即结束，不会一直等到超时，对话也能接着进行（0.1.31 起；之前都以错误 502 结束）：
- agy 自己的提问（`ask_question` 工具）作为回复返回：模型的文字，再加上问题和编了号的选项。对话里的下一条消息就是回答，在同一个 agy 里作答：可以用选项的编号或原文，其他内容作为自填答案。有多个问题时，每个问题用一行编号的回答。和回答一起发的图片、视频不会转交。如果那个 agy 已经不在了（闲置 15 分钟，或下一个请求换了模型或工具），回答会作为一条消息进入对话。
- agy 请求批准它自带的工具（文件、命令）时，一律拒绝，从不批准，回复里会说明 agy 问了什么。只有 hook 和规则都没能拒绝这个调用时才会走到这里，而客户端替用户点"同意"并不等于用户本人同意。请求带客户端工具、且尚未向客户端输出文字或思考时，插件会用固定提示让模型改用客户端工具，最多续跑 2 次；否则对话在同一个会话里继续。
- agy 启动时问是否信任目录（启动设置里的 `trustedWorkspaces` 通常会让它不问）时，这个问题作为回复返回，你的消息先留着。回复 "yes" 就信任这一轮自己新建的目录并发出消息；其他回复则不信任，也不发送任何内容。
- agy 画出的其他选择，仍然以错误（502）结束请求，并带上 agy 问了什么。

## 工具与输出

请求里的工具（`tools`，function 工具）通过 magpie 的工具服务器（`magpie mcp-helper`，由 `tui-helper` 启动）交给模型：agy 把它们列为 `mcp_magpie_<name>`，hook 只放行这些。模型调用其中一个时，响应就以这个工具调用结束（`finish_reason: "tool_calls"`，流式和非流式都一样），agy 保留这一轮，等待带着调用结果的请求（`role: "tool"`，按 `tool_call_id` 对应），然后在同一个 agy 里继续回答。如果结果来时这一轮已经不再等待（默认 10 分钟），就开一轮新的，把对话连同其中的调用和结果整理成文字输入进去。之前的每个调用和它的结果写在一起，放在带结果的那一轮里（`[result of the assistant's call <名称> <参数> (<id>)]`），不再写进模型自己的那一轮：模型看到自己的回合里有很多这样的行，会把它当成调用工具的方式，下一个调用也写成文字（0.1.33 起；plugins#2023）。如果回答结尾仍是旧写法的调用，即单独成行的 `[called <名称> <参数> as <id>]`，每行的工具都在请求提供的工具里、参数是 JSON 对象，就作为这些工具调用返回，每个换上新的 id（0.1.33 之前种下的会话在接着用时还带着这样的行）。工具服务器的配置放在本轮自己的 HOME 里，其余部分链接到账号的 home，所以同一账号的多轮可以同时运行，账号的 `mcp_config.json` 也不会被改写。`tool_choice: "none"` 时不提供工具。agy 的函数名最长 64 个字符，加上 `mcp_magpie_` 之后放不下的工具名（比如 Claude Code 插件的 MCP 工具 `mcp__plugin_<插件>_<服务器>__<工具>`），会换成由原名开头、整个名字的哈希和原名结尾组成的短名交给 agy，描述开头写明原名；模型调用短名时，响应里的工具调用还是原名（0.1.19 起；之前整个请求返回 400）。工具结果里的文字原样交给模型，图片（data: URL）作为图片交给模型。

Messages 路径（`/messages`、`/v1/messages`）也接受没有 `type` 的客户端工具、`type: "custom"` 工具，以及 Anthropic 定义的 `bash_*`、`text_editor_*`、`memory_*` 客户端工具；Chat 路径继续接受 `function` 工具。两边都以工具调用结束响应（Messages 是 `stop_reason: "tool_use"`，Chat 是 `finish_reason: "tool_calls"`）。

`tool_choice` 支持 `none`、`auto`、`any` 和 `tool`（Chat 还接受 `required` 和指定 `function`）。`any` 或指定工具是软执行：只提供目标工具并在本轮末尾追加提示，不缓冲区输出；模型没调用时仍正常返回文字。指定未声明的工具返回 400。`output_config.format` 也通过提示词软执行，插件不校验模型写出的 JSON。`stop_sequences` 最多 8 条、每条 1–200 字符；流式输出命中后截断，返回 `stop_reason: "stop_sequence"` 并关闭终端，不保留会话或备用终端。

工具结果里的 `[attachment ...]` 占位会替换成固定的英文说明，让模型知道附件没有送达，而不是让整轮返回 400。

## 文档与安全边界

在 Messages 路径下，发送给 `gemini-*` 的内联 PDF（最新用户消息顶层或 `tool_result` 内，`base64` 且文件头为 `%PDF-`）会写入本轮私有工作区的 `attachments/<sha256 前 16 位>.pdf`，由 Gemini 直接读取原文件。发给非 Gemini 模型的 PDF 会被拒绝；历史轮次里的 PDF 只保留身份摘要，不落盘、不重新授权，冷重建时提示用户重新附上。Office 与 OpenDocument 文档（`docx`、`xlsx`、`pptx`、`odt`、`ods`、`odp`、`epub`，以及对应的宏/模板扩展名）在内存中转成正文与 Markdown 表格，内嵌图片按限额随轮交给模型。带有可读 PDF 的轮次不沿用挂起会话、历史工作区或备用终端。

安全边界：

- agy 自带的文件、命令和 URL 工具仍全部关闭，只放行客户端声明的 `mcp_magpie_*` 工具。
- 只有在最新用户消息带来可读 PDF 时，才为 `read_file` 放行本轮附件的精确绝对路径；`write_file`、`command`、`execute_url` 继续拒绝。
- Office 文件只在内存中解析；不执行宏，不展开 `<!DOCTYPE>` 里的自定义实体，不加载外部资源或外链，也不把 ZIP 条目名当作磁盘路径。包大小、条目数、单条与总解压大小、压缩比都有上限。
- 音频仍直接返回 `400 + X-Magpie-Shape-Refused: 1`，不启动 agy、不消耗额度。

## 限制（v0.1）

- 图片（PNG、JPEG、GIF、WebP、BMP、TIFF、SVG，每张不超过 10 MB）和视频（MP4、MOV、WebM、AVI，每个不超过 50 MB）以 data: URL 内联发送，会像拖进 agy 输入框的文件一样作为附件交给 agy：正是 agy 1.5.19 输入框能附加的类型，大小限制也和 agy 自己的一样。图片适用于 Gemini 和 Claude 模型，视频只适用于 Gemini 模型。每个文件写进本轮的临时目录，随目录一起删除。文件的路径每次最多粘贴 20 个，每批都等 agy 附加好再贴下一批：agy 会把超过 20 行的粘贴折叠成 `[Pasted text #1 +21 lines]`，这样的粘贴什么都不附加（0.1.30 起；之前 21 个及以上的文件一个都附加不上，返回 502）。
- 音频仍会被拒绝（400，带 `X-Magpie-Shape-Refused: 1`）并说明是什么，路由组会接着问下一个成员；Chat 路径的 PDF、HEIC 和文件链接，发给非 Gemini 模型的 Messages PDF、发给 Claude 模型的视频、`safeguards`、未支持的托管工具，以及关闭 `native_web_fetch` 时的 `web_fetch` 家族工具也一样。请求本身有错（没有消息、工具重名、工具名里有非法字符等）时不带这个头，组照旧在这里结束。
- 在 Messages 路径下，URL 或 `file_id` 引用、不支持的直接图片格式（如 HEIC）、加密文档、旧版 OLE 二进制格式（`.doc`/`.xls`/`.ppt`）、损坏或超限包以及无法识别的二进制文件不会让整轮失败，而是转成固定英文说明交给模型。
- 一段对话在 agy 自己的会话里接着进行。一轮得到回答后，会保留它的 agy 会话；这段对话的下一个请求（同样的消息、这条回答，再加上用户的新消息）用 `--conversation` 接着这个会话，只输入新的消息。不管对话已经多长，模型拿到的都是完整的、按轮次组织的之前的对话，会话太长时由 agy 自己压缩。其他请求会开一个新的 agy 会话，把最后一条消息之前的对话整理成文字粘贴进去：新的对话、客户端压缩过、改过或分叉的对话、客户端改过的回答、回答之后出现的系统消息，以及工具调用的结果（它会回到发起调用的那个 agy 里继续）。会话在最后一次回答后保留 24 小时，每个账号最多 32 个（先删最早的）；会话列表放在账号目录里（`agy-tui-conversations.json`），只有哈希和 agy 的会话 id，没有对话内容。两个请求从同一条回答接着走时（比如 Hermes 的 background review 或 `/btw` 这类旁路请求，之后是对话自己的下一轮；或者 `/rewind`），后来的那个得到这个会话：按那条回答时的样子放回，id 和文件夹不变，缓存照常命中；另一个的下一轮开自己的会话。agy 把会话 id 和文件夹写在给模型的系统指令里，换个 id 复制一份缓存就会全部失效。为此账号目录会为每条被接着走的回答保留一份会话快照（`agy-tui-snapshots/`：会话库和 brain 文件夹），每个会话一份，最多 8 份（先删最早的），超过 64 MB 的不保留；还有 agy 开着的会话不会被放回，那个请求开自己的会话。每次请求系统指令都会变的对话，总是整段粘贴。
- agy 一条消息最多收 192,000 字节，超出部分会被替换成 `<truncated N bytes>`。180,000 字节以内的对话作为一条消息粘贴。更长的对话，或者最新一条消息单独就超过的，会写进 agy 自己的会话存储，成为一个会话（之前的每一轮是一个步骤，很长的用户消息拆成连续几个步骤），再用 `--conversation` 启动 agy，只输入最新的消息。agy 会把这些步骤按原本的轮次发给模型，所以不管对话多长都不会丢内容。这需要支持 `--conversation` 的 agy（1.5.20 及以上），以及插件宿主里的 SQLite（Bun 或 Node 自带的）。没有这两样、设置了 `AGY_TUI_SEED=0`，或者 agy 没有接受这个会话（它的日志会写明）时，按原来的方式粘贴：最后一条消息完整保留，然后是系统指令，再从最新往前放入之前的对话，放不下的最早几轮会被省略，并留一行说明。此时最后一条消息单独超过 180,000 字节会被拒绝（400）。
- 每个模型宣告的是它在 agy 里自己的上下文窗口：Gemini 1,048,576 token，Claude Opus 和 Sonnet 5.5 1,000,000，Claude 4.6 250,000，GPT-OSS 120B 131,072（0.1.16 之前是一条消息能放下的 64K）。会话超出窗口时由 agy 自己压缩。每次响应都会带上 agy 记录的用量（`usage`：本次调用的输入、缓存读写，以及所有调用的输出和思考）。
- 流式请求边生成边返回：agy 每收到模型的一段回答就写进它自己的对话库（`conversations/<id>.db`），插件只读地读出新增的部分发出去；读不到时在一轮结束后返回完整回答。模型的思考（agy 向 Gemini 要了思考内容）同样边生成边作为 `reasoning_content` 返回，在回答之前；非流式时放在消息的 `reasoning_content` 里。Messages 路径的思考以 `thinking_delta` 返回，`thinking.type: "disabled"` 时不输出思考增量。回答写完就结束响应，不等 agy 退出（它退出前会先发完自己的遥测）。
- agy 启动要好几秒（用 Google 账号登录时，它先向 Google 查询账号、套餐和模型，然后才接收消息），所以每个请求都会为下一个账号、模型和工具相同的请求预先启动一个 agy，停在输入框；下一个请求来了只需输入消息。保留了会话的一轮，还会为这段对话的下一个请求预先启动一个带着这个会话的 agy。每种组合最多留一个（总共最多三个），最多等 15 分钟；设置 `AGY_TUI_SPARES=0` 就改回请求来了才启动 agy。
- 需要 magpie 0.1.5604 或更新（`tui-helper` 及其工具服务器从 0.1.5217 起有；0.1.5537 让按档位区分的旧模型 id 继续可用，0.1.5538 在你刷新时读额度，0.1.5604 起把 Messages 请求和 PDF `document` 块交给插件）；magpie 太旧时，带工具的请求会说明运行这个插件的 magpie 需要哪个版本（作为远程 magpie 使用时是服务器上的那个；Docker 镜像不会自己更新，插件却每小时更新）。Windows 尚未全面测试。

## 选项（环境变量）

在 magpie 的插件选项里，`native_web_fetch`（默认关闭）允许本轮通过本机 magpie 的环回网页抓取端点使用内置 `agy_tui_web_fetch`；`office_images_per_doc`（默认 100）与 `images_per_turn`（默认 200）限制 Office 文档与本轮提取的图片数，范围均为 0–900。也可以用环境变量 `AGY_TUI_OFFICE_IMAGES_PER_DOC`、`AGY_TUI_IMAGES_PER_TURN` 覆盖。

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
