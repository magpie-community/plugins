# 对话仓 · magpie-chat-vault

把本机各处的 AI 会话收进一个可检索、可导出的仓：**扫一下就能导入**，之后按项目/时间
检索、读全文、再导出 Markdown，并让 magpie 里的每个 agent 直接查你自己的历史对话。

- **插件类型**：tools（MCP 工具）+ page（可交互看板，由插件自起的本地服务提供）
- **扫描来源**：`magpie` 会话（opencode 库）/ 豆包工作 / Claude Code / Codex，见
  [docs/session-sources.md](docs/session-sources.md)
- **导入格式**：`doubao-chat-export@1`（外部导出包，可选），见
  [docs/doubao-chat-export.md](docs/doubao-chat-export.md)
- **数据位置**：`<configDir>/chat-vault/`，默认 `C:\Users\<你>\.config\magpie\chat-vault\`
- **许可**：MIT

## 它怎么工作

```
你的机器
├─ ~/.local/share/opencode/opencode.db          ┐
├─ %LOCALAPPDATA%/Doubao/.../.sessions/<id>/    │  sources.mjs 只读扫描
├─ ~/.claude/projects/<slug>/<uuid>.jsonl       │  （同一份扫描器，页面和 agent 共用）
└─ ~/.codex/sessions/**/rollout-*.jsonl.zst     ┘
                    │
                    ▼  选中 → 导入（唯一写入动作）
        <configDir>/chat-vault/                 ← 磁盘是唯一真相源
        ├── index.json        （索引，无正文）
        ├── conversations/    （全文）
        └── exports/          （导出的 md/json/jsonl）
                    │
        ┌───────────┴────────────┐
        ▼                        ▼
   agent 工具（MCP）        页面服务（127.0.0.1:<port>）
   scan/import/list/…       由插件宿主在加载时自起，页面导航过去
                                │
                                ▼
                        magpie 页面（page/index.html 只做跳转）
