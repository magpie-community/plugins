# agy-cli

把本机的 Antigravity CLI（`agy`）接成 Magpie 里的一个模型 provider。装好以后，
OpenCode、Claude Code 等客户端经由 Magpie 调用 agy 向本插件开放的模型，请求实际由
`agy` 进程完成。

**[English → README.en.md](README.en.md)** ｜ 来源、版权与迁移说明见 [NOTICE.md](NOTICE.md)

## 会改写历史的客户端

客户端可以把前面几轮回复折叠成摘要、压缩或改写。愿意这样做的客户端用
`x-client-history: rewrite` 声明，同时发 `x-magpie-session`，给这个会话一个自己的固定
id，每个互不相干的会话各有一个。这两个头要随该会话的每一次请求一起发：少了声明的那次请求
又会按它的开场消息归键，另起一个会话；没有会话 id 时，改写前后没有任何东西能指明是同一个
会话，声明也就不起作用。

要让这个声明到达插件，得先在 provider 上把 `X-Client-History` 列进 `passHeaders`：
Magpie 只透传 provider 的 `passHeaders` 里列出的客户端请求头，`X-Magpie-*` 是 Magpie 自己
设置的头，和认证、连接相关的头一样，永远不会列进去。Web UI 目前还没有给插件 provider 提供
这个字段，所以手工改 `~/.config/magpie/providers.json`，在 id 为 `agy-cli` 的 provider
上加上：

```json
{ "passHeaders": ["X-Client-History"] }
```

（UI 有这一项以后，在那里加也可以。）少了这一项，声明到不了插件，插件读到的头是空的，于是
按没有声明处理，照旧用开场消息归键。

声明带来一个义务：只在轮次之间改写历史，工具结果还在返回途中时不要改写。普通编辑不受影响，
结果已经交付的轮次被改写，正是这个特性要处理的情形。

带上声明后，会话 id 取代开场消息进入进程键，所以开场被改写后仍然是同一个 agy。轮次之间
历史对不上时，一个兼容的空闲 agy 会在它现有的工作目录里新开 ACP 会话：插件记下
`reason=history_replay`，把客户端当前的对话重放进新会话（同样的重放上限照旧生效），
被改写掉的轮次因此不留在 agy 的上下文里。

限制来自 agy 这一侧：进程被回收，或者指令、工具、模型有变化，都无法复用，会话会在新进程上
开始；工作目录被复用也不保证缓存命中。

客户端折叠上下文后，只有在 agy 会话离模型窗口还远时才继续用这个活着的会话：上一次回答读到的
token 一旦超过窗口减去模型输出上限后的一半（Gemini 4 Neon 是 229,376），折叠就会开新会话、
重放客户端当前的对话，客户端在接近上限时折叠腾出的空间才真正腾出来（0.1.259 起，
plugins#2490；之前 agy 的会话保留所有被折叠的轮次，在 85% 时折叠的客户端每一轮都会再折叠）。
工具回合中途减少消息数的折叠、支持 `session/resume` 时的 rebase 恢复，以及连续两轮紧接着
再次折叠（例如自定义了更低阈值的客户端）同样会开新会话，而原地清空旧工具结果（`#2205`）仍
保持原会话（0.1.260）。会话超过 65,536 token、而客户端折叠后留下的对话不到它的一半时，不管客户端
自己的窗口多大，折叠也会开新会话：Pi 在 400k 窗口下压缩到 28,702 token，原会话下一次回答仍从缓存
读了 198,994，而 Gemini 4 Hydrogen 窗口的一半是 491,520（0.1.265，plugins#2699）。

## 这是什么

插件以 Magpie provider 的形式运行。客户端发来 Anthropic Messages 格式的请求，插件把它
翻译成 ACP（Agent Client Protocol）消息，交给本机的 `agy acp` 进程处理，再把输出翻译回
流式响应。

- 底层是真正的 agy CLI，走它自带的 ACP 通道。ACP 握手里的 `clientInfo` 是本插件自己的
  包名和版本（`opencode-agy-cli-auth`），不冒充 Zed 或其它编辑器。模型请求全部经由 `agy acp`；
  额度也只经 agy 自己读（`agy usage`，旧版 agy 用 `agy -p /usage`，见「额度」），不拿 agy 存的登录令牌去直接查。
  插件自己带着账号向 Google 发的请求只有一个：登录完成时（Sign in、添加另一个 Google 账号、
  导入账号），如果 agy 存的登录里没写是哪个邮箱（没有 `id_token_email`），插件用 agy 存的
  access token 请求一次 `https://www.googleapis.com/oauth2/v2/userinfo`，只读取账号的邮箱，
  用来在 Magpie 里给账号命名。每次登录最多一次，结果不缓存，令牌过期也不为它续期；登录里
  写了邮箱时不发。插件自己装的那份 agy 的下载和更新检查（见「环境要求」）不带账号。
- 客户端自己的工具（读写文件、执行命令等）通过 MCP 暴露给模型。工具由客户端执行，结果
  回传到同一轮 agy 对话里，模型看到的是原生工具调用。
- 账号风险不由插件决定。Google 的使用政策变化时，插件无法替你保证账号不受限制。

## 与 Antigravity ACP 的区别

社区里的 Antigravity ACP（`antigravity-acp`）走的是同一个渠道：Antigravity 的模型经由 ACP。
两者的区别：

- **运行的程序**：Antigravity ACP 自己下载 Google 的 ACP 服务端（`agy_acp_server.par`，
  约 400 MB），依赖 Antigravity IDE 的登录。本插件运行 `agy` CLI（`agy acp`）：用你自己装好的；
  机器上没有时，在 Magpie 里登录会按 Google 官方安装脚本的方式装一份（见「环境要求」）。
- **会话**：Antigravity ACP 每个请求开一个新会话，把历史当作上下文带上。本插件维护一个
  agy 进程池，同一段对话复用同一个 agy 会话，重启后用 `session/resume` 接上；只有接不上时
  才重放历史。客户端中断或改写了一步（拒绝的工具调用、改过的历史），或下一条请求里没有空闲会话已经答过的一次性侧问时，也不开新会话：会话停在
  双方仍相同的那几行，用 `session/resume` 接上，只发之后的内容；相差的部分超过 64 KiB 或
  超过整段对话的一半时照旧重放。工具循环中的一步，或有历史的对话里的一条新消息，被 Antigravity 暂时拒绝
  （429、503、504）或等到超时，客户端重试或用户接着输入时也这样接上：只再发这一步的工具结果或这条消息。连续失败
  八次、连续两次超时，或重复发过的内容超过整段对话的一半时，才开新会话重放历史。客户端为了省地方，可能把旧的工具结果原地拿掉，
  只留一行方括号说明：omp 每轮结束时，同一个文件重新读过，旧的那次就换成
  `[Superseded by a newer read of this file]`，别的客户端有 `[Old tool result content cleared]`。
  只要会话里比客户端多出来的内容（各轮累计）不超过客户端对话的 25%，就照样接着原来的会话，结果仍留在会话里；
  以前每遇到一次都要把整段对话发进新会话（0.1.291 起）。超过 25% 就当作客户端在压缩对话，开新会话；换成别的内容，
  或者被拿掉的是用户、模型的话，也开新会话。判断要用插件宿主内存里的记录，重启后遇到这种改动会开新会话。agy 会把一条提示词截在 128 KiB，所以 agy 1.5.17 起，更长的重放（或很长的粘贴）
  分几条提示词发完，除最后一条外每条都在模型回答前取消，直到模型的窗口
  （`AGY_BRIDGE_MAX_REPLAY_BYTES`）；放不下的较早历史会明确告诉模型。magpie 的 image-slim 把较早的图片换成占位文字（Codex 上是整段
  view_image 结果换成一行字），或 magpie 为满足大小、图片数上限省去较早的图片，或 Hermes 把较早的工具结果里的图片换成一行字时，会话照常复用。
  工具调用还没答完时，客户端把较早的历史缩减了（折叠成自己格式的摘要、删掉较早的步骤、清空旧的工具结果）也一样：
  agy 同一次生成里排在后面的调用照常送到。
  Claude Code 用 Bash `cd` 换了工作目录，或 ToolSearch 在一轮中途加载了工具时也一样：这一轮
  在同一个会话里接着做，新工具已列出。子 agent（Task）和 Claude Code 自己的附带请求（标题、
  摘要）是各自独立的对话，各开各的会话。每开一个新会话，插件宿主的日志里会有一行
  `agy_bridge_session`，`"action":"session_new"` 并带 `reason`；`park_miss` 说明为什么没接上
  重启前留下的会话（`none`、`expired`、`work_dir`、`instructions`、`history`、`agent_mode` 等；`agent_mode` 是旧版本在自定义 Agent 上留下的会话，默认 Agent 上重开；`rebase`、`rebase_tail`、`state_busy` 是停在相同几行的会话没接上，`holder_alive` 是停下的旧 agy 在 `AGY_BRIDGE_REBASE_HOLDER_WAIT_MS`（默认 6 秒）内没退出），
  `resume_failed` 说明 agy 的 `session/resume` 为什么失败。
