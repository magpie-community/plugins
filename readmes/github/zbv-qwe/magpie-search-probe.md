# search-probe

只回答一个问题：**这个 API 端点 + key，能不能按某种协议真的跑通、并且真的调用原生 Web Search？**

按**协议**组织，不按客户端组织：客户端（Claude Code / Codex / oh-my-pi (omp) / DSH / …）只是“谁在用哪种协议”的脚注。
不评测回答质量；把原生搜索工具塞进请求，看服务端有没有真的执行、有没有返回结果。
单文件、Python 3.9+、只用标准库。key 不会打印到输出里。

## 一个关键口径

搜索能否发生取决于**四件事对上**，与客户端名字无关：**协议形状**（Responses / Anthropic Messages / Gemini generateContent）、**工具名**（标准名 / 厂商专用名 / 日期版本）、**端点**（真的接受这个声明，不能 4xx/422）、**模型**（支持该工具）。**HTTP 200 / 接受工具 ≠ 能搜**：只有回执里有服务端搜索执行证据（`web_search_call` / `server_tool_use`+`web_search_tool_result` / `groundingMetadata`）才算 PASS。

- 探测只覆盖 3 个带内置搜索工具的官方协议：**OpenAI Responses**、**Anthropic Messages**、**Gemini generateContent**。客户端自己用普通 function 工具 + 自家搜索服务（MiniMax Code、Kimi Code 那类）不纳入，只测原样发出的协议托管搜索请求。
- OpenAI Chat Completions 的专用搜索模型（`gpt-5-search-api` / `web_search_options`）已过时，不纳入；没有官方定义搜索工具的协议（如文本补全 / FIM）也不在范围内。
- Agent 层协议（MCP / A2A / ACP）不是推理 API，不在协议清单内。

错配矩阵：Responses 标准 `web_search` → OpenAI ✅ / xAI ✅（另有 `x_search`）/ DeepSeek ❌（只认 `deepseek_web_search`）；Anthropic `web_search_2025*` → Anthropic ✅（三个日期版）/ DeepSeek ✅（仅 20250305 / 20260209）；Gemini `google_search` → Google ✅。

### 探测结果的适用范围

本工具直连被测端点、原样发出搜索工具声明；结果只说明「协议 + 工具名 + 端点 + 模型」这个组合直接调用时能否搜。经过代理或客户端时，还要看它是否愿意把该协议/工具原样送上去——客户端自带工具不算原生搜索（如 Antigravity 的 `search_web` 由 Antigravity 后端用登录额度执行）。

### 结果卡上的 Magpie 标记

协议卡元信息行与证据详情里的「Magpie」标记：**按 Magpie 源码规则由该行实测结果推算**（协议 + 工具名 + 请求 URL 主机名），不是新探测，也不改任何判定。五个标记含义：

- `✅ 可用`：该组合可直接透传，Magpie 代搜请求也能通过，可手动设为代搜供应商。
- `◐ 仅透传`：客户端发什么就透传什么，但 Magpie 代搜请求固定发标准形状，不适用这个工具名。
- `✅ 官方 key`：Gemini 请求走 Google 官方主机，Magpie 认它自搜（Google 登录 / 官方 AI Studio key）。
- `⚠ 仅直连`：Gemini 走第三方中转，Magpie 不会选它代搜，也不会协议降级到 Gemini，只有直连能用。
- `—`：协议连通行，或本行未通过（Magpie 无从可用）。

`agents.html` 已收敛为「默认规则 + 少数特殊适配」：默认规则按「客户端发哪种协议的托管搜索工具原样给哪个端点，就看结果表哪一行」，不写逐 Agent 的静态能力断言；只有 Antigravity、Kimi Code、DeepSeek/DSH、x_search 这几个特殊适配单独列卡片。

## 作为 Magpie 插件（page 面板）

这是一个 **Magpie 社区 page 插件**：侧栏 Plugins 分组里会出现「协议探测」页面，点开就在 Magpie 内嵌 iframe 里用，界面吃 Magpie 的主题变量，不再是独立网页的样子。

```bash
# 从 GitHub 安装（任意平台；把 <owner>/<repo> 换成实际仓库，Magpie 同步也会带上它）
magpie plugin add github:<owner>/repo

# 或从本地目录安装（路径换成你本机的项目目录）
magpie plugin add <项目目录>

# 确认安装成功
magpie plugin list --json | grep magpie-search-probe

# 打开：Magpie 窗口侧栏 → Plugins → 协议探测
# 卸载
magpie plugin rm magpie-search-probe
```

> 找不到 `magpie` 命令时用可执行文件全路径：macOS 是 `/Applications/magpie.app/Contents/MacOS/magpie`，Windows 一般是 `%LOCALAPPDATA%\Programs\magpie\magpie.exe`。插件宿主会把 `MAGPIE_EXE` 传给插件，探测工具找 Magpie 的顺序是 `MAGPIE_BIN` → `MAGPIE_EXE` → `PATH` → 各平台常见安装位置。