```

**为什么页面要配一个本地服务**：magpie 的页面沙箱是
`sandbox allow-scripts; connect-src 'none'`，页面没有网络也没有文件系统，既读不了
会话库也调不到 MCP 工具。要「在页面上点一下扫描并导入」，只能由插件宿主（它同时有
磁盘和工具）在 localhost 起一个服务、把 UI 发过去。这也正是 magpie 生态里
`page-chat`、`layerfs` 等插件的做法（`magpie.page.service`）。

**这个服务的边界**：只监听 `127.0.0.1`；`Host` 必须是 `127.0.0.1:<port>` 或
`localhost:<port>`（防 DNS rebinding）；带 `Origin` 的请求只接受 `null`（沙箱帧）
和它自己的源，其它站点一律 403；每个 `/api/*` 都要页面里的 token
（跨源站点读不到那份 HTML，因此伪造不了调用）；请求体上限 2 MB、只收 JSON。

token 存在库目录的 `.token`（0600），**跨宿主重启不变**：magpie 会在插件文件变动时重启
宿主，若每次都换 token，已经打开的页面就会在打开会话时拿到 `{"error":"token"}`——抽屉里
只剩一个红字 token。轮换令牌是显式动作：删掉 `.token` 再重开页面；页面自身也带一次自愈，
遇到 token 失配会自动刷新一次以取到新令牌。

服务只有五个路由，没有模板拼装：

| 路由 | 作用 |
| --- | --- |
| `GET /` | 原样发 `page/app.html`，只把 `body[data-token]` 换成库里的 token（`?theme=dark\|light` 额外钉一个 `data-theme`） |
| `GET /app.css` · `GET /app.js` | 静态发出去，浏览器可缓存，两个文件也能单独编辑/单独打开调试 |
| `GET /api/state` | 库规模 + 会话目录 + 来源可用性 |
| `POST /api/action` | `scan` / `import` / `conversation` / `remove` / `export` |


进入路径与生态里其它带服务的页面一致：`page/index.html` 只加载 `_magpie/bridge.js`
和 `page/boot.js`（没有任何内联脚本，沙箱 CSP 不允许），`boot.js` 先 `await magpie.ready`
完成握手，再读 `magpie.service`（没有就用 options 里的 `port`）把本帧跳到服务地址。

跳转必须直接、且必须跳帧：插件页的 CSP 是 `connect-src 'none'`，页面里做不了任何网络探测
（子 `<iframe>` 也不放行），所以「先探活再跳」这条路不存在；能换来稳的只有让服务尽早
bind，且**bind 失败绝不永久放弃**：magpie 会在插件文件变动时重启宿主，旧宿主可能还占着
43871，所以绑定按 250 ms → 2 s 退避重试最多 90 秒；90 秒仍被占就在后台每 5 秒再探一次，
端口一空立刻接管（日志里写 `service on … (retried)`）。曾经的 6 次 × 700 ms 会输掉这场
竞争，而输掉是永久的——页面从此只能看到「127.0.0.1 拒绝连接」，直到手动 `plugin off/on`。
真遇到帧比服务先落地（错误页），重载一次即可，服务在那之前已经自己起来了。

`conversation` 返回结构化的 turns/items，**默认给最后 200 条**（`limit`、`end` 可上下翻页，
单次上限 600 条、每条 4000 字、工具条目 800 字），响应里带 `window:{start,end,total}` 和
`hasEarlier`。抽屉就是照这个设计打开的：落点是会话末尾、贴着底部，想看更早的按「载入更早」
往上一页一页取，读的位置不会跳走。

没有服务时（端口被占）插件照样可用：工具都走磁盘，页面退化成读 `options.vault`
镜像的只读看板。

## 安装

```bash
magpie plugin add github:Alleyf/magpie-chat-vault   # 从 GitHub 装（分发用这个）
magpie plugin add ./magpie-chat-vault               # 本地目录（改代码时用这个，原地加载，别移动）
```

装好后在 magpie 的 **Library → MCP** 里把 `magpie-chat-vault_*` 勾给要用的 agent；
页面在插件栏「对话仓」，首次打开会等宿主进程起来（magpie 会给约 7 秒）。

⚠️ 同一个插件**别同时装两份**（GitHub 和本地目录各一份）：magpie 会当两个插件加载，
工具名被改成 `..._2`，两个宿主还抢同一个 43871 端口。换装法先 `magpie plugin rm` 旧的。

## 工具

| 工具 | 用途 |
| --- | --- |
| `magpie-chat-vault_scan` | 扫描本机会话库，列可导入会话；`source` 省略时只报来源与可用性 |
| `magpie-chat-vault_import` | 导入：`keys`（scan 结果）/ `path`（导出包）/ `source`+`all`；`mode` = replace / merge / skip，可 `dryRun` |
| `magpie-chat-vault_list` | 列会话：关键词（标题/项目/摘要）、项目、时间区间、排序、条数 |
| `magpie-chat-vault_search` | 正文级全文检索，返回命中会话 + 次数 + 上下文片段 |
| `magpie-chat-vault_get` | 按 id 或标题读全文（Markdown / JSON），`maxChars` 截断 |
| `magpie-chat-vault_export` | 按 ids / 检索命中 / 全量导出 md、json、jsonl 到 `exports/`；默认合并成一个文件，`split` 每会话一文件 |
| `magpie-chat-vault_stats` | 会话数、轮数、条数、字符数、项目分布、磁盘占用、页面服务端口 |
| `magpie-chat-vault_remove` | 移除本地副本（不动任何原始来源） |
| `magpie-chat-vault_sync` | 重建 `options.vault` 镜像，页面显示为空时用 |

典型对话：

> 用 magpie-chat-vault_scan 看看豆包工作里有哪些会话
> 用 magpie-chat-vault_import 的 keys 把 doubao:38461536988029186 导进来
> 用 magpie-chat-vault_search 搜「飞书缓存」，看是哪次会话里定的清理口径
> 用 magpie-chat-vault_export 把那个会话导成 markdown

## 页面

单列目录行（等宽编号 → 标题 → 项目 · 日期时间 · 轮数 · 条数 · 字数 → 两行摘要），
日期精确到分钟（`2026-12-24 09:24`），同一天里多个会话靠它区分；抽屉顶部写「创建 /
更新」两个时间。顶部是扫描面板：四个来源按钮、候选列表、勾选后「导入选中」、已在库的标「已在库」。
点任意行开右侧抽屉读全文，可导出 Markdown / JSON 或从仓里移除。

候选列表在**导入前就分好组**：扫出来的会话按项目切成若干段，每段组头写「N 个 ·
M 未导入」并带一个「选这组」把该组未导入的一次勾上，组按会话数从多到少排（一个
来源里二十个单会话项目时，值得整组拿的先出现）。顶部仍保留「全选未导入 / 清空」。

列表默认**按来源分组**（magpie 会话 / 豆包工作 / Claude Code / Codex，固定顺序），
每组一个粘顶组头写明「N 个 · M 字」，组内从 01 重新编号；工具栏可切到「按项目」或
「不分」，排序（最近/体量/标题）作用在组内。抽屉顶部也标出来源，单个会话不会认错出处。

**检索有两种**：工具栏的「标题 / 正文」开关。「标题」是本地一遍索引过滤（标题、项目、
摘要），即打即筛；「正文」把请求交给服务端读全文（多词按 AND），回来的是**命中片段**而
不是标题巧合——行里直接标出关键词（`<mark>`），并写清「N 处命中」、来源与项目，点开就是
那个对话。正文模式输入有 220 ms 防抖，并丢弃过期结果，边打字边改词不会看到上一轮的答案。

抽屉里连着的工具调用/结果收进一个原生 `<details>`（「N 条工具记录」），点开才展开，
所以一屏看到的是你和模型的对话，而不是一堆 tool 输出。

**抽屉打开在会话末尾**：一个几千条的会话，打开时贴底显示最新 200 条，底部一行小注写
「显示最近 200 条（第 4105–4304 条）/ 共 4304 条」，上面一条「载入更早」按钮一次往上
取一页，滚动位置按「距底部多远」保持，正在读的那段不会跳走。

正文**渲染 Markdown**：`page/app.js` 里自带一个约 120 行的极简渲染器（围栏代码、标题、
有序/无序列表、引用、分隔线、表格、行内码 / 粗体 / 斜体 / 删除线 / 链接）。页面是三个
静态文件、离线运行、插件帧也不放行 CDN，所以不引第三方解析器；文本先 `esc()` 再只加
它自己生成的这几个标签，会话内容注入不了标记。工具条目仍按等宽纯文本渲染（它们是日志，
不是排版文本）。

版式与色板取自 [Tone](https://tonenote.chendahuang.com)：纯画布、发丝级分隔线、
紧字距的大标题、等宽小注、扁平块。深浅两套 token 全在 `page/app.css` 顶部的变量里，
跟随系统；`?theme=dark|light` 可钉住一套。

字体走系统栈（`Inter` → `Segoe UI` → `PingFang SC` / `Microsoft YaHei`，等宽
`IBM Plex Mono` → `Cascadia Mono`）：页面离线，`@font-face` 拉不到 woff2 只会白屏。

## 导出：合并，还是分开

每行左边有一个勾选框，列表上方出现工具条：`全选这 N 个` / `清空` / `已选 N 个` /
格式（`markdown` `json` `jsonl`）/ **合并导出** / **分别导出**。两种都能带任意多选：

- **合并导出**——一个文件，`markdown` 时首部是「# 对话仓导出 · N 个会话」加一张
  目录（`01. 标题 — 来源 · 项目 · 时间 · 轮数`），正文按 `## 01. 标题` 分节，
  每节自带来源/项目/时间/计数的抬头；`json` 是 `{conversations:[...]}`，`jsonl`
  是 manifest + 每会话的 conversation/turn/item 行。适合把一整段工作打包给一个人。
- **分别导出**——按选中顺序一个会话一个文件，文件名带序号和 id 尾段
  （`chat-vault-2026-12-24-09-24-01-01-490214.md`），因为同名文件一堆时
  `chat-vault-…-2.md` 根本认不出是谁。适合归档进各自的目录。

检索（正文）模式下选中的行也跟着走，工具条出现在命中列表上方，所以「搜到哪几次，
就把这几次一起导出来」不用先退出检索。导出完成后自动打开文件所在目录并定位到文件
（`explorer.exe /select,`），页面只在该动作被页面触发时才弹窗。

单个会话的导出走抽屉里的「导出 Markdown / JSON」，语义是一次导出、一个文件。

## 性能

页面是本地服务、每次动作都返回「统计 + 会话列表」，所以慢的地方不在网络而在重复读盘：
15 MB 的会话正文在旧版里被「打开抽屉」读一次、被「正文检索」每敲一次键读一次、
每次还把所有 item 摊平成一个数组再切片。

v0.5.0 的做法：正文按 `(path, size, mtime)` 缓存解析结果，文本与 `toLowerCase()`
副本各留一份（LRU 8 条 / 160 MB），索引与正文写盘后回填缓存；会话正文用紧凑 JSON
落盘（少一层缩进、几十万行少几 MB）；抽屉窗口改成**不摊平**的 `conversationWindow`，
从尾部按需取 200 条；扫描侧用「按采样率外推行数」代替整文件数行，JSONL 用
`indexOf` 单遍消费（`eachJsonl`），不再 `split` 出一整个字符串数组。

`bun test/perf.mjs` 打印每个操作的耗时（读一份真实库的副本，写操作排在最后，
先读一遍预热再计时——新写入的大文件首次读会被杀毒软件拦一下，不预热会量到 30 s 的假数）。
本机实测（2 会话 / 17.1 MB / 280 轮）：

| 操作 | 0.4.0 | 0.5.0 |
| --- | --- | --- |
| 扫描豆包工作（26 个候选） | 227 ms | 43 ms |
| 载入 15.9 MB 候选 | 57.5 ms | 46.9 ms |
| 导入该会话 | 53.5 ms | 37.6 ms |
| 正文检索（冷，首次解析） | 188 ms | 117 ms |
| 正文检索（热，×10 均值） | 133 ms | 3.6 ms |
| 打开抽屉（200 条窗口，冷 / 热） | 21.7 / 20.2 ms | 0.7 / 0.1 ms |
| 导出 1 个会话 markdown | 37.7 ms | 23.5 ms |
| 导出 2 个会话合并 markdown | 97.1 ms | 51.0 ms |
| 导出 2 个会话分别 markdown | 88.7 ms | 34.5 ms |

热路径（检索、开抽屉）是数量级的变化；写路径受磁盘与杀软影响，收益在 2 倍左右。

## 数据模型

```
<configDir>/chat-vault/
├── index.json                     # 索引：标题/项目/时间/计数/摘要，无正文
├── conversations/<id>.json        # 全文（唯一真相源）
├── exports/                       # 导出产物
└── imports.jsonl                  # 导入来源日志
```

索引会以**只读镜像**写进 `~/.config/magpie/plugins.json` 的 `options.vault`
（≤300 个会话、每条摘要 180 字），供没有服务时的页面读取；正文字节从不进 options，
否则每次写入都在重写一个几十 MB 的 plugins.json。

## 已知边界（写清楚，免得被当成 bug）

- 扫描只读、不改任何来源；Codex 的 rollout 是 zstd 压缩，导入时才解压（本机约 1.6 GB）。
- 豆包工作的轨迹行没有时间戳，`updatedAt` 取轨迹文件的最后写入时间，`createdAt` 留空。
- **豆包会话的标题取 `assignment.md` 里最新一轮的实质需求**（不是第一轮）：这个文件是
  append-only 的每轮需求日志，会话往往是「起于一个问题、跑到别处」，读者记住的是它
  最后在干什么。最后一轮若只有「ok / 继续 / 好」，会往前找到最近一条说得清的需求；
  开头这类填充词也会先剥掉。豆包自己的侧边栏标题存在客户端的 LevelDB 里（运行中被锁定、
  且非对外接口），所以按「最新 query」这一口径对齐，重扫后重新导入即可刷新旧条目的标题。
- Claude Code 里注入的技能文本与环境包装会被过滤，自动化会话可能没有「第一句人话」，
  这类会话标题用 `项目 · 日期`；Claude Code / Codex 仍按各自应用的惯例用**第一句**命名。
- 页面里的「导出」是**写文件**，不是浏览器下载：产物落在 `<configDir>/chat-vault/exports/`，
  写完后由宿主进程替你**打开该文件所在的文件夹并选中它**（Windows 用
  `explorer /select,`，macOS 用 `open -R`，其它平台打开目录），提示里同时给出文件名和完整
  路径。打开文件管理器这件事只由页面发起（请求里带 `reveal: true`）——agent 调 `export`
  工具不会在谁的桌面上弹窗。插件帧不放行浏览器下载，所以不假装能弹保存框。
- 源端对超长条目的截断不会被抹掉：导入后 `truncated: true` 一直保留，`get` 里明示。
- 附件二进制不导出，只留占位文本。
- 导入的是「当时读到的快照」，之后再聊的内容要重新导入（`mode=merge` 按轮次合并）。
- 页面服务端口默认 43871，可在插件设置里改 `port`，或用 `MAGPIE_CHAT_VAULT_PORT`。

## 自测

用 magpie 自带的 Bun（`bun:sqlite` / `zstdDecompressSync` 都要）：

```bash
bun test/smoke.mjs     # 导出包的解析/导入/去重/检索/读全文/往返导出/镜像/移除
bun test/scan.mjs      # 四类来源的扫描与解析 + 页面服务的鉴权/接口/翻页/导出/检索
```

`scan.mjs` 用临时目录造假数据，并把四个根路径指过去，不会碰真实会话库；109 项断言覆盖
令牌（跨重启稳定、`.token` 落库）、预检与 `text/plain` 免预检、结构化 turns、末尾窗口与
`end` 翻页、空 id 不导出全库、空查询不返回全库、合并导出（一个文件 + 目录）与
`split` 分文件、紧凑落盘与缓存失效等。两份套件都在 CI 里跑（Ubuntu + Windows，
`.github/workflows/test.yml`）。

`bun test/perf.mjs` 是量时间用的，不参与断言、不进 CI（它读真实会话库的副本）。

页面本身另有一份无头校验（`.preview/`，不进包）：起一个假库，用 CDP 真点页面——分组、
候选整组选、导入、抽屉贴底、载入更早、正文检索与 `<mark>`、勾两行后合并导出（1 个文件）
与分别导出（2 个文件）、0 个 JS 错误，逐项打印。

## 发布清单

1. `package.json` 的 `repository.url` / `homepage` 指向本仓库。
2. 仓库加 topic `magpie-plugin`（magpie 发现页按它索引，约 10 分钟同步一次）。
3. 改代码就 bump `version`，否则已装用户不会更新。
4. 分享链接形如 `https://usemagpie.ai/p/github/Alleyf/magpie-chat-vault`（需已加 topic，
   发现页才索引得到）。