- **工具调用**：Antigravity ACP 把工具调用作为回复的 `tool_calls` 结束这一轮。本插件把
  客户端的结果送回同一轮 agy 对话（见下文「工具桥接」）。
- **额度**：本插件读 agy 自己的 `/usage` 报告；Antigravity ACP 读每次回复带的配额。

## 工具桥接

agy 连接 `--ide-mcp-port` 时会运行 `nc 127.0.0.1 <端口>`。插件在 agy 的 PATH 最前面放一个
私有的 `nc`，它把这条连接接到插件自己的 MCP 服务上；控制端口只监听本机回环地址，每个进程
有自己的令牌。

- 工具桥接依赖 agy 调用 `nc` 的方式。插件要求 agy 1.5.19 或更新版本，握手报告更低版本时会报错并提示升级。
- 这个 `nc` 只对插件启动的 agy 进程生效，但对这些进程来说，它替换了 agy 运行的所有 `nc`。
- 这个 `nc` 写在临时目录（`TMPDIR`，否则 `/tmp`）下一个只属于本进程的新文件夹里。临时目录挂载为 `noexec`（加固过的 `/tmp`、Docker 的 `--tmpfs`）时 agy 运行不了它，插件就改写到自己的数据目录（`$XDG_DATA_HOME/magpie-agy-cli`，否则 `~/.local/share/magpie-agy-cli`），再不行写到状态目录（`$XDG_STATE_HOME/agy-bridge`，否则 `~/.local/state/agy-bridge`）。哪里都运行不了时，带工具的请求立刻以 501 `tools_not_loaded` 失败并说明原因，不带工具的请求照常回答；把 `TMPDIR` 设为允许执行程序的目录再启动 magpie 即可（#2135）。
- agy 1.6 只在一个进程第一次开会话时启动一次工具服务，最多等 15 秒；没等到就在日志里写 `Failed to preload the ide-tools MCP server`，之后这个 agy 再也拿不到客户端的工具。插件看到这行（或自己等满 `AGY_BRIDGE_TOOL_LIST_WAIT_MS`，默认 20 秒）就换一个新的 agy 重开会话，最多再试两次；都不行才以 502 `tools_not_loaded` 失败并说明原因。
- 客户端的每个工具都带 `_meta: {"antigravity/alwaysLoad": true}` 列出。不带的话，agy 会把较大的工具改为按需加载，不放进模型的函数列表，模型就用不到它们（#989）。
- 模型一次请求多个工具时，agy 也可能一个一个发出。每个桥接工具调用前，agy 会先跑一遍自己的安全检查（`sir_flash_lite`，约 1.3–2.6 秒），等上一个工具的结果回来才发下一个。所以客户端默认会看到一连串只带一个 `tool_use` 的回复（用量里记成 0 token 的请求）。插件不会把工具改成 agy 内置工具的名字来绕过检查（#1193）。

### 批量工具调用（默认关闭）

在 Magpie 的「供应商」里编辑 Antigravity（本地 agy CLI），在「插件选项」中打开「批量工具调用」并保存。
开关对所有客户端生效。下一轮对话直接使用新设置，无需重启 Magpie 或 agy。
已开始的轮次沿用原设置，直到工具结果回填完毕。关闭时只转发实际收到的 MCP 调用，不为批处理读取会话记录。

**开启后所有已声明的客户端工具都可参与合并，包括执行命令、修改文件和调用其他 MCP 工具。**
客户端可能在 agy 逐项检查前执行操作，即使 agy 随后取消或拒绝该调用，操作也可能已经生效。
仅在所有客户端都会自行检查执行权限时开启。

也可以从终端切换。先确认当前使用的插件列出了 `batch_tools`。若同时安装了多个版本，
将下列命令中的 `agy-cli` 换成当前提供服务的插件完整安装路径或包名。

```sh
magpie plugin options agy-cli
magpie plugin options agy-cli '{"batch_tools":true}'   # 开启
magpie plugin options agy-cli '{"batch_tools":false}'  # 关闭
```

收到首个 MCP 调用后，插件从当前会话的 `transcript_full.jsonl` 核对本轮新生成的完整计划，
一次可返回 2–16 个互不重复的调用。只有整批都符合条件才会合并。客户端禁止并行、工具要求顺序执行、
包含原生或托管工具、记录缺失或无法确认时，沿用原有流程。客户端应按工具调用 ID 一次交回全部结果。
插件暂存结果，等 agy 请求相同工具和参数时逐项回填。出现计划外的真实调用时，
插件按普通 MCP 调用转发。已经保存结果的调用不会因为计划记录暂时不可读而再次下发。

普通参数里提到 `.system_generated` 不会阻止合并。遇到可能引用 agy 的
`brain/<会话>/.system_generated/` 目录的调用，插件只预发它之前的调用，等 agy 实际请求时
再检查文件归属并处理。如果由插件本地读取，后续工具可以另成一批；如果需要客户端处理，
该调用可以与紧随其后的工具一起返回。继续合并前会再次核对生成标识、完整计划和调用顺序。

请在调用和结果中都保留原始 ID。整批 ID、工具名和参数对应时，可以调整调用或结果的顺序。
如果网关改写了 ID，插件会先用原有的历史匹配逻辑核对工具、参数和顺序。同名工具也可以合并。
网关在丢失 ID 后可能已按位置分配结果。若不能保证结果仍一一对应，请关闭批量工具调用。

批量匹配失败时沿用关闭批量时的结果处理和历史恢复逻辑，不额外返回批量错误。
原有的冲突检查仍生效，例如同一 ID 携带两份不同结果。只交回部分结果时，未答的实际调用
可能以原 ID 再次出现。请按 ID 补交已保存的结果，切勿重复执行操作。
当结果和新指令一起到达且 agy
尚未接收任何一项结果时，插件会尝试从批次前的已确认历史恢复。无法安全恢复时仍会回放历史。
如果 agy 在等待结果时已进入下一次生成，插件会独立核对
新计划，符合条件的后续调用可以继续合并。agy 轮询慢工具时，插件不会将轮询作为新操作预发。
如果 agy 跳过了已预发的调用，本轮仍可继续，但不会把未确认的历史保存为恢复点。

在 `[agy-bridge]` 日志中查找 `"action":"batch_tools"` 可以查看合并、匹配、回退和恢复决策。
`advanced` 表示 agy 已进入下一次生成，`skipped` 表示上一批中尚未收到实际 MCP 调用的数量。

## 功能

- **agy 开放的模型**：模型列表以 ACP 会话里 agy 给出的模型选项为准。`agy models` 列出的
  模型如果没有在会话里向本客户端开放（agy 可能只向它认可的客户端开放 Claude、GPT-OSS），
  就不会出现在列表里。空闲的账号不会自己向 Google 发任何请求：`agy models` 只在登录、
  你刷新模型列表、或还没有列表时运行；agy 开放了哪些模型来自每个请求自己的会话，另外只在
  登录和刷新时用 `agy acp` 开一个会话（不发 prompt）问一次，参数和请求的一样（关遥测、
  不载默认定制）。还不知道开放了哪些时只列 Gemini。agy 列出并开放的模型和账号档位存在会话
  状态文件旁边的 `models.json`，重启后照旧用，不再问 agy。支持本地重列的 Magpie 在插件
  升级后会从该缓存重新计算模型元数据（上下文上限、输入能力等），不启动 agy、不读取钥匙串、
  不续期或复制登录信息。没有有效缓存，或无法确定原生账号归属时，保留 Magpie 已有列表；
  主动刷新仍会询问 agy。模型和思考等级可以在会话中切换，
  历史保留。`agy models` 带 `--settings '{"modelProvider":""}'` 运行，所以
  settings.json 里的 `"modelProvider": "gemini"`（AI Studio 密钥）不影响这里的列表，
  列出的是 Google 账号的模型；AI Studio 密钥请在 Magpie 的 Providers 页加成 Google Gemini。
  Orchestrator（Neon、Carbon、Argon）在 agy 开放时一并列出（0.1.244 起）：它的规划模型与
  Gemini 4 Hydrogen 之间仅通过会话内的 `exit_plan_mode` / `enter_plan_mode` 交接，不直接碰磁盘；
  本插件在 Orchestrator 会话中额外放行这两个切换工具，其余读写文件和命令仍全部走客户端的工具。
- **流式输出与思考摘要**：思考摘要以 `thinking` 块返回，设置 `AGY_BRIDGE_THINKING=0` 可关闭。
- **图片输入**：支持内联 base64 的 PNG、JPEG、GIF、WebP。需要 agy 1.5.0 或更新版本，
  因为图片能力要由 ACP 服务端声明。工具返回的图片（如 `read` 读到的截图）也作为提示里的
  图片交给 agy：走 MCP 的话，agy 会把它存成文件，模型看不到。agy 一次提示最多收 30 MiB 图片（按解码后
  的大小），所以提示只带最新一条消息的全部图片，以及更早图片里最新的三张（合计 4 MiB 以内），总量
  控制在上限的 80% 以内；更早的每张换成一行说明（0.1.266）。