插件页面（`page/index.html`）经 Magpie 的 `_magpie/bridge.js` 拿到主题与端口，跳到插件自己的本地服务 `ui.html`（端口 `17891`，可在插件 Options 的 `port` 改）。iframe 是 sandbox + CSP，服务页带 `frame-ancestors * wails:` 与 `Access-Control-Allow-Origin: null`（含 OPTIONS 预检），所以嵌在 Magpie 里也能 fetch API。引擎仍是 `search_probe.py`，插件只负责拉起它。

## 应用窗口（本地 App，独立模式）

```bash
# macOS / Linux
./open-ui.command            # macOS 双击也可以：启动本地服务 + 打开窗口
python3 search_probe.py --ui

# Windows（PowerShell / cmd）
python search_probe.py --ui
py -3 search_probe.py --ui
# 可选：--port 8791 固定端口；--no-browser 只起服务不开窗
```

插件宿主（`index.mjs`）会自动找 Python：`PYTHON` 环境变量 → Windows 依次 `python` / `python3` / `py -3`，其它平台依次 `python3` / `python`。Magpie 配置目录按 Magpie 的规则解析：`MAGPIE_CONFIG_DIR`（探测工具覆盖，测试用）→ 绝对路径的 `XDG_CONFIG_HOME` 下的 `magpie/` → `~/.config/magpie`（Windows 同样如此）。

`--ui` 会在 `127.0.0.1` 上起一个只监听本机的临时服务（随机端口 + 每次启动的随机 token），
再用 Chrome 应用模式打开窗口（`--window-size=1320,900`，无地址栏）。终端里 `Ctrl+C` 停止服务。

窗口顶部三个页签：**探测** / **协议** / **Agent**（href 不变，分别是 `#probe`、`#ref`、`agents.html`）。