- **视频与音频输入**（Gemini 型号）：支持内联 base64。agy 的 ACP 提示带不了这两种，所以
  每个都写到会话目录的 `attachments/<sha256>.<扩展名>`，再请模型用 agy 自己的 `view_file`
  读取，Gemini 由此拿到画面和声音。只有带着视频或音频的对话才有 `view_file`，其余时候
  agy 的工具都关着。视频或音频给的是 URL，或发给 Gemini 以外的模型时，返回 HTTP 400。
  `count_tokens` 把一段视频或音频按一张图片计数，长片段会少算。
- **PDF 输入**（Gemini 型号，0.1.189 起）：直接附在消息里的 PDF（base64）和视频一样写到
  `attachments/<sha256>.pdf`，由 agy 自己的文件读取工具交给 Gemini。发给 Gemini 以外的模型
  时返回 HTTP 400。
- **工具调用**：支持并行和连续调用。运行超过 150 秒的工具会先收到 "still running" 的
  占位响应，真正的结果送达后继续同一轮对话，每个调用只在客户端执行一次。
- **会话续接**：每轮结束后记录会话，工具循环进行中的每一步也记录。重启 Magpie 或插件后，
  只要历史和指令的哈希一致，就用 `session/resume` 接上上下文；工具循环中途重启时只发送
  这一步的工具结果，不会把整段对话再发一遍。切换模型（Claude Code 的 `/model` 会连带改掉系统提示里的
  模型那一行）也留在同一个会话里：agy 原地换模型，只有新模型的第一轮读上下文时没有缓存。agy 的提示缓存跟着它运行的目录走，所以接上的会话
  回到原来的临时目录里运行，缓存照样命中。状态文件只存会话 ID、哈希和这个目录，不存消息原文。
- **隔离运行**：桥接在临时工作区启动 agy 的默认 Agent，不传 `--add-dir`，也不加载全局 MCP
  配置。模型仍能看到 agy 的内置工具。工作区钩子允许客户端 `ide-tools` 调用，有音频或视频时
  也允许 agy 的 `read_file` 或 `view_file`。桥接仍检查权限。客户端工具在客户端自己的权限下运行。
  agy 给模型的函数名是 `mcp_ide-tools_<工具名>`，最多 64 个字符；超过 50 个字符的工具名（比如
  Claude Code 插件的 `mcp__plugin_<插件>_<服务器>__<工具>`）以一个 50 个字符的名字交给 agy（整名的哈希加名字末尾），
  调用和权限请求再换回客户端自己的名字（0.1.248 起）。
- **助手预填**：以 assistant 结尾的预填请求（SillyTavern 预设、继续写、bot 框架）不再
  400 拒绝：预填留在本轮并渲染为续写载体，会话跨轮保持对齐，见下文「助手预填」。
- **原生联网搜索**（0.1.203 起）：客户端请求里带了 Anthropic 的 `web_search` 工具时，模型用 agy 自己的
  `search_web` 搜索，和 agy 自己搜索时一样，搜索由 agy 在 Google 那边完成，插件不直接请求 Google。只有这样的会话里
  工作区钩子才放行 `search_web`。客户端收到的是 Anthropic API 回答这个工具的样子：`server_tool_use` 和
  `web_search_tool_result`（结果从 agy 保存的搜索步骤里读出，链接是 Google 的跳转地址），`usage.server_tool_use`
  里计数。需要 Magpie 告诉插件它不会自己挑 agy-cli 替别的模型搜索（`magpie.askedOnlySearches`）；更早的 Magpie
  仍替它搜索。Magpie 设置里仍可以手动把 `agy-cli/<模型>` 选为模型搜索器。`allowed_domains` / `blocked_domains`
  和 `max_uses` 不检查。`AGY_BRIDGE_NATIVE_SEARCH=0` 关掉。
- **原生搜索附带网页抓取（可选，默认关闭）**：`agy` 没有读网页的工具。在 Magpie 的
  **Providers › Antigravity (local agy CLI)** 里开启 **「原生搜索附带网页抓取」**（或运行
  `magpie plugin options agy-cli '{"native_web_fetch":true}'`，或设 `AGY_BRIDGE_NATIVE_WEB_FETCH=1`）后，
  用 `search_web` 回答客户端联网搜索的会话同时得到一个 `web_fetch` 工具，由 Magpie 自己的网页抓取执行
  （只访问公网地址，不经过 Google 账号）。客户端只提供了搜索时，抓取的块不发给它；客户端自己带的
  `web_fetch_*` 工具按它的声明执行（`max_uses`、域名、`max_content_tokens`），块照常发给它。开关关着时，
  客户端的 `web_fetch_*` 被略过。一次调用最多 10 个网址；一轮同时抓 4 个、最多 20 次（客户端的工具写了
  `max_uses` 时用它的），模型同时发几个调用都按一轮合计，可用 `AGY_BRIDGE_NATIVE_FETCH_MAX_URLS`、`AGY_BRIDGE_NATIVE_FETCH_CONCURRENCY`、
  `AGY_BRIDGE_NATIVE_FETCH_MAX_USES` 调高。每页默认 20,000 字符（一次多个网址时平分，`max_chars` 和 `offset`
  可以多读）。`agy` 会把超过约 10 KB 的工具结果截短并整份存盘：这类会话里，钩子只放行 `read_file` 读本会话
  存下的那个文件，模型可以接着读。客户端只带 `web_fetch_*`、不带搜索时不属于这类会话：每次拿到 7,500 UTF-8
  字节，并给出续读用的精确 `offset`，除非它自己有读文件或命令行工具（Claude Code、Codex、OpenCode）。抓取调用
  Magpie 本机回环地址的 `/mcp/magpie/web-search`：回环调用无需也不发送网关密钥，不读取 `caller-keys.json`；
  非本机地址必须用 `AGY_BRIDGE_SEARCH_URL` 显式指定，且只发送显式设置的 `AGY_BRIDGE_SEARCH_KEY`。
  `allowed_domains` / `blocked_domains` 只检查请求的网址，不检查跳转后的地址；`web_fetch` 可以读模型写出的任何
  公网网址（Magpie 的抓取会拒绝私网和回环地址）。
- **批量联网搜索已移除（0.1.213）**：「批量联网搜索」开关（`hosted_search`、`AGY_BRIDGE_HOSTED_SEARCH`）原本让
  Magpie 自己的搜索服务一次回答多条查询；模型现在用 `agy` 自己的 `search_web` 搜索，这个开关不再需要。之前开着
  的设置会被忽略：在声明了 `magpie.askedOnlySearches` 的 Magpie 上，客户端的联网搜索由上面的原生联网搜索回答
  （要读网页请开启「原生搜索附带网页抓取」）；更早的 Magpie 仍替模型逐条搜索。
- **网页搜索**：给 Magpie 的网页搜索提供 `agy-cli:agy`（`magpie search add agy-cli`），
  用的是 agy 自己的 `search_web`。插件开一个默认 Agent 会话，工作区钩子只允许调用
  `search_web`，从 agy 保存的搜索步骤里读出摘要和来源，然后取消这一轮，模型不写回答。搜索由 agy 在
  Google 那边完成，插件不直接请求 Google。每条结果的标题是来源的域名，链接是 Google 的
  跳转地址（agy 给出的就是这样），正文是摘要里引用这个来源的句子。按账号搜索时，用的是
  这个账号的 agy 登录。`search_web` 失败、没有运行，或运行了但没留下可读的来源时，
  搜索返回错误并说明是哪一种（0.1.160 起）。agy 没有搜索、而是以它自己的提示结束这一轮时，错误带上提示对应的
  状态：额度或 AI 积分用完为 429（agy 给出恢复时间时作为 `retryAfter`），未登录为 401，账号被停用、待验证或
  被拒绝为 403，繁忙为 503。遇到 401、403、429 时，Magpie 会让这个账号暂停搜索，改用下一个账号（0.1.170 起）。
- **额度查看**：在 Magpie 里查看 agy 订阅的用量窗口。每个模型的窗口（它所在额度池用得最多的那个）也是 Magpie 路由给这个模型排账号的依据：路由组按剩余额度排它，额度池用完的模型会让给下一个成员。agy 列出、但没有哪个池子点名的模型（Gemini 4 Neon）算进列出同一家模型的那个池子（0.1.268 起）。agy 的 `/usage` 报告不带账号套餐；套餐取自 agy acp 开会话时报的档位（g1-ultra-tier 和 g1-ultra-lite-tier 为 Google AI Ultra，g1-pro-tier 为 Google AI Pro；agy acp 给的名字是套餐名加后缀时（如试用或赠送账号的「Google AI Pro · Trial」）保留这个名字（0.1.251 起）；其他档位用 agy acp 给它的名字），所以一个账号升级后，从 Antigravity 插件搬来时记下的旧套餐会换成新的（0.1.208；其他档位自 0.1.235）。没有名字的档位不显示套餐。
- **登录时的套餐**：Google 登录和文件导入成功时，如果已识别账号档位，插件会在 `metadata.plan` 中返回套餐名称。此信息来自已有的 ACP 模型检查，不会额外查询额度。若档位未知或登录完成时尚未返回，则省略该字段。后续读取额度时仍可补充已识别的套餐。

## 助手预填（assistant prefill）

客户端的请求以一条**纯文本 assistant 消息**结尾时（SillyTavern 预设的预填、
「继续写 / Impersonate」、bot 框架的拼装），旧版会直接 400 拒绝。现在这段
预填被当作本轮的一部分：

- 预填留在本轮尾部，会话账本（expectedMessages，客户端原字节）与客户端自己
  的历史跨轮对齐——预填轮之后会话照常复用，不再整段重放；
- 预填文本渲染为一条续写载体（提示行 + 原文），发给 agy 让模型从停下的地方
  接着写；
- `AGY_BRIDGE_PREFILL=0` 恢复原来的 400 拒绝；`AGY_BRIDGE_PREFILL_CARRIER_NOTE`
  自定义载体提示行。

已知限制：与 live tool_result 共存的预填、以及未应答 tool_use 后紧跟的预填仍被 400 拒绝；前面没有 user 消息的
连续 assistant 尾整段视为预填（该轮降级为新会话，下一轮自愈）；向客户端开放
哪些模型仍由 agy 决定。

## 环境要求

- Antigravity CLI（`agy`），带 `acp` 子命令。机器上没有 agy 时（比如 Magpie 的 Docker 容器里），
  Magpie 0.1.4246 起在 Magpie 里点 Sign in 会先装好它：从 Google 官方安装脚本用的同一个地址下载、
  校验 sha512，放在数据目录里（`$XDG_DATA_HOME/magpie-agy-cli/agy`，没设时是
  `~/.local/share/magpie-agy-cli/agy`；Windows 是 `%LOCALAPPDATA%\magpie-agy-cli\agy.exe`）。
  容器的数据目录在 /config 卷里，重启后还在。你自己装的 agy 优先。
- 支持 OpenCode 风格 provider 插件的 Magpie。额度查询已在 Magpie 0.1.1599 上验证。
- 默认 Agent 会话和额度查询要求 agy 1.5.19 或更新版本。额度查询在 agy 1.5.22 及以后走 `agy usage`，旧版走 `agy -p /usage`。检测到更低版本时，插件会提示更新，并在会话初始化或 `/usage` 版本检查处停止。
- **用旧版 agy 登录**：Magpie 登录前，比 1.5.19 旧的 agy 会先用 `agy update` 更新（你设置了
  `AGY_CLI_DISABLE_AUTO_UPDATE` 时不会）；更新不成时，插件装一份自己的（见上）并改用它，你的 agy
  保持原样。1.5.0 之前的 agy 没有登录要运行的 `agy acp --login`；两条路都不通时，登录会说明找到的是哪个
  agy，并提示运行 `agy update`。
- **自动更新**：插件启动的 agy 进程默认带 `AGY_CLI_DISABLE_AUTO_UPDATE=true`，免得进程池里的
  多个进程同时更新同一个可执行文件。你自己在终端里运行的 agy 不受影响，照常更新。你自己设置了
  `AGY_CLI_DISABLE_AUTO_UPDATE`（包括设为 `false`）时，插件原样使用你的值。只通过本插件使用
  agy 的话，请定期在终端里运行一次 `agy` 让它更新：版本过旧本身也更显眼。插件自己装的那份由插件
  保持最新：启动一分钟后查一次，之后每 6 小时查一次，有新版就下载、校验、试运行后替换；你设置了
  `AGY_CLI_DISABLE_AUTO_UPDATE` 时不更新。

## 安装

Magpie 不再向新用户提供本插件：它没有发布到 npm，所以在「插件」页的「发现」里找不到，`magpie plugin add`
也会拒绝安装。新用户请改用 [Antigravity (agy TUI)](../agy-tui)：在「插件」页安装，或在终端运行：

```sh
magpie plugin add @magpie-community/opencode-agy-tui-auth
```

已经装了本插件的可以继续用，新版本由 Magpie 从本仓库的 `dist` 分支更新，不经过 npm。

本插件的 provider id 是 `agy-cli`，模型写成 `agy-cli/<模型>`。默认并发 16，可在 Magpie 的 Providers 页 Concurrency 里改（0 表示不限）。

在 Magpie 里登录即可，不需要先开终端。

## 使用

1. 在 Magpie 的 Providers 页找到 `agy-cli` 并点击 Sign in。agy 已经登录时直接完成；
   没登录时插件运行 agy 自己的 Google 登录（`agy acp --login`），Magpie 打开登录页，
   登录后把页面显示的授权码（或整个页面地址）粘贴回 Magpie。Magpie 在服务器或 Docker
   里也一样。登录的有效期是 15 分钟。Google 凭据始终由 agy 自己保管（系统钥匙串），
   插件不保存；agy 列出账号的模型（`agy models`）后才算登录成功。账号在 Magpie 里以 agy
   存的 Google 邮箱命名（从钥匙串里读这一项；登录里没写邮箱时，用 agy 存的令牌问一次 Google，
   见「这是什么」）。
   要再加一个 Google 账号，点 agy-cli 的 Add another account（或 Sign in），选「添加另一个
   Google 账号」。新账号有自己的 agy 主目录（`~/.local/state/agy-bridge/accounts/`
   下），它的登录保存在那个目录里的文件中，不动系统钥匙串里原来那个账号。每个账号单独一行，
   用量分开显示，可以像其他 provider 的账号一样切换和轮换。在支持并发登录的 Magpie 上，
   默认最多可以同时发起 8 次「添加另一个 Google 账号」，分别提交授权码或取消。使用系统钥匙串的
   登录仍然一次只能进行一个。
   这样的账号运行 agy 时 HOME 是它自己的主目录，但 mise、asdf、volta、rustup/cargo、pyenv、
   rbenv、nodenv 这些工具管理器的目录仍指向你真正的 home（或你设的 `XDG_*_HOME`）：用 mise
   等装的 agy、以及 agy 运行的这类工具照常找得到（0.1.233 起；之前会报
   `mise ERROR agy is not a valid shim`，#2164）。你自己设过的 `MISE_DATA_DIR` 等变量原样保留。
   agy 自己只保存一个 Google 账号。为了让 agy 当前的账号在 agy 换登别的账号（比如在终端里）
   之后还能用，插件会把它的登录按 agy 存的原样复制一份，放到上面那个目录下它自己的主目录
   （`own…`，文件只有你自己能读）。agy 换到别的账号后，这个账号的用量、模型和请求就用这份
   复制运行 agy。系统钥匙串只读不写。0.1.113 之前就已不在 agy 里的账号没有这份复制，需要再登录一次。
   agy 存的登录可能不写是哪个 Google 账号（没有 `id_token_email`，在终端里登录有时就是这样）。
   这时 agy 自己的每个账号都用它自己的那份复制运行；有两个或更多这样的账号时，没有复制的那个
   会直接说明原因并拒绝，不会当成 agy 当前登录的账号去跑：用「添加另一个 Google 账号」把它再登录
   一次即可。用「Sign in with Google」登录的第二个 agy 账号会有自己的主目录，带一份 agy 登录的复制，
   两个账号不会再共用 agy 的同一个登录（#1599）。
   用过已退役的 Antigravity 插件（`antigravity`）的话，Magpie 的 Providers 页顶上会提示把那里的
   账号移过来，点 Move 即可；也可以在 agy-cli 的 Import accounts from a file… 里选那份登录记录
   或 agy 的令牌文件。它们本就是 Antigravity 自己的 Google 登录，每个账号放进自己的 agy 主目录，
   由 agy 检查通过后才加入，凭据不会发到别处。同一插件宿主内的文件导入请求共用验证名额，
   默认最多同时验证 4 个账号。不同请求可并发执行，各用各自的代理。账号需要不同代理时，
   请分开提交。若与正在处理的一批有相同邮箱或刷新令牌，新的一批会等它完成。每批按刷新令牌
   去重，按输入顺序返回结果。同一邮箱按顺序验证，首次成功后复用该登录。
2. 模型名写成 `agy-cli/<模型>`。agy 对同一模型不同思考等级给出的多个模型 ID，
   在这里会合并成一个模型的多个变体，请求时再映射回对应的 agy ID。
3. 在客户端里选用这个模型即可。

## 生图与改图

`agy-cli/gemini-3.1-flash-image` 是一个只出图的模型，在 Magpie 的 设置 → 图片 → 图片生成 里可选。
它接 OpenAI 兼容的 `/images/generations`（文生图）和 `/images/edits`（改图，`multipart/form-data`
或 JSON data URL 均可，最多 3 张参考图，不支持 mask），`n` 大于 1 时并行生成。每次请求起一个隔离的
`agy acp` 会话，只放行工作目录内的读文件、`image-generator` 子代理和 `generate_image`，其余工具一律拒绝；
结束后删掉临时目录和会话产物。像素尺寸和比例会折算成 agy 支持的宽高比。

## 并发

- 插件自己的进程池上限由 `AGY_BRIDGE_MAX_PROCS` 决定，默认 16 个 agy 进程。
- Magpie 的 Providers 页有单独的 Concurrency 设置，可填 0–1000，0 表示不限制。
  你在页面里改的值会覆盖 `package.json` 里 `magpie.maxConcurrency` 的默认声明（16）。