- **探测** —— v19A「雾蓝纸白 · 右侧证据栏 · 圆角卡片」整页布局（owner 选定样稿 A + 圆角卡片）：淡蓝白底 `#f4f8fc`、白色圆角卡片（约 14px 圆角 + 1px `#d5e1f0` 边框 + 极淡阴影）、墨蓝强调 `#23529c`、柔和判定胶囊（PASS 淡绿 / EMPTY 淡琥珀 / REJECTED·AUTH·ERROR 淡红 / NOT_INVOKED 透明细边）；标题沿用 Charter/宋体衬线、判定与路径用等宽字体；一屏无页面滚动（1280×800 / 1320×900 下页面与主区都不滚，右侧证据栏内部可滚）。
  - **结论抬头**：左上是眉题「能否原生搜索？」+ 衬线大号结论（尚未探测 / 能原生搜索 / 没测到原生搜索 / 端点协议不通 / 没有可用模型）与判定圆点，下面一行等宽统计（端点 · 协议连通 + 各判定计数 + 已选模型数）与空态提示；右侧约 300px 是纵向控制列。
  - **供应商直读 Magpie**：控制列第一行是文字式「供应商」下拉（加粗名称 + 等宽 host · key 掩码 + chevron），直接列出 `~/.config/magpie/providers.json` 里**已开启**、有 key、至少有一条可探测地址（`responses` / `anthropic` / `gemini` / `chat` 任一）的供应商，选一个就能测，不需要手填端点 / Key。选中后端点 / Key 输入框收起，下方一行等宽小字 `host · key <掩码> · <n>/<m> 把启用（多 key 时）· Searches ✓（若有）`（title 列出所有启用 key 的名字 + 掩码 + 默认标记），端点行显示该供应商的 primary URL；key 由服务端从 Magpie 读取，只留在内存 / 请求头里，前端永远拿不到明文。多 key 供应商下一行是原生「切换 Key」下拉与「刷新供应商」文字按钮 + `已同步 HH:MM:SS`；切回 Magpie 页或窗口获得焦点时自动同步。最后一项「手动填写端点…」保留手动模式：显示下划线式「端点 URL」与「Key」输入框（带「显示」切换），下方等宽信息行隐藏。选择存 localStorage，下次打开自动选中；初始加载只选中、不自动弹模型面板。供应商没单独配置的协议，由服务端用它的其它已配置地址推导（`openai-responses` / `gemini` 用 `chat` 或 primary；`anthropic-messages` 取 `chat` 或 primary 去掉 `/v1/chat/completions`、`/chat/completions`、`/v1` 后的根地址），所以一键全测**永远三条协议都测**；推导过的协议在信息条 `title` 里追加 `· 地址推得：<协议官方名>`。只有连 `chat` 都没有地址的供应商才会得到 400。未配置的协议以灰色占位列兜底，正常数据不会出现。
  - **三列协议卡片 + 右侧证据栏**：左/中三列协议各是一张圆角卡片（等宽可横向对比，选中列顶部有墨蓝高亮线/淡蓝底），右侧约 400px 是固定的「证据链」圆角卡片，单列纵向 kv 贴住选中协议，竖向阅读不用左右扫。每列显示等宽编号 01/02/03 + 协议官方名 + 路径 + 低调「形状 ▸」文字链接（点开白底浮层看该协议的 2–4 个要点与内置搜索工具 + 证据，点别处或 Esc 关闭）、判定胶囊（PASS / REJECTED / EMPTY / NOT_INVOKED / AUTH / ERROR / NO_MODEL，未测为 `—`）+ 一句原因、连通小行（`连通 ✓ 200` / `连通 ✗ …` / `未测`）、元信息行（模型 · 调用 n · 来源 n · 耗时 · Magpie 标记），底部链接「证据已展开 ↓」或「查看证据 →」。点一列/子行选中并把完整证据链显示到右侧证据栏；多模型或 x_search 时列内列出每个模型 / 附加行的小条目，**全部子行直接展开、不再内部滚动**（超过 4 行时用紧凑双列），label 为可读名字（`主探测` / 模型名 / `x_search · 模型名`）。
  - **模型行与主操作**：模型胶囊 chip（`选择模型 ▾` / `已选 <n> 个模型 ▾`，点击弹出多选面板）+ 描边「获取模型」胶囊 + 小字 `可选 N 个 · 一次最多测 8 个`；主操作行是 40px 黑色胶囊「一键全测 →」与描边「停止」（运行时替换）；旁边文字链接「高级选项」与 `⌘/Ctrl + Enter` 提示。
  - **页脚命令栏（44px）**：左为 `MCP · Gemini Web Search`（右侧抽屉）、`导出 JSON`、`清空` 文字按钮；右为状态小字（尚未运行 / 已选 N 个模型 · 开始探测… / 完成 · 退出码 n · key 掩码）。
  - **一键全测**：点一次，每个协议跑两行 —— **协议连通**（不带任何搜索工具的最小请求，判定通/不通）与**搜索工具**（引擎按候选顺序试该协议认的工具名：标准名优先，再旧日期版本，再厂商专用名；首个有真实搜索证据的 PASS 即止，详情里列出每个候选的 http/verdict）。无模型勾选 = 3 连通 + 3 工具 = 6 行；勾了 `x_search` 再追加 `openai-responses:x_search` 一行（归在 Responses 列）。供应商模式同样三条协议（Responses / Anthropic / Gemini）都测，服务端用 Magpie 的 key（按 `key_id` 选中，协议专用 key 不匹配时回退并标注 `keyNotice`）和各协议 base（显式地址优先，缺的按规则推导）分别请求（`bases`），不发 `base_url` / `key`；同一（端点 + key 指纹 + 模型 + 协议 + 工具/提示词等）已测过的行命中缓存直接复用，不重复发请求，行内标 `缓存 · HH:MM` / `已测 HH:MM`，页脚显示 `复用 n 行 · 实测 m 行`；高级选项勾选「忽略已测记录，全部重测」可强制重测。
  - **获取模型 + 多选逐个探测**：选供应商后会立即用 Magpie 缓存的模型列表填好模型面板并**直接打开**（看得见都有什么模型，不用先点按钮）；点「获取模型」则走 `/api/models` 从端点网络刷新（供应商模式请求体 `{provider, timeout, key_id}`，成功提示 `来源：网络刷新`，网络为空时回退 Magpie 缓存并提示 `端点未返回列表，沿用 Magpie 缓存的 N 个模型 · 来源：Magpie 缓存`；并发请求候选 `/models` URL、单候选超时 ≤ 8 秒，失败时展示 `GET <url> → HTTP <status>` 明细），返回后同样直接打开模型面板。面板是从模型 chip 下方弹出的白底 12px 圆角浮层（约 460px 宽），模型行是 13px 等宽字、行高约 30px；勾选只是**草稿**，点「确定」才生效，点「取消」/ Esc / 点面板外丢弃草稿；**一次最多选 8 个**（与后端 `MAX_MODELS_PER_RUN = 8` 一致），勾第 9 个会被拒并提示，全选超过 8 个时只取前 8 个并提示。确认后按钮变成 `已选 n 个模型 ▾`，再点「一键全测」，则**每个勾选的模型 × 每个协议（+ 勾选的 x_search）各跑一行**（选 2 个模型 = 6 工具行，再加 3 连通行 = 9 行，`协议::模型` 为行 id），列内每张协议有多条小行，点任一条看证据；显式勾选的模型只用于它自己那些行，不自动替换、不回退。一个都不勾时沿用自动行为：每个协议按模型族自动选模型（3 工具行 + 3 连通行）。面板头写 `可选 N 个`（超上限加 ` · 一次最多测 8 个`）；运行时页脚状态只显示本次实际探测的模型数（`已选 n 个模型 · 开始探测…` 或 `每个协议自动选 1 个模型 · 开始探测…`），不显示端点 `/models` 总数。高级选项里的「模型」输入框是手动指定单个模型的兜底：列表里勾选的模型优先，列表没勾且输入框有值则用输入框。`/api/probe` 的 JSON body 接受 `models: ["a","b"]`（最多 8 个，超出截断），同时保留单字符串 `model` 兼容。
  - **右侧证据栏**：标题行「证据链」+ 判定胶囊 + 等宽副标题 `协议 · 行名 · 判定`（空态为「选一列查看证据」）。内容单列纵向键值列表（命中工具 / 工具类型 / HTTP / 耗时 / 地址 / 调用与来源 / Magpie / 搜索词 chips / 工具 token / 退出码 / 错误 / 候选尝试记录 / 提示 / 回答片段），回答片段用左侧细线引用块；内容超出时证据栏内部滚动，页面不滚。连接行只显示元信息。实测结果只认真实搜索证据。x_search 整轮只跑一行：优先已勾选的 grok 模型（否则第一个已勾选模型），非 xAI 模型失败时给出「x_search 只对 xAI 模型（grok 系列）有意义」提示。
  - **最近一次运行**：完成后的结果（不含密钥，key 仅 `sk-***` 掩码）存 localStorage `search-probe-last-run-v1`，刷新/重开页面自动恢复并标注「上次探测 · 时间 · 退出码」；点「清空」即删除。
  - 支持导出 JSON、停止、`⌘/Ctrl+Enter` 运行。Key 只在窗口内存里，不写 localStorage、不进导出文件、不打印。
- **协议** —— 5 节：口径、三个协议（细线表格）、经过 Magpie 时看什么、探测结果的适用范围、判定（七种判定表）、参考资料。纸白文档式排版：无衬线大标题 + 等宽节号，细线分隔，引用块黑色左线。
- **Agent**（`agents.html`）—— 脚注性质：默认规则、特殊适配、用探测器验证。同一套纸白样式，不作为主角。

直接双击 `ui.html`（`file://`）也能阅读两个参考页，但探测面板会提示「未连接本地服务」。
`app.css` 是几个页面共用的样式：独立模式为 v19A 雾蓝纸白（淡蓝白底 + 白色圆角卡片 + 淡蓝分隔线 `#d5e1f0` + 墨蓝强调 `#23529c` + 柔和判定胶囊；协议列与右侧证据栏都是圆角卡片）；带 `?theme=dark&tokens=<base64url>`（Magpie 注入）时切成 Magpie 主题、隐藏品牌/状态，只留页内轻量分段导航，融入 Magpie 窗口。

### UI 端到端测试

```bash
# 先起服务（另一个终端）：python3 search_probe.py --ui --no-browser --port 8791
node tests/ui_e2e.mjs
# 真实请求走一遍 UI（会消耗一次调用）：
PROBE_KEY=... PROBE_BASE=https://zdxjl.com PROBE_MODEL=grok-4.5 PROBE_ONLY=openai-responses:x_search \
  node tests/ui_e2e.mjs
```

用无头 Chrome 的 DevTools Protocol 驱动（Node 22+，零依赖）。断言覆盖：纸白主题（页面纯白底、墨色近黑、无阴影透明的协议列）、结论抬头（大结论 / 等宽统计 / 页脚状态）、三列协议栏并排等高且位于证据区上方、选中列顶部黑色横条与「证据已展开 ↓ / 查看证据 →」、证据链在协议栏下方、空态与运行态的判定与摘要、形状浮层（点开 / Esc / 点别处关闭）、无 PASS 与全断连的大结论分支、单一「一键全测 →」按钮、只列 3 个官方协议、路径无 `POST ` 前缀、Date 版本与厂商专用名允许出现在探测视图但 `web_search_preview` / `Chat Completions` 禁止、x_search 在高级选项里默认不勾且勾选后追加并归入 Responses 列、v16/v17 供应商下拉（粗体名称 + host/key 掩码）与等宽信息行 / 手动模式切换 / 三条协议全部参与（推导地址 + `地址推得` title）与 `0/3`、`3/3` 统计、模型面板直接打开与 13px 行 / 草稿-取消-确定 / 8 个上限与第 9 个被拒 / 全选截断与 `可选 22 个 · 一次最多测 8 个` 提示、供应商模式 `provider` 请求体不带 base_url/key、供应商模式获取模型与缓存回退、勾选 2 个模型发出 `models: [...]` 且每协议两条子行、1280×800 / 1320×900 无纵向滚动且一屏内排下、MCP 抽屉（常显 4 条理由 / provider / 掩码 key / 测一下）、嵌入态 token 与参考页文案。另有 `python3 tests/engine_unit.py`（stdlib unittest 风格的本地 mock HTTP server）验证候选顺序（422 → PASS）、DeepSeek 路径回退、`kind` 过滤与 connect 不带 tools；`python3 tests/providers_unit.py` 用临时 HOME + 本地 mock 验证供应商解析 / 掩码、`load_probe_provider` 优先级、`gemini_url` 的 `/v1` 处理、`run_probe_job` 的 `bases` 路由与 `fallback_ids`、以及 `/api/magpie/providers`、`/api/models`、`/api/probe` 的 provider 分支。另有 `python3 tests/v20_unit.py` 验证多 key（`KeysOn()`、指纹、协议专用 key 回退与 400）、`key_id` 贯穿 `/api/probe` 与 `/api/models`（从 mock 上游 Authorization 头核对）、缓存命中与换 key/端点/模型/`force:true` 失效、缓存文件不含明文、`/models` URL 归一化与并发短超时及 401/404 明细；`tests/ui_e2e.mjs` 另覆盖 v20 的多 key 信息行/切换/刷新同步、即时模型列表、缓存标记与 `force` 勾选。