- 进程池已满、又找不到可以淘汰的进程时，插件返回 HTTP 503。建议两处数值保持一致：
  Providers 页的并发数超过进程池上限，多出来的请求就会得到 503。

## 平台

- **macOS、Linux**：支持。
- **原生 Windows**：支持 `.exe`、`.cmd`、`.bat` 的查找与启动，后台更新检查不弹控制台窗口，
  并支持 `magpie quota`。目前只有命令构造的单元测试，尚未在 Windows 实机完成端到端验证。

## 额度

```sh
magpie quota agy-cli --json
magpie quota refresh agy-cli --json
```

额度数据来自 agy 自己的 `/usage` 报告，显示的是当前 agy 登录账号的订阅窗口，按模型组
分别列出。同一组的模型共用这一组的 5 小时和每周额度，所以 Magpie 显示各组，并在「全部模型」
里列出组里的每个模型，读数是这一组用得最多的那个额度（先用完的那个；Google 自己给每个模型的
读数就是组的读数）。插件不写 Google 令牌，查询的始终是 agy 当前登录的账号。没有可测量数据的窗口会显示
"Limits not available"，而不是 0% 或 100%。

额度只经 agy 自己读：插件运行 `agy usage`（agy 1.5.22+；旧版 `agy -p /usage`），Google 看到的每个请求都是 agy 自己发的。插件不读
agy 存的登录令牌去直接请求 Google 的额度接口，也不替 agy 续期令牌（Google 已经提醒过，第三方工具
这样直接读可能让账号被标记）。agy 自己读一次要向 Google 依次请求十来次，通常 5–10 秒，
冷启动、Windows、新加的账号或网络/代理慢时更久，所以插件给它 45 秒。Magpie 一次只等 20 秒：
超过时账号显示「agy 还在读这个账号的额度」，agy 接着读完，下次刷新显示结果：三分钟内直接显示，不再运行一次 agy；
更晚时 agy 再读一次，若又慢，先显示上次读到的结果。读到的结果一直留到下次刷新取走，额度窗口重置、
超过五小时、账号登出或切换、或之后一次读取失败时作废。
45 秒内仍没读完时，账号说明 agy 自己的读取没在 45 秒内完成、通常是网络或代理慢，一分钟后再试。
agy 因地区拒绝 `/usage`（"not currently available in your location"）时，插件先问 agy acp
这个账号在哪个档位上服务。Google 可能在账号实际用的付费档位旁边，再列一个它用不了的档位（未开放地区的
免费档位）；agy 的打印模式和 `agy models` 只因这一条就拒绝，agy 的 ACP 和终端界面却照常服务这个账号。
有档位时，插件在自己的终端里启动 agy 的终端界面，带一个只用于这一次的状态栏（`--settings`，不保存），
取 agy 交给状态栏的额度后关掉 agy；不往里输入任何东西，也不发提示词。型号列表这时用 agy acp 开放的型号
（plugins#1602）。没有档位时，账号显示 agy 的拒绝原因，不显示数字。Windows 上插件没有终端可给 agy，
仍显示拒绝。

带 `printOnly` 的额度查询（Magpie 在你手动读取时发出的那一次）只运行 `agy usage`（旧版 `agy -p /usage`）：拒绝原样显示，
不为它启动 agy acp，也不启动 agy 的终端界面（plugins#1824）。agy acp 已报出套餐等级的账号（对话照常可用），拒绝会说明这一点：额度只通过 agy 的 usage 命令读取，可在 agy 自己终端界面里的 /usage 查看（0.1.241，plugins#2258）。`auth` 钩子声明 `usageCmdOnly: true`（Magpie v0.1.6021 及以后只对声明了它的插件发送该选项，yetone/magpie#9577）：带 `usageCmdOnly` 的额度查询（Magpie 对当前 agy 登录账号每 10 分钟发起的自动读取）只对插件实际选中的那份 agy（包括插件自己下载的副本）运行 `agy usage`；若该 agy 低于 1.5.22、版本未知、未找到或打开了 Antigravity 应用网关，则直接返回 `{ notRead: true }`，绝不运行 `agy -p /usage`。

Antigravity 应用的网关打开时（`~/.gemini/config/config.json` 里 `gateway.enabled`，例如 Magpie
接管了 Antigravity），agy 读同一个文件，会走网关而不是你的 Google 账号，`/usage` 只得到
`groups: []`。从 0.1.148 起，插件启动的每个 agy（对话和额度）都用不带网关的目录：登录在系统钥匙串里时
用 bridge 自己的目录；登录在 `~/.gemini` 的文件里时（没有钥匙串，或在 SSH 里）用
`~/.local/state/agy-bridge/agy-own`，它链接 `~/.gemini` 的每一项，只有 `config/config.json`
去掉了 `gateway` 和 `models`。你的 `~/.gemini` 不会被改动（plugins#1591）。

agy 的访问令牌已到期或两分钟内到期（有刷新令牌）时，插件不为额度运行 agy：agy 续期失败时
可能在浏览器里打开 Google 登录页（#1234）。账号显示「agy 的登录待续期」。你自己点的刷新（magpie 里
账号或额度卡片上的刷新按钮，或 `magpie quota refresh agy-cli`，需要 magpie v0.1.5492 或更新）照样运行
`agy usage`（旧版 `agy -p /usage`），agy 先自己续期登录，所以只用来看额度的账号也能再读到（#1923）；这时若 Google 要求重新
登录，页面会在你在场时打开。这个账号下次对话也会续期。magpie 自己发起的读取（自动切换 agy 账号）默认仍不
运行 agy，也不会为续期发任何模型请求。在此之前显示上次读到的额度。只用来看额度的账号没有别的东西会运行
agy，可以在 **Providers › Antigravity (local agy CLI)** 打开 **「后台读取时续期登录」**（0.1.211 起，默认关闭；
或 `magpie plugin options agy-cli '{"renew_in_background":true}'`、`AGY_BRIDGE_USAGE_RENEW=1`），magpie 自己的读取
也运行 `agy usage`，由 agy 续期。代价是续期失败时 Google 登录页可能在你不在时打开（Windows 上 agy 绕过插件的浏览器拦截，#1234）。

未登录的 agy 一运行就会在浏览器里打开 Google 登录页，所以插件在为额度或模型列表运行 agy 之前，
先看系统钥匙串（macOS）或凭据管理器（Windows）里 agy 存的登录，只读有没有、何时到期。没有登录、
登录已过期且无法续期、或 agy 已在这份登录上失败过时，不运行 agy，账号显示登录已过期，直到重新登录。
超时的额度查询一分钟后再试；其他失败的等 10 分钟再试，每次翻倍，最长 6 小时。

macOS 上，以 LaunchDaemon 方式运行的 Magpie 不在你的登录会话里，读不到登录钥匙串，agy 在那里也读不到。
这时 agy 自己的账号用 Magpie 窗口为它复制的那份登录（见上文）；没有复制的，账号会说明原因：
改用 `magpie daemon install`（以你自己的服务运行）或 Magpie 应用，或用“添加另一个 Google 账号”登录，
它的登录保存在文件里。

## 环境变量

插件从 magpie 的进程里拿到这些变量，所以要在 magpie 启动之前设好，改了之后重启 magpie 才生效：

- 在终端里运行 `magpie serve`：启动前先 `export AGY_BRIDGE_PRECHECK_CANCEL=0`；用 Docker 时写成 `-e AGY_BRIDGE_PRECHECK_CANCEL=0`。
- macOS 上的 Magpie 应用（从访达、程序坞或登录时打开）：运行 `launchctl setenv AGY_BRIDGE_PRECHECK_CANCEL 0`，然后退出应用再打开。写在 `~/.zshrc` 里的 `export` 到不了应用；`launchctl setenv` 在重启电脑后失效，需要再设一次。
- Windows：设成用户环境变量（系统属性 › 环境变量，或 `setx AGY_BRIDGE_PRECHECK_CANCEL 0`），然后从托盘退出 magpie 再打开。
- `magpie daemon install` 装的服务目前不会带上这些变量。只能手动编辑服务文件：macOS 是 `~/Library/LaunchAgents/com.yetone.magpie.serve.plist` 的 `EnvironmentVariables`，Linux 是在 `~/.config/systemd/user/magpie.service` 里加一行 `Environment="AGY_BRIDGE_PRECHECK_CANCEL=0"` 再 `systemctl --user daemon-reload`；然后 `magpie daemon restart`。再次运行 `magpie daemon install` 会重写这个文件，手动加的内容会丢掉。