## 一个端点，三个搜索协议

```bash
python3 search_probe.py --protocol all \
  --base-url https://relay.example \
  --key-env RELAY_KEY
```

会依次探测（**协议是官方名，搜索工具是协议内部能力，不作为独立协议**）：

| 协议（官方名） | 端点路径（方法均为 POST） | 内置搜索工具 |
|---|---|---|
| OpenAI Responses | `/v1/responses` | `web_search`（标准）→ `deepseek_web_search`（DeepSeek 专用）；xAI 另有 `x_search`（opt-in） |
| Anthropic Messages | `/v1/messages` | `web_search_20260318` → `web_search_20260209` → `web_search_20250305` → `deepseek_web_search`（按候选顺序） |
| Gemini generateContent | `/v1beta/models/<m>:generateContent` | `google_search`（grounding） |

每个协议按候选顺序依次试，首个 PASS 即止；一次请求只声明一个服务端工具（DeepSeek 禁止与其它服务端工具混用，Anthropic 日期版互斥）。

DeepSeek 的 Anthropic 入口是 `https://api.deepseek.com/anthropic/v1/messages`（**Anthropic Messages 协议换端点**，不是另一个协议），引擎会对 404/405 或 HTML 页面回退到该路径。DeepSeek 的 Responses 入口不认 OpenAI `web_search`（400），只认 `deepseek_web_search`（可加 `deepseek_read_url`；仅 flash 系模型，不能混用标准工具；回执 `web_search_call.kind` 为 search/deep_search/image_search/deep_image_search 才算搜索，open_page/find_in_page 不算）。
`--protocol openai-responses:x_search` 只测 Responses 协议里的 x_search 工具；`--protocol <协议>:<工具>` 的旧 id 仍兼容，会当作该协议处理并跑候选表。
x_search 慢且流长（常见 2–5 分钟、数百个 SSE 事件），给足 `--timeout`。

输出是一张矩阵：

```text
protocol             model                      http verdict      calls results
openai-responses     gpt-5.6-sol                 200 pass             5       1
anthropic-messages   gpt-5.6-sol                 403 auth             0       0
gemini               gpt-5.6-sol                 400 rejected         0       0
```

## 判定

| verdict | 含义 | 退出码 |
|---|---|---|
| `PASS` | 工具被调用，且至少返回 1 条结果/来源 | 0 |
| `EMPTY` | 工具被调用，但结果是 0 条（有工具壳，没搜索内容） | 10 |
| `NOT_INVOKED` | HTTP 200，但响应里完全没有服务端搜索痕迹（工具被吞或模型没调用） | 11 |
| `REJECTED` | 请求或工具被 API 拒绝（4xx/5xx） | 12 |
| `AUTH` | 401/403，通常是分组/权限不匹配 | 13 |
| `ERROR` | 网络超时、非 JSON、返回 HTML 等 | 14 |
| `NO_MODEL` | 这个端点/分组没有该协议的可用模型 | 15 |

证据字段（PASS 必须见到其一）：

- OpenAI Responses：`web_search_call`、`action.query` / `action.queries[]`、`action.sources`、`usage.server_tool_use.web_search_requests`；DeepSeek 扩展 `web_search_call.kind`（search/deep_search/image_search/deep_image_search 才算搜索，open_page/find_in_page 不算）、`usage.server_tool_use.tool_search`
- Anthropic / DeepSeek：`server_tool_use`（name=web_search 或 deepseek_web_search；后者 `input.action=search` 才算搜索）、`web_search_tool_result` 条数、`usage.server_tool_use.web_search_requests`
- Gemini：`groundingMetadata.webSearchQueries`、`groundingMetadata.groundingChunks`（工具名 `google_search`；Vertex/camelCase 是 `googleSearch`；`google_search_retrieval` 仅旧 1.5 模型用）
- xAI web_search：`web_search_call`、`action.query`、`action.sources`、`usage.server_side_tool_usage_details.web_search_calls`
- xAI x_search：`custom_tool_call`（name 以 `x_` 开头：`x_keyword_search` / `x_user_search` / `x_thread_fetch`）、
  `usage.server_side_tool_usage_details.{x_search_calls,x_posts_fetched,x_users_fetched}`

## 模型选择

`--protocol all` 会先 `GET /models`（或 `/v1/models`），再按协议挑模型：