| 变量 | 默认值 | 作用 |
|---|---|---|
| `AGY_PATH` | 按 PATH 查找 | 指定 agy 可执行文件 |
| `AGY_BRIDGE_MAX_PROCS` | 16 | agy 进程池上限 |
| `AGY_BRIDGE_THINKING` | 开启 | 设为 `0` 关闭思考摘要 |
| `AGY_BRIDGE_EFFORT` | 未设置 | 强制思考等级：`minimal` / `low` / `medium` / `high` / `xhigh` / `max` |
| `AGY_BRIDGE_MINIMAL_AGENT` | 关闭 | 已不起作用：所有 agy 会话都跑 agy 的默认 Agent，没有去掉 agy 自带提示组件的开关。设了会在日志里提示一次。见下文「精简 agent」 |
| `AGY_BRIDGE_TELEMETRY` | 关闭（agy 不上报） | 插件启动 agy 时带上 `--disable-telemetry`（agy 的 `acp --help` 没这个开关就带不上）；设成 `1` 保留 agy 自己的上报 |
| `AGY_BRIDGE_ALLOW_AGY_TOOLS` | 关闭 | 设为 `1` 让每个 `agy acp` 带 `--dangerously-skip-permissions` 启动，agy 自带的工具（shell、改文件、浏览器）自动放行，不再由 bridge 逐个拒绝 `session/request_permission`。客户端 `ide-tools` 仍在客户端自己的权限下运行。agy 的工具在 magpie 所在的电脑上以你的用户权限运行，凡是到达这个 provider 的请求都能用：另一台机器上的客户端、或持有网关密钥的任何人，都能在这台电脑上执行命令。只有你自己用时才打开 |
| `AGY_BRIDGE_SYSTEM_APPEND` | 关闭 | 设为 `1` 把客户端的系统提示词附加到 agy 自己的系统提示词后面，而不是放进第一条提示词，见下文 |
| `AGY_BRIDGE_IDLE_MS` | 600000 | 进程空闲多久后回收（会话仍可续接） |
| `AGY_BRIDGE_REUSE_IDLE_MS` | 60000 | 对话无回合在跑超过这么久即算空闲：新对话直接在它的 agy 里开会话，不再另起 agy；那个对话之后继续时，在另一个 agy 里续接自己的会话 |
| `AGY_BRIDGE_MAX_IDLE` | 2 | 最多保留几个空闲 agy 进程，其余停掉（会话保留，可续接） |
| `AGY_BRIDGE_IDLE_REUSE` | 开启 | 设为 `0` 则每个新对话都另起 agy，不用空闲的 |
| `AGY_BRIDGE_OWED_CARRY` | 开启 | 一轮里 agy 跑了、却没有算进这一轮任何一条回复的用量（客户端先走了，或者它的 agy 停了），会算到同一账号、同一模型的下一条回复上，那条回复可能属于另一个对话或另一个网关密钥。按请求单独计费时设为 `0`：这部分用量只写进日志（bridge 的 `model_usage` 行），不算到任何回复上 |
| `AGY_BRIDGE_SPARE` | 开启 | 每个账号预先启动一个备用 agy（只启动、不建会话，不发任何请求），新对话直接用它，省掉 agy 的启动时间；设为 `0` 关闭 |
| `AGY_BRIDGE_SHIM` | 自动 | Windows 上 agy 通过本插件自建的 `nc.exe` 连接桥接；杀毒软件把它当成 Netcat 隔离时，设为 `cmd` 改用 `nc.cmd`，不再构建 `nc.exe`。刚构建就被删掉时插件会自动停止构建 7 天（记在 `%TEMP%\agy-bridge-ncheld`，删掉它可立即重试） |
| `AGY_BRIDGE_STATELESS_REUSE` | 开启 | 不流式、不带工具、只有一条消息的请求（识图、起标题），在已答完一个这类请求的空闲 agy 里新开会话，省掉 agy 首次建会话的几秒；那条旧对话再有下一轮时重放历史。同一个不带工具的开头再次发来（流式或不流式），在它自己空闲的 agy 里新开会话。设为 `0` 关闭 |
| `AGY_BRIDGE_PRECHECK_CANCEL` | 开启 | 设为 `0` 时，安全初筛限流并改交复审后，本轮继续运行 |
| `AGY_BRIDGE_MAX_PARKED` | 256 | 会话恢复记录的保留上限。保存时优先保留最近的记录。填写正整数，`0` 或无效值沿用默认值 |
| `AGY_BRIDGE_RESUME_TTL_MS` | 21600000 | 回收后的会话可续接的时长（6 小时） |
| `AGY_BRIDGE_HISTORY_TTL_MS` | 172800000 | 插件自己开的 agy 会话在最后一次使用多久后从 agy 文件夹的 `conversations/` 和 `brain/` 删除（48 小时，至少是续接时长的两倍；`0` 关闭；也可用 `magpie plugin options agy-cli '{"history_ttl_ms":0}'`）。只删插件记在 `made-sessions.json` 里的会话，不删你自己在 agy 里的对话、正在用或还能续接的会话，也不删这段时间后又写过的会话（0.1.220 起，#2024） |
| `AGY_BRIDGE_STATE_FILE` | `$XDG_STATE_HOME/agy-bridge/sessions.json` | 会话状态文件路径 |
| `AGY_BRIDGE_IDE_CALL_DEADLINE_MS` | 150000 | 工具运行超过该时间仍未结束时，先返回 "still running" |
| `AGY_BRIDGE_START_TIMEOUT_MS` / `_TURN_TIMEOUT_MS` / `_TOOL_TIMEOUT_MS` | 60 秒 / 5 分钟 / 30 分钟 | 进程启动、agy 无输出、等待客户端工具结果的超时 |
| `AGY_BRIDGE_SESSION_MCP_MS` | 6000 | agy 在会话打开几秒后才加载会话的 MCP 服务器（客户端的工具也在其中），只给 5 秒。超时的话日志里会有 `Failed to preload the session's MCP servers`，这个会话的每条提示词都看不到客户端的工具（#2297）。带工具的会话发第一条提示词前，先等 agy 在日志里写出 `Preloading N MCP servers of the session`，再等这么久没有失败。失败的会话换一个新的 agy 重开，最多两次，仍失败就返回 502。这么久都没等到这一行就照常继续，这个 agy 之后不再等；之前的会话已加载成功的 agy 也不再等 |
| `AGY_BRIDGE_DETACHED_EVICT_MS` | 30000 | 客户端已断开的挂起工具回合，最多占用进程池槽位这么久 |
| `AGY_BRIDGE_MAX_PROMPT_BYTES` | 114688（112 KiB） | 一条提示词的字节预算（agy 会把一条提示词截在 128 KiB） |
| `AGY_BRIDGE_MAX_REPLAY_BYTES` | 模型窗口减去输出和 32K token，按每 token 2 字节算（插件不认识的模型为 384 KiB） | 新会话重放历史的字节预算，需要几条提示词就分几条发（agy 1.5.17 起）；超出的部分不发，并告诉模型 |
| `AGY_BRIDGE_REBASE_HOLDER_WAIT_MS` | 6000 | 停在相同几行的会话，等停下它的旧 agy 退出的最长时间；超过就在新会话里重放 |
| `AGY_BRIDGE_STRICT_REPLAY` | 关闭 | 设为 `1` 时，新会话的重放只要会省掉或截断对话的任何部分就拒绝：请求得到 400「prompt is too long」（`context_length_exceeded`，不重试），什么都不发给 agy，客户端可以先压缩，而不是让模型只看到一部分历史就回答 |
| `AGY_BRIDGE_SEED_REPLAY` | 开启 | 设为 `0` 时重放只发一条 `AGY_BRIDGE_MAX_PROMPT_BYTES` 大小的提示词，即 0.1.139 之前的做法 |
| `AGY_BRIDGE_AGENT_SUMMARY` | `full` | 设为 `short-notes` 时，Claude Code 子 agent 的进度标签（AgentSummary）改由一个不带任何工具的一次性 agy 根据简短笔记回答：任务、每一步的工具和主要参数，不含任何工具输出，最多 2 KiB。Claude Code 自己的短格式（`<task>…`）原样交给同一个 helper。不碰 worker 的会话，用量照常记录。只对 Claude Code（及 Claude Desktop）发来的请求生效 |
| `AGY_BRIDGE_AGENT_SUMMARY_TIMEOUT_MS` | 90000 | 这个一次性 agy 最多用多久 |
| `AGY_BRIDGE_USAGE_TIMEOUT_MS` | 45000 | agy 自己读额度的时间预算，最高 120000 |
| `AGY_BRIDGE_STORED_SIGNIN` | 未设置 | 设为 `skip` 时插件不读 agy 存的登录 |
| `AGY_BRIDGE_USAGE_RENEW` | 关闭（跟随 UI 开关） | 覆盖「后台读取时续期登录」开关：`1` 强制开启、`0` 强制关闭 |
| `AGY_BRIDGE_MCP_TRACE` | 未设置 | 把 MCP 通道流量写入指定文件，仅用于排查 |
| `AGY_CLI_IMPORT_CONCURRENCY` | 4 | 同一插件宿主内所有文件导入请求共用的账号验证并发上限。启动 Magpie 前设置为正整数，无效值使用默认值。 |
| `AGY_CLI_OAUTH_CONCURRENCY` | 8 | 同一插件宿主内「添加另一个 Google 账号」的并发上限。启动 Magpie 前设置为正整数，无效值使用默认值。共用系统钥匙串的登录仍一次只能进行一个。 |
| `AGY_CLI_DISABLE_AUTO_UPDATE` | 插件启动的 agy 设为 `true` | agy 自己的变量。你设置了就原样传给 agy，见「环境要求」 |
| `AGY_CLI_AUTO_COMPACT_OVERRIDE` | 插件启动的 agy 设为 `100%` | 沿用 agy-tui 的策略，让客户端按原生上下文窗口管理压缩。Neon 与 Helium 列出 1,048,576 token，输出上限仍为 65,536；agy 1.6.1+ 的 ACP 已核实上报此窗口。显式设置的值原样保留（自定义阈值仍由 agy 解释），空值恢复服务端默认压缩阈值并将 Neon 与 Helium 列为 524,288。不改变独立运行的 agy 的环境 |
| `AGY_BRIDGE_PREFILL` | 开启 | 设为 `0` 恢复对 assistant 预填尾巴的原生 400 拒绝，见「助手预填」 |
| `AGY_BRIDGE_PREFILL_CARRIER_NOTE` | 英文系统提示行 | 预填片段渲染时的提示行文本（发给模型） |
| `AGY_BRIDGE_NATIVE_SEARCH` | 开启 | 设为 `0` 时客户端的 `web_search` 不再由 agy 的 `search_web` 回答，见「原生联网搜索」 |
| `AGY_BRIDGE_NATIVE_WEB_FETCH` | 关闭（跟随 UI 开关） | 覆盖「原生搜索附带网页抓取」开关：`1` 强制开启、`0` 强制关闭 |
| `AGY_BRIDGE_NATIVE_FETCH_MAX_URLS` / `AGY_BRIDGE_NATIVE_FETCH_CONCURRENCY` / `AGY_BRIDGE_NATIVE_FETCH_MAX_USES` | 10 / 4 / 20 | `web_fetch` 的上限：每次调用的网址数、一轮内同时抓取数、客户端工具没写 `max_uses` 时每轮的次数（任意正整数，不设上限） |
| `AGY_BRIDGE_SEARCH_URL` | 自动发现本机回环 Magpie | 显式指定 Magpie 的 `/mcp/magpie/web-search` 地址（唯一允许非本机地址的方式） |
| `AGY_BRIDGE_SEARCH_KEY` | 未设置 | 显式设置非本机 `AGY_BRIDGE_SEARCH_URL` 时附带的 Bearer 密钥（本机回环调用不发送密钥，也不读取 `caller-keys.json`） |
| `AGY_BRIDGE_MAGPIE_CONFIG_DIR` | 自动查找 Magpie 配置目录 | 显式指定包含 `gateway.json` / `settings.json` 的 Magpie 配置目录 |
| `AGY_BRIDGE_FETCH_MAX_CHARS` / `AGY_BRIDGE_SEARCH_MCP_MAX_CHARS` | 20000（纯内联客户端按 7500 字节自适应） / 7500 | 单次 `web_fetch` 的默认字符预算（有读文件工具的客户端默认 20000、多 URL 平分；纯内联客户端控制在 7500 UTF-8 字节内并按码点精确计算续读 `offset`）/ 纯内联场景返回给 agy 的单条输出字节上限 |
| `AGY_BRIDGE_FETCH_TIMEOUT_MS` | 30000 | `web_fetch` 抓取一个网页的超时时间（毫秒） |

## 精简 agent（`AGY_BRIDGE_MINIMAL_AGENT=1`，已不起作用）

> 从 agy 1.5.17 起，自定义 Agent（`--agent`）开的会话按约 4 倍计额度
> （google-antigravity/antigravity-cli#1890），所以插件的每个 agy 会话都改跑 agy 的默认
> Agent：桥接指令写进会话目录的 `AGENTS.md`，`.agents/hooks.json` 里的 PreToolUse 钩子按
> 工作区的工具允许名单拦截调用。agy 仍用它自己的 `~/.gemini` 时（没有系统钥匙串、登录存在文件里，或
> `AGY_BRIDGE_GEMINI_DIR=default`），默认 Agent 会读入 `~/.gemini/GEMINI.md` 和
> `~/.gemini/config/GEMINI.md`（magpie 资料库给 agy 写的指令就在后者），以前的自定义 Agent 不读。
> 插件自己的 agy 目录（默认）里没有这两个文件。默认 Agent 没有 `excludeDefaultComponents` 这样的开关，
> 这个变量因此不再起作用，设了会在日志里提示一次（每个进程一次），去掉即可。

默认情况下，agy 用它自己的系统提示词跑每个请求，客户端的系统提示词作为
`<external_system_instructions>` 放在第一条提示词开头。Antigravity 对附加在 agy 系统提示词
后面的越来越多 agent 的提示词直接回 429（11-15 起包括 Claude Code 的 "You are an interactive
agent that helps users with software engineering tasks."，改成 "You're …" 也一样），只用 agy
自己的提示词时同一个账号能正常回答，所以默认不再用 agy 的 `systemPrompt.append`。设
`AGY_BRIDGE_SYSTEM_APPEND=1` 恢复以前的做法（agy 声明支持时附加到会话）。代价：客户端的系统
提示词和重放的历史共用同一个字节预算（`AGY_BRIDGE_MAX_REPLAY_BYTES`），agy 压缩上下文时
它也可能被概括掉。

Antigravity 对几行系统提示词（Claude Code 的计费行、Claude Agent SDK、Codex、Hermes Agent、OpenCode
和 pi 的身份句、oh-my-pi 的 RFC 2119 行）不论余量多少都回 429 "Resource has been exhausted"。插件在
agy 发出之前去掉计费那一行，其余几行换成同义的说法（"built on the Claude Agent SDK by Anthropic"、"built on GPT-5"、"RFC 2119 key words: …"、"You're Hermes Agent / OpenCode / a coding agent running in the Codex CLI"、"running within pi"），和 Antigravity 提供商的做法一样（`cloak.mjs`）。Codex 的两句 GPT-5 行（"You are Codex, a coding agent based on GPT-5"、"You are Codex, an agent based on GPT-5"）出现在用户的轮次里（AGENTS.md、`<system-reminder>`）也会被拒，所以用户轮次里也换成 "built on GPT-5"。零宽空格已经没用：11-14 起 Google 的检查会忽略它们。改写后放在第一条用户消息里（默认做法），Claude Code
的提示词能正常回答；放在 agy 的会话指令里（`AGY_BRIDGE_SYSTEM_APPEND=1`）仍然被拒。所以后者回的 429 报成针对
提示词的 400，前者报成限流，客户端可以重试，或交给别的账号。两种情况都在第一次被拒时就结束本轮：agy 1.5.13
起会静默重试几分钟（约两分半内 8 次），只写在它的日志里，所以插件在提示词运行期间读这份日志，不再等 agy 放弃。

DeepSeek Harness 的 `@` 路径说明段（"Tokens prefixed with @ are paths…"）也和 Antigravity 提供商一样
换成同义的说法再发：原文照发时 `gemini-4-argon` 大多很快答完、不思考、只走一步（#1028）。
DeepSeek Harness 的第一句 "You are an AI agent powered by DeepSeek Harness."（#1171）和它 Web GUI 段里的
"The browser provides no implicit DOM, route, or screenshot context."（#1105）原样发出也会被回 429，
分别改成 "You're …" 和 "The browser gives …" 再发。

WorkBuddy 的第一行 "This conversation is powered by <模型>"（#1871）不论写的是哪个模型，在系统提示词
和用户轮次里都会被回 429。插件把整行（模型名和后面的标注）换成 "This conversation is powered by an AI
model." 再发，系统提示词、用户轮次和工具结果里都一样。

agy 会把提示词里任何位置的命令名当成用户在运行这个命令：前后是空白（或在开头、结尾）的 `/learn`
（或 `/plan`、`/goal` 等，以及会话自己的技能）会让 agy 把这个命令的整段说明加进本轮。系统提示词或技能
列表里提到命令名，比如 Cindy 的 "invokes /learn or /skill:learn in Pi"，曾让每一轮都启动 agy 的
`/learn`（#1294）。所以插件交给 agy 的所有内容里，这样的命令名会在 `/` 后加一个零宽连字符（U+2060）：
agy 不再当它是命令，模型读到的还是同一个词；模型照抄它写出的工具调用，交给客户端时会去掉这个字符。路径、
URL、`/learn.`、`/Learn`、`` `/learn` `` 和 `/skill:learn` 在 agy 看来不是命令，原样发出。

## 常见排查

- **找不到 agy**：在 Magpie 里点 Sign in 让它装一份（需要 Magpie 0.1.4246 起），或设置 `AGY_PATH`
  指向可执行文件，或确认 `agy` 在 PATH 里。