- 优先匹配 `gpt-*` / `claude-*` / `gemini-*` / `deepseek-*` / `grok-*`
- 再按强弱排序；匹配不到时回退到第一个可用模型；`--strict-model` 可关闭回退
- 也可显式指定：`--model-openai`、`--model-anthropic`、`--model-gemini`、`--model-deepseek`、`--model-xai`

弱模型可能接受工具但从不调用（例如 haiku），所以排序很重要。

应用窗口（`--ui`）里还有「获取模型」+ 模型多选：`POST /api/probe` 的 body 可带 `models: ["a","b"]`（数组，最多 8 个；UI 在勾选时就会挡住第 9 个），此时每个 (协议 × 模型) 跑一行搜索工具探测（行 id `protocol::model`，不做自动候选、不回退），协议连通行始终只有三条协议的行（用自动/首个勾选模型）；`models` 为空时退回上面的自动选模型逻辑。`protocols` 接受协议名、旧的 `protocol:tool` id（当作协议处理）或 `"all"`。

### 供应商接口（只读 Magpie）

- `POST /api/magpie/providers`（带 `X-Probe-Token`）：每次请求实时读 `providers.json`，返回 `{"providers": [...], "max_models": 8, "at": <epoch 秒>}`。每项含 `id / name / host / urls（始终含 openai-responses、anthropic-messages、gemini 三个协议 key，chat 若有）/ derived（由其它地址推导出的协议 key 列表）/ baseAPI / models（pickedFrom + models 去重，滤掉 image/tts 等）/ keyMask / key_id（第一把启用 key 的指纹）/ keys（启用 key 的 `{id, name, mask, active, protocol, on}`，按 Magpie `KeysOn()` 语义）/ keys_total（含停用 key 总数）/ hasKey / searches / account`，只列已开启、有 key、至少有一条显式协议地址或 `chat` 地址的供应商；文件缺失或损坏返回空列表。**绝不回传明文 key**；`id` 是本地 `sha256(key)[:10]` 指纹。
- `POST /api/models` 带 `provider`：服务端按 Magpie `KeysOn()` 取 key（可用 `key_id` 指定其中一把），并发请求各协议 base 的 `/models` 候选 URL（最多 4 个、单个超时上限 8 秒、单次尝试），返回 `{"models", "picks", "source": "network"|"cache", "key_id", "keyMask", "detail"}`；网络全空则回退该供应商缓存的 `models` 并带 `"source": "cache"`；无结果时 `detail` 列出每个候选的 `GET <url> → HTTP <status>`。未知 provider → 400 `provider not found: <id>`；无 key → 400 `provider has no key: <id>`。不带 `provider` 时保持原样（`base_url` + `key` 必填），归一化支持完整 `/v1/models`、`/v1`、`/v1beta`、`/anthropic/v1`、根地址，并同时带 `Authorization` / `x-api-key` / `x-goog-api-key`。`/models` 只读，不触发搜索、不消耗额度。
- `POST /api/probe` 带 `provider`：key 用服务端 Magpie key（忽略 body 的 `key`），可用 `key_id` 指定其中的启用 key；若该 key 的 `protocol` 与目标协议不匹配，回退到该协议可用的第一把启用 key 并在结果行标注 `keyNotice`，若该协议没有任何匹配的 key 则返回 400 说明原因。`bases` 用该供应商的三条协议 URL（显式优先，缺的由 `chat` / primary 推导；`openai-responses:x_search` 只要 `openai-responses` 有地址就保留），只有连一条可推导地址都没有的供应商才返回 400 `这个供应商在 Magpie 里没有配置可探测的协议地址`。模型列表为空时回退该供应商缓存模型。Gemini 地址以 `/v1` 结尾（如 swc 的 `https://api.beichenapi.com/v1`）时会先去掉 `/v1` 再拼 `/v1beta/models/<model>:generateContent`。

### v20：实时 Key、已测结果缓存与获取模型提速

- **Key 实时同步 / 多 key**：页面顶部显示 `key sk-…832c · 2/3 把启用`（title 列出所有启用 key 的 name + 掩码 + 默认标记，不含明文）。多 key 供应商出现原生「切换 Key」下拉（列出 name / mask / active / protocol）和「刷新供应商」文字按钮，旁边显示 `已同步 HH:MM:SS`；切换供应商回到第一把 key，切 Key 会用新 `key_id` 刷新模型列表，探测与获取模型都带 `key_id`。监听 `window.focus` / `visibilitychange` 自动同步，在 Magpie 改完 key 切回页面即更新掩码与 key 列表，保留当前供应商与 key 选择。
- **已测结果缓存**：只缓存完成的结果行（`connect` / `result` / `x_search`），缓存键为 `sha256(json.dumps([base_url_for_proto, key_id_or_key_hash, model, protocol, tool_target, prompt, timeout, opts_subset], sort_keys=True))`，明文 key 只以指纹进入缓存键、绝不写盘。存于 Magpie 配置目录下的 `search-probe-cache.json`（`MAGPIE_CONFIG_DIR` 可注入临时目录），上限 500 条 / 2 MB、超限淘汰最旧、原子替换写入。命中直接 emit `start` + `result`（`data.cached: true, cached_at`），不发上游请求；行内显示 `缓存 · HH:MM` 或 `已测 HH:MM`，证据栏有缓存/实测时间行，页脚显示 `复用 n 行 · 实测 m 行`。高级选项中「忽略已测记录，全部重测」勾选后发 `force: true` 并刷新缓存；换 key、换端点、换模型自然失效。
- **模型列表即时 + 提速**：选中供应商立即用 `p.models`（Magpie 已有列表）填好「选择模型」，无需先点「获取模型」；刷新供应商保留已勾模型（仍存在的前提下）。「获取模型」定位为从端点网络刷新，成功提示 `来源：网络刷新`，回退提示 `来源：Magpie 缓存`，失败时展示每个候选的 `GET <url> → HTTP <status>` 明细（`#form-msg` 可换行显示、title 为全文）。手动端点归一化后并发请求最多 4 个候选 URL，单个超时 ≤ 8 秒、`retries=1` 无 sleep，整体尽量 10 秒内结束。

## 常用命令

```bash
# OpenAI 官方
OPENAI_API_KEY=sk-... python3 search_probe.py --protocol openai \
  --base-url https://api.openai.com/v1 --model gpt-5.5

# Anthropic 官方
ANTHROPIC_API_KEY=sk-ant-... python3 search_probe.py --protocol anthropic \
  --base-url https://api.anthropic.com --model claude-opus-5-5

# Gemini 官方
GEMINI_API_KEY=AIza... python3 search_probe.py --protocol gemini \
  --base-url https://generativelanguage.googleapis.com/v1beta --model gemini-3-pro

# DeepSeek 官方：Anthropic Messages 协议换端点（不是另一个协议）
DEEPSEEK_API_KEY=sk-... python3 search_probe.py --protocol anthropic-messages \
  --base-url https://api.deepseek.com/anthropic --model deepseek-flash

# xAI：x_search 是 OpenAI Responses 协议里的一个工具（走 custom_tool_call）
XAI_API_KEY=xai-... python3 search_probe.py --protocol openai-responses:x_search \
  --base-url https://api.x.ai --model grok-4.5 --timeout 300

# 看模型列表
python3 search_probe.py --base-url https://relay.example --key-env KEY --list-models

# 机器可读
... --json
```

## Gemini Web Search MCP

一个独立的 stdio MCP server（`gemini_web_search_mcp.py`，单文件、Python 3.9+、仅标准库），给客户端（Antigravity、Claude Code、Codex 等）提供一个 `gemini_web_search` 工具。**它不经过 Magpie 的转发 / 代搜逻辑**：MCP 自带 key，直接请求中转站的 Gemini 原生协议 `POST /v1beta/models/<model>:generateContent`，带 `tools:[{"google_search":{}}]`。成功只认响应里的 `groundingMetadata`（`webSearchQueries` / `groundingChunks`）——和探测工具「Gemini 行」同一套证据口径；返回 200 却没有 `groundingMetadata` 时按 `NOT_INVOKED` 报错，绝不把未 grounding 的回答当搜索结果。前提：探测工具的 Gemini 行对该中转是 PASS。

### 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `GEMINI_API_KEY` | 是 | 中转站 Gemini 分组 key |
| `GEMINI_BASE_URL` | 是 | 中转 host 或带 `/v1beta` 的地址，如 `https://www.yydsapi.uno`；以 `/v1beta` 结尾则 `.../<model>:generateContent`，否则补 `/v1beta/models/...`，已含 `:generateContent` 则原样用 |
| `GEMINI_MODEL` | 是 | 该分组里实际存在的 Gemini 模型，如 `gemini-4-hydrogen` |
| `GEMINI_TIMEOUT` | 否 | 秒，默认 90，范围 5–600 |
| `GEMINI_MAX_OUTPUT_TOKENS` | 否 | 默认 1024，范围 128–8192 |

key 只进请求头，不写死、不落盘、不出现在任何日志或错误输出中。

### 客户端配置

Antigravity — 编辑 `~/.gemini/config/mcp_config.json`（或工作区 `.agents/mcp_config.json`）：

```json
{"mcpServers":{"gemini-web-search":{"command":"python3","args":["<path>/gemini_web_search_mcp.py"],"env":{"GEMINI_API_KEY":"<key>","GEMINI_BASE_URL":"https://<relay-host>","GEMINI_MODEL":"<gemini-model>"}}}}
```

或命令行：
```sh
agy mcp add gemini-web-search -e GEMINI_API_KEY=... -e GEMINI_BASE_URL=... -e GEMINI_MODEL=... -- python3 <path>/gemini_web_search_mcp.py
```

Claude Code：
```sh
claude mcp add gemini-web-search -e GEMINI_API_KEY=... -e GEMINI_BASE_URL=... -e GEMINI_MODEL=... -- python3 <path>/gemini_web_search_mcp.py
```