- **Sign in 失败或 agy 报登录相关错误**：再点一次 Sign in 重新登录，或在终端运行一次 `agy` 登录。
- **"You do not have a valid license of this product" (#3501)**：这是 Google 拒绝了这个账号，
  终端里的 agy 本身也会这样答。插件会在 Providers 页的模型列表和请求的 HTTP 403 里写明这个原因，
  不再拿静态目录冒充账号的型号。可以试：升级 agy 后重新登录（Magpie 里点 Sign in，或终端运行
  `agy` 后 /logout 再 /login）；用个人 Google 账号（@gmail.com）而不是 Workspace 账号；如设置了
  `AGY_ADC_AUTH` 就去掉；关掉把你放到 Antigravity 未开放地区的 VPN 或代理。
- **HTTP 503**：进程池满。提高 `AGY_BRIDGE_MAX_PROCS` 和 Providers 页的 Concurrency，
  或者减少同时进行的会话。
- **额度显示 "Limits not available" 或报版本错误**：该窗口没有可测量的数据；版本错误则
  把 agy 升级到 1.5.19 或更新版本。
- **图片请求返回 HTTP 400**：当前 agy 没有声明图片能力。另外只接受
  内联 base64，URL 图片会被拒绝。
- **HTTP 400 "agy turned this request away as sent"**：agy 回了 "Invalid prompt"，拒绝的是提示本身，
  原样再发还会被拒，所以不重试，也不记在账号头上（plugins#2249）。它点名一张 agy 解不开的图片
  （如 "invalid image/jpeg payload"）时，之后每次提示都不再带这张图，原处换成一行说明：再发一次请求
  就能不带它继续，或者把图片另存为 PNG 再发。
  它说 "total inline media exceeds 30MB limit" 时，下一次请求会少带一些更早的图片：再发一次就能继续。
  若是这条消息本身的图片就超了上限，没有可省的：请少发几张或发小一点的图（这种请求发出前就会被拒，
  并指出最大的那张）。Codex 压缩对话后的那次请求里没有回答，只有它保留的用户消息（带着图片）、摘要和新消息：
  只有摘要之后的才算这条消息的图片，摘要之前的都按更早的图片处理（0.1.270 起；之前会把保留的 17 张截图
  都算进来，32 MB，请求发出前就被拒）。
- **文档**：文本文档（纯文本，或 base64 的文本/JSON/XML）按文字发过去；URL 文档发的是网址，
  由模型用工具去取。直接附在消息里的 PDF 见上面的“PDF 输入”。工具读到的 PDF 会变成一条说明，
  提示模型换个方式提取文字；其他二进制文件返回 HTTP 400 并说明原因。
- **回复里出现 "Agent execution terminated due to error."**：这是 agy 的错误标记。插件会
  从 agy 的日志中取出真实原因，并以错误结束本轮，不会当作正常回复输出。agy 1.5.8 的
  "There was a network issue connecting to the server" 和 "Your AI credits balance is
  too low to continue." 也一样（后者按额度不足报错）；`⚠ API error (attempt N)` 这类
  重试中的提示行会被去掉。agy 自己撞上输出上限后重试时，也会把三行提示写进正文
  （"Your previous response was cut off because it exceeded the output token limit"、
  它的续写指令和 "Retries remaining: N"），这三行同样会被去掉，后面模型的续写照常
  输出。agy 1.5.12 遇到格式错误的函数调用时重试的三行提示（"Your previous response
  contained an improperly formatted function call: …"、"Please retry with a properly
  formatted function call" 和 "Retries remaining: N"）也一样去掉；紧跟在另一条提示后的
  提示、额度或高负载结尾，以及回复开头被拆在两个分片里的提示，同样能认出。
  若结尾是 "This service has been disabled in this account for
  violation of Terms of Service"（agy 1.5.9 前面带 "PERMISSION_DENIED (code 403):"，1.5.10 不带），会按禁止重试的 403 语义 `permission_error` 返回，而不是
  当成正常正文。结尾是 "Verification Required"（Google 要求先验证这个账号）时也一样，
  并带上 agy 记下的验证链接；没有链接时说明去哪里验证。
  结尾是 "⚠ Individual quota reached. … Resets in 1h18m40s."（这个账号自己的额度用完）时，
  按额度不足（`rate_limit_error`，非流式为 HTTP 429）结束本轮，原文和重置时间一并带上，
  magpie 据此让这个账号歇到重置，并改问下一个账号。
  结尾是 "⚠ Third-party quota reached. Please switch to Gemini models … Resets in 3h22m19s."
  （这个账号 Claude 和 GPT-OSS 的额度用完，Gemini 的还在）时也一样结束本轮，magpie 让这个模型
  歇到重置，改问下一个账号或模型，这个账号的 Gemini 模型照常可用。
  agy 后来把这个结尾改成了 "⚠ 5-hour third-party usage limit reached. Switch to Gemini models
  or wait for your limit to reset. Resets in 4h46m34s."，同样结束本轮（0.1.253 起，plugins#2371，
  yowynn 报告）。窗口长度可能变，所以按 "⚠ N-hour … usage limit reached" 这个形状认，而且必须
  单独成行、后面没有别的内容；模型自己的话里提到 usage limit 不算。
  agy 1.6.0 的套餐额度结尾 "⚠ You've reached your Google AI Ultra quota limit. Resets 4:26 AM."
  和 "⚠ You've reached your Google AI Pro quota limit. Resets Dec 20 at 4:34 AM." 也一样结束本轮
  （0.1.269 起，plugins#2730）：重置时间按本机时间读，当天已过的钟点算明天；下面跟着的
  "Add AI credits:" 链接和 Error ID 不进报错。和 agy-tui 一样，报错末尾带上
  "(individual quota reached)"（5 小时结尾带 "(third-party quota reached)"），0.1.6659 之前的
  magpie 据此只让这个模型歇着，而不是整个 Google 账号。
  Google Workspace 席位（Gemini Teams Premium 等）的结尾 "⚠ Your usage limit has been reached.
  Contact your administrator to enable overages." 也一样结束本轮（0.1.281 起，plugins#2857，
  eveccc2010tw 报告）；它不带重置时间，报错里也就没有。
  结尾是 "⚠ Our servers are experiencing high traffic right now …"（Google 这个模型暂时没有
  余量，agy 的重试也都碰上了 503）时，按 `overloaded_error`（非流式为 HTTP 503）结束本轮，
  不让账号歇着，magpie 会再试或改问别处。（由 ifccod 发现并移植自他的补丁。）
  结尾是 "⚠ UNAUTHENTICATED (code 401): …" 或 "⚠ Authentication expired. Please log back in." 时
  （常见于长驻 `agy acp` 进程在整小时 OAuth 刷新窗口仍持有旧内存 token），若尚未向客户端发出正文或工具调用，
  插件会销毁旧进程并在新进程上自动重放一次以加载最新凭证；若仍失败或已产生部分输出，
  则以 `authentication_error`（状态码 401）结束本轮并丢弃该进程，不再当作正常回复返回。
- **安全预检限流**：只有 agy 记下初筛本身被限流（429）并改交复审时，插件才取消本轮，返回
  `rate_limit_error`（非流式为 HTTP 429），并带上初筛日志里的重置时间（如有）。如果同一轮 agy 的额度用完提示
  已带上重置时间，或重置时间在下一段到齐，就优先返回该提示。其他初筛失败只计数。有监控活动的轮次会按账号和会话记录
  初筛、复审、限流改交及其他改交的次数。
  只有一个 agy 账号时，账号歇着期间，请求会改交其他可用提供方。如果没有可用提供方，请求会直接失败，直到账号恢复。
  单账号用户可设 `AGY_BRIDGE_PRECHECK_CANCEL=0` 关闭取消，但初筛限流期间 agy 会把每一步改交大模型复审，额度消耗更快。
- **回复只有思考、没有正文也没有工具调用**（billion-context 报 "the turn degenerated
  again after the continuation nudge"）：模型的一次回复空了时，agy 会写一行
  "⚠ Model produced invalid output." 并重试；重试也空时，agy 以正常结束收尾。插件不把这样
  的空结尾当作回复交出去，而是在同一个会话里再问一次（模型手上还是完整的上下文）；
  还是空的话以错误结束本轮，magpie 会改问下一个账号，客户端重发同一请求也会接着这个会话。
  整轮什么都没有（没有正文、思考、工具调用，也没有搜索或抓取结果）的空结尾也这样处理；
  客户端已经拿到工具调用或搜索、抓取结果之后的安静结尾照常返回。
- **HTTP 409，提示工具结果与历史对不上**：通常是客户端在对话中途改写了历史或工具 ID。
  能确定对应关系时插件会重建会话；无法确定时直接拒绝，不做猜测。
  Hermes Agent 会把一次批量的 `tool_call({"calls": [...]})` 在自己的历史里拆成每项一次调用，
  插件会把它合回 agy 发出的那一次调用、那一份结果（#1150）。
- **想关掉思考摘要**：设置 `AGY_BRIDGE_THINKING=0`，或者在请求里带上
  `thinking: { "type": "disabled" }`。

## 开发

```sh
bun test packages/agy-cli        # 在仓库根目录
bun scripts/check.mjs agy-cli
```

测试用假的 agy 进程（`test/` 下的 ACP stdio 服务）跑完整的 ACP 与 MCP 链路，不调用真实
agy，不消耗额度。

## License

MIT。版权声明见 [LICENSE](LICENSE)，上游来源与逐项变更见 [NOTICE.md](NOTICE.md)。