提示：MCP 里模型看到的工具名由客户端加前缀（Antigravity 下类似 `mcp_gemini-web-search_gemini_web_search`），协议里注册的名字始终是 `gemini_web_search`。

### 自检命令

```sh
# 检查三个必填变量是否齐全（key 只显示掩码）；齐全 exit 0，缺失 exit 2
python3 gemini_web_search_mcp.py --check

# 用当前环境变量对配置的端点真发一次搜索；成功 exit 0，失败 exit 1
GEMINI_API_KEY=... GEMINI_BASE_URL=... GEMINI_MODEL=... \
  python3 gemini_web_search_mcp.py --selftest --query "latest news"
```

无参数运行即为 MCP stdio server（按行读写 JSON-RPC 2.0，stdin EOF 时正常退出）。

### 测试

```sh
python3 tests/mcp_unit.py   # 本地 mock server + subprocess 驱动 stdio；不联网、不用真 key
python3 tests/mcp_panel_unit.py   # 配置面板后端（provider 解析 / base 归一化 / 写入 / 自检分类）
python3 tests/providers_unit.py   # 供应商直读（解析 / 掩码 / bases / fallback_ids / provider 路由）
python3 tests/engine_unit.py   # 引擎候选顺序 / DeepSeek 回退 / kind 过滤 / connect 不带 tools
python3 tests/platform_unit.py   # 跨平台：Magpie 配置目录 / magpie 可执行文件查找 / Python 解释器
node tests/platform_unit.mjs   # 跨平台：index.mjs 的 Python 解析（含只有 python 的 PATH 启动 8796 实测）
```

## MCP 配置面板

探测页底部命令栏的 `MCP · Gemini Web Search` 按钮打开右侧抽屉（4 条「为什么要有这个 MCP」常显在最上方）。它只管 Magpie Library 里 `gemini-web-search` 这一个服务器的 env（`GEMINI_API_KEY` / `GEMINI_BASE_URL` / `GEMINI_MODEL`，保留 `GEMINI_TIMEOUT` 等其它字段与 `callTimeout`），一键从 Magpie 已打开的 Gemini 供应商带入 key 与模型；key 只在内存里经子进程传给 Magpie，不回传浏览器、不写日志。面板还有「测一下」，用当前配置跑一次真实 `--selftest`，显示 PASS / Sources 行数与失败类型。

### 为什么要有这个 MCP

- Magpie 的搜索（searcher）只认 Google 官方端点 `generativelanguage.googleapis.com` 的 Gemini（Google 账号登录或 AI Studio key）；供应商里配的第三方 Gemini 中转（vulcan、swc、yyds）进不了 searcher。
- 经过 Magpie 的搜索请求被转成 Anthropic 形状的 `web_search_20250305` 去调 Magpie 自己的 `/v1/messages`；第三方 Gemini 中转不认，结果要么降级到别的代搜（Tavily 等），要么不执行。
- 这个 MCP 不走 Magpie 转发，带着该中转 Gemini 分组的 key 直接调中转的原生 `generateContent` + `google_search`，只认 `groundingMetadata`（和探测工具 Gemini 行同一套证据口径）。
- 现状：上游 yetone/magpie 的 issue #9330（自定义 Gemini 中转支持搜索）仍开放、修复未合并；在那之前用这个 MCP 补位。

### 面板范围与授权

面板只写 `gemini-web-search` 的 env。给哪些客户端（Antigravity 等）授权、以及关掉 `magpie-web-search` 的 `web_search`，都在 Magpie 的 Library → MCP 页面里勾选；面板顶部只读显示 `gemini-web-search` 当前授权给哪些 agents。

`base_url` 归一化：以 `/v1` 结尾（如 swc 的 `https://api.beichenapi.com/v1`）会去掉 `/v1`，因为 MCP 自己会补 `/v1beta/models/...`；以 `/v1beta` 结尾保留。写入前自动备份 `library.json` 到 `~/.config/magpie/library.json.bak-v13-<epoch>`，只保留最近 3 个。

## 注意

- OpenAI Responses 默认 `stream: true`；有些中转组强制流式。
- 中转的 key 往往按分组限制模型：`/models` 能列出模型，不代表这个 key 能用那个模型。
- `EMPTY` 不一定是“上游不给搜”，也可能是查询词、配额、瞬时故障。同一模型重跑可能变 PASS。
- 长搜索（尤其 Claude 搜索、xAI x_search）可能超过 90 秒，必要时 `--timeout 240` 或更高。
- 中转的长 SSE 偶尔会中途断开（IncompleteRead / SSL EOF）。探针会保留已收到的字节继续判定，
  传输层失败会重试两次；xAI x_search 的来源数取 `x_posts_fetched` 与 annotation 的较大值。

## 参考资料

- https://dev.to/xiuai-lab/one-api-does-not-mean-one-protocol-chat-completions-responses-messages-and-gemini-39kd
- https://qcode.cc/en/anthropic-messages-vs-openai-chat-vs-responses-api
- https://wangruofeng007.com/blog/2026-08/llm-api-protocols-comparison
