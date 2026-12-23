# 科研资源库（magpie 插件）

把 Muse 里的「科研资源库」搬进 magpie：一个插件包同时提供

- **页面**：magpie 窗口侧栏 Plugins 组里的「科研资源库」标签页。左侧集合栏、搜索、按类型筛选、添加、详情抽屉里改状态/评分/集合、导出/导入。
- **agent 工具**：`research-library_search` / `_list` / `_add` / `_update` / `_collections` / `_refresh_icons` / `_stats` / `_graph`，通过 magpie 的 MCP 服务器提供给所有 agent（Claude Code、Codex 等）。写论文、画图前 agent 可以先查库里有没有现成的 Skill，收藏新链接时也能直接入库，也能维护拓扑关系。
- **科研拓扑图**：顶部切换「资源库 / 拓扑图」。资源按科研环节（选题调研 → 方案设计 → 实验实现 → 数据绘图 → 论文写作 → 润色投稿）排成泳道，连线表示关系：前后衔接（流动画箭头）、并列替换（双向虚线）、配合组合（点线）、参考启发（细灰线）。

首次打开页面时，库里已带入 15 条资源与 3 个示例集合（论文写作 / 实验工程 / 待整理收件箱）。这是通用资源库，不绑定任何课题：集合完全由你管理，任何集合都能改名、删除（包括最后一个），删集合不会删资源（移到收件箱或未分类）。

## v0.6.0 更新：一键生成 Agent 提示词 + GitHub 仓库自动补全 + 架构纠正

### 一键生成给 agent 的提示词（页面 + agent 工具）

- 页面顶部新增「**生成 Agent 提示词**」按钮：按当前筛选 / 全部 / 仅 Skill / 仅选中四种范围生成提示词，可自定义开头引导语、勾选是否内联提示词正文与资源关系，**一键复制**。
- 提示词按**科研环节**分组，组内再分「可用 Skill / 可用提示词 / 其他资源」三类，每条含名称、用途、场景、标签、链接与 star 数；末尾附资源关系与总数。Skill 条目显示「仓库名（内含 skill：xxx）」，多 Skill 仓库不会被误读成单一技能。
- 新增 agent 工具 `prompt`（scope 支持 all / skills / prompts / collection / stage），agent 可直接取用这段提示词。

### 给定 GitHub 仓库即可，不必提供内容

- `add` 工具只要给一个仓库地址，就会自动抓取并填入：**star 数、仓库 description、topics、语言**；仓库没写描述时用 **README 摘要**兜底；Skill 仓库额外读 `SKILL.md` 的 name/description（支持子目录）。
- 抓到的 description 写入 `summary`，**topics 单独存为 `repoTopics`**（不混入你的中文分类标签），但可被搜索命中；`repoMeta` 保留原始元信息。
- 多 Skill 仓库保留仓库名作标题，只把其中一个 skill 记进 `skillName`。

### ⚠️ 架构纠正：页面沙箱没有外网（重要）

用真实 magpie 实例（v0.1.7125）抓取插件页的 HTTP 响应头，确认其 CSP 为：

```
Content-Security-Policy: sandbox allow-scripts; default-src 'none'; ... connect-src 'none'; frame-src 'none'; ...
```

`connect-src 'none'` 意味着**页面 JS 无法发起任何 fetch / XHR / WebSocket**。因此 v0.5.x 里「页面直接抓 GitHub」的方案在真实 magpie 中不会生效（v0.5.1 的实测是在无 CSP 的无头浏览器里做的，测试环境不具代表性）。本次一并纠正：

- 页面侧不再自行联网。抓取全部收敛到 **agent 侧**（插件宿主跑在 Bun 里，不受页面沙箱限制）。
- 页面里新增 GitHub 资源后标记为「**待补全**」（卡片上有黄标），并在「待补全元信息」面板列出缺什么、附一段可直接粘贴给任意 agent 的补全指令。
- agent 侧 `enrich` 工具会**自动处理这些待补全项**（无需手动指定 ids），补完自动清除标记。
- 页面详情里的「交给 agent 补全」按钮会标记该条并把补全指令复制到剪贴板。
- 页面仍能离线做的事：按 URL 推导标题/类型/来源、渲染内置品牌图标（内联 SVG）、生成提示词。

### 其它

- 种子数据的 star / skillName / repoMeta / repoTopics 已用真实网络补全（14 条 GitHub 资源），首次打开不再有大批「待补全」。
- `repoTopics` 纳入检索，`search` 可直接用仓库自带 topic 找到资源。

## v0.5.3 更新：GitHub API 限流兜底 + 失败原因可见

- **修复「补全元信息显示 0 更新」**：GitHub 未认证 API 限流 60 次/小时，配额耗尽后所有抓取返回 403，旧版静默吞错，只显示「0 条有更新」，看不出原因。现在：
  - **限流自动兜底**：GitHub API 返回 403 时，自动改用 shields.io 抓取 star 数（无配额限制、支持跨域），能拿到近似值（如 `12.5k`），不再空手而归。标记 `starsSource="shields"` 表示近似值，`"github"` 表示精确值。
  - **失败原因可见**：补全完成后的提示会明确显示「N 条 star 为备用源近似值」以及「GitHub 接口限流（约 HH:MM 重置）」或「N 条抓取失败」，不再只报一个数字。
  - **单条「重新解析」同样显示原因**，不再笼统提示「未发现新元信息」。
- **数据持久化提醒**：magpie 运行时内存是数据真相源，直接改配置文件会被覆盖。因此补全请在国内插件页面点「补全元信息」按钮（经 bridge 写入），不要手改 `plugins.json`。限流期间补到的是近似值，配额重置后点详情「重新解析」可换成精确值。

## v0.5.2 更新：批量补全按钮 + 手工解析 + 子目录 SKILL.md

- **补全元信息（批量）**：顶部工具栏新增「补全元信息」按钮，一键扫描全部资源，补齐缺失的 star 数与 Skill 描述，后台逐个抓取、显示进度、完成后自动保存。已有信息不会被覆盖。
- **重新解析（单条）**：详情面板新增「重新解析」按钮，对单条资源强制重抓图标 / star / Skill 描述（含真实图标）；改动链接也会自动重抓。
- **子目录 SKILL.md 支持**：Skill 元信息提取不再只读仓库根目录——通过 GitHub trees API 递归查找 `SKILL.md`（含 `skills/xxx/SKILL.md` 等子目录），取最浅路径的 frontmatter 作为 name/description。
- **现有数据已补全**：本次已将库内 19 条资源全部补上真实图标、16 条 GitHub 资源补上 star、10 个 Skill 补上 skillName。
- 升级：替换文件夹、插件关掉再打开即可看到新按钮与补全后的数据。

## v0.5.1 更新：页面直接抓取，不再依赖 agent

- **star / Skill 描述改为页面抓取**：经实测，页面可直接 `fetch`（GitHub API 与 raw.githubusercontent.com 均可达）。现在在页面里添加 GitHub 仓库 / Skill 资源后，会**立即自动抓取** star 数与 `SKILL.md` 的 `name` / `description`——不再需要让 agent 跑 `enrich`。抓取在后台进行，完成后卡片与详情即时刷新并保存；网络失败静默保留已填信息与内置图标。
- **编辑链接自动重抓**：在详情里改动资源链接，会自动清空图标并重新抓取 star / Skill 信息。
- agent 侧 `enrich` 工具仍保留（用于批量/强制刷新已有资源），但页面日常添加已不依赖它。

## v0.5.0 更新：富元数据 + 提示词管理 + 拓扑图置顶

- **自动获取图标（页面即时）**：添加资源后立刻显示内置品牌图标（GitHub / X / 抖音 / 小红书 / B站 / 微信公众号 / 知乎 / 论文 / 提示词 / Skill），不再只有字母头像。图标以 data URI 内嵌，离线也能显示。
- **GitHub star 数**：GitHub 仓库/Skill 资源自动抓取 star 数（GitHub API + 页面 fetch），卡片与详情显示 `★ 数量`，导出 JSON/Markdown 也带上。未认证 API 限流 60 次/小时，抓不到不影响入库，之后补。
- **Skill 元信息自动提取**：Skill 类型入库时尝试读取仓库根目录 `SKILL.md` 的 YAML frontmatter，把 `name` 作为标题、`description` 作为用途，并记住 `skillName`；抓不到则保留你填写的标题/用途。
- **提示词资源管理**：新增「提示词」资源类型。添加面板选「提示词」后整段文本作为一条提示词，`prompt` 字段存正文，详情里可编辑并「复制提示词」一键取用；类型筛选、搜索（正文可被搜到）、导出均支持。种子数据附 1 条示例。
- **拓扑图置顶**：拓扑图 DOM 移到主体顶部，并设为默认视图，打开即见科研流程全景；「资源库」仍可一键切换。
- **agent 工具**：新增 `enrich`（ids 可选、force 可选）——一次补全图标 / star / Skill 描述；`add` 入库即自动补全；`search`/`update` 支持 prompt 与 stars 等字段。
- 升级：替换文件夹、插件关掉再打开，数据保留；旧资源打开页面时自动补内置图标与新字段。

### 说明：star / Skill 描述的抓取时机

v0.5.1 起由**页面直接抓取**：页面内添加资源、或在详情里改动链接时，即时 `fetch` GitHub API 与 `SKILL.md` 补全 star / Skill 名称与描述，无需 agent。agent 侧 `enrich`（可指定 `ids`、`force=true` 全量重抓）仅作为已有资源的批量/强制刷新手段保留。未认证 GitHub API 限流 60 次/小时，抓取失败不影响入库。

## v0.4.1 更新：中文分享文本解析（抖音等）

- **抖音分享口令**：整段粘贴如「…【标题】长按复制打开抖音，即可阅读文章 口令…」即可解析入库——标题取【】内、口令单独保存（详情里「复制口令」，复制后打开抖音粘贴）、无链接时不编造 URL，预览会提示「无链接，靠口令打开」；带 `v.douyin.com` 链接的格式同时解析作者与 #话题标签。
- **同机制支持**小红书（xhslink）、B站（b23.tv）、微信公众号（mp.weixin.qq.com）、知乎分享文本；链接自动去跟踪参数。去重按链接 → 口令 → 类型+标题；搜索可按口令找；类型筛选含抖音等新类型，卡片显示平台色字母头像（抖/红/B/微/知），agent 入库时尝试抓平台图标。
- **agent 工具**：`add` 新增 `text` 参数，分享文本原文整段传入即可；`url` 改为可选（与 text 至少给一个）。
- 升级：替换文件夹、插件关掉再打开，数据保留。

## v0.4.0 更新：科研拓扑图

- **拓扑图视图**：顶部「资源库 / 拓扑图」切换。环节泳道从左到右展示科研完整流程，节点带真实图标与状态点；连线四种关系各有视觉语言——**前后衔接**（墨蓝实线流动动画 + 脉冲点）、**并列替换**（琥珀虚线双向箭头）、**配合组合**（绿色点线）、**参考启发**（细灰线）。种子数据已按现有 15 条资源预置 20 条关系。
- **交互**：悬停节点高亮其邻居与连线、其余变淡；搜索时匹配节点描边高亮；点节点打开详情；点连线编辑类型/标签或删除；拖节点换环节/排序（自动保存）；拖背景平移、Ctrl+滚轮或按钮缩放、「适应」一键全览；图例可开关每种关系；集合/状态/标签筛选同样作用于拓扑图。
- **建关系**：点「＋ 添加关系」后依次点起点、终点节点选类型；或在资源详情的「关系」区添加/删除。
- **环节完全自定义**：「管理环节」可新建、改名、颜色、左右排序、删除（资源变未归类）；详情与添加表单可选环节。旧数据升级时自动补环节与种子关系（你删掉的关系不会复活）。
- **agent 工具**：新增 `graph`（list / add_edge / remove_edge / set_stage / 环节管理）；`search`/`add`/`update` 支持 `stage` 与 `stage:` 搜索语法；`stats` 含环节与关系统计。导出 JSON/Markdown 含环节与关系，导入合并会按链接重映射关系端点。
- 尊重系统「减少动态效果」：开启后流动动画与脉冲关闭。

### 从 v0.3.0 升级

同下：替换文件夹、插件关掉再打开。旧数据保留，打开页面即自动补上环节泳道与预置关系。

## v0.3.0 更新

- **集合完全用户自有**：去掉内置「TKGR 课题」集合（旧数据里空的 TKGR 集合会在打开页面时自动移除，有资源则保留）；任何集合都能删，包括最后一个，资源移到「待整理收件箱」或变为「未分类」；零集合也能正常用。集合可设颜色与图标（emoji）。
- **资源**：置顶、使用次数/最近使用、状态流（待评估/已收藏/在用/已弃用）、详情里可编辑全部字段、标记已使用、复制一条、删除可撤销。
- **查找**：搜索支持 `tag:` `type:` `status:` `collection:` `pinned:yes` 语法与多关键词；`/` 或 Ctrl+K 聚焦搜索；状态 chips、标签云、五种排序、卡片/列表双视图（偏好会记住）。
- **批量**：多选后批量移动集合、加标签、删除（可撤销）。
- **添加**：多行粘贴一次导入多条（GitHub / X / arXiv / 网页 / 纯文本笔记），解析预览、重复标记。
- **导入导出**：导出 JSON（含图标）/ Markdown / 下载备份；导入可选合并（去重）或整体替换，带预览计数。
- **agent 工具**：新增 `stats`；`search` 支持 status/tag/pinned 过滤与搜索语法；`add`/`update` 支持置顶、状态、全部字段；`collections` 支持颜色/图标且可删最后一个集合。

### 从 v0.2.0 升级

同下：替换文件夹、插件关掉再打开。旧数据保留；空的「TKGR 课题」集合会自动移除。

## v0.2.0 更新

- **真实图标**：15 条种子资源带上了 GitHub 作者头像 / X 图标（以 data URI 内嵌，页面沙箱无网络也能显示）。agent 用 `add` 工具入库时会自动抓图标；已有资源缺图标时让 agent 跑一次 `refresh_icons` 补齐。页面里手动添加的资源先显示字母头像，之后用 `refresh_icons` 补。
- **界面重做**：Tone 纸面风格——暖白纸面、墨色文字、发丝边框、左侧集合栏、卡片两行摘要省略、详情抽屉带遮罩（点遮罩或 Esc 关闭），深色主题跟随 magpie。
- **集合自定义管理**：页面集合栏点「管理」可新建、改名、改描述、上下排序、删除集合（其中资源移到「待整理收件箱」或第一个剩余集合；只剩一个集合时不能删）。agent 也可用 `collections` 工具做同样的事；`add` 时指定不存在的集合会自动新建。

### 从 v0.1.0 升级

数据存在插件 options 里，不随文件夹走，所以升级不会丢数据：

1. 解压新 zip，**用新文件夹内容替换旧的 `magpie-research-library/` 文件夹**（保持路径不变），或删掉旧文件夹后把新文件夹放到原位置。
2. 在 magpie 的 Plugins 里把插件**关掉再打开**，让它重新加载页面与工具。
3. 打开「科研资源库」页面：旧数据会自动补上图标并保存，你的集合与资源原样保留。

## 安装（首次）

### 从 GitHub 安装（推荐）

```bash
magpie plugin add github:Alleyf/magpie-research-library
```

或者在 magpie 的 **Plugins → Add a plugin** 里粘贴上面的 `github:` 地址。GitHub 版本会在 **Plugins → 发现 → 非官方插件 · GitHub** 中出现（仓库打了 `magpie-plugin` topic，magpie 每约十分钟同步一次）。

### 本地文件夹安装

解压 zip 后，在终端执行（路径换成你解压的位置）：

```bash
magpie plugin add ./magpie-research-library
```

或者在 magpie 里打开 **Plugins → Add a plugin**，把解压后的文件夹路径填进去。文件夹是原地加载的，之后不要移动/删除它（移动后重新 add 一次即可）。

装好后：

- 页面在侧栏 Plugins 组，名为「科研资源库」。
- 工具出现在 **Library → MCP** 标签里（以插件名为一个服务器）；MCP 地址是 `http://127.0.0.1:3425/mcp/magpie/tools`，勾选给哪些 agent 由你在 Library 里决定。

## 数据存哪

唯一数据源是 magpie 配置目录 `~/.config/magpie/plugins.json`（Windows 上是用户目录下同样的 `.config\magpie` 路径；设置了 `XDG_CONFIG_HOME` 时在其下）里本插件条目的 `options.library`。页面通过 `magpie.options` 读写它，agent 工具直接读写同一处，所以两边看到的是同一份数据。图标以 data URI 存在每条资源的 `icon` 字段里。

几个注意事项：

- **agent 用工具加了资源后，页面需要重新打开**（切走再切回标签页）才能看到新条目；如果仍是旧数据，把插件在 Plugins 里关掉再打开，强制 magpie 重新读取 options。
- **抓取在 agent 侧完成（v0.6.0 实测纠正）**：插件页面的 CSP 是 `connect-src 'none'`，页面 JS 无法联网，所以 star 数、仓库描述/topics、SKILL.md 名称与描述一律由 agent 侧的 `enrich` / `add` 工具抓取（插件宿主在 Bun 里运行，不受页面沙箱限制）。页面里新增的 GitHub 资源会标「待补全」，让 agent 跑一次 `enrich` 即可补齐。图标始终显示内置品牌图标（内联 SVG），不会退化成字母头像。
- 备份：页面「导出」复制/下载 JSON 存好即可；「导入」可合并（去重）或整体替换。

## 发布与安装规范

本仓库按 magpie 的 GitHub 插件发布规范组织：

| 要求 | 本仓库的落实 |
|---|---|
| 仓库公开、`package.json` 在根目录 | 已满足，`package.json` 即根目录插件清单 |
| 加载的文件必须提交进仓库 | `index.js` / `lib.js` / `page/` / `data/` 全部入库，无构建产物依赖 |
| 仓库打 `magpie-plugin` topic | 已打（另有 `magpie`、`opencode-plugin`、`research`、`research-library`） |
| 标准 LICENSE 文件 | `LICENSE` 为未改写的 MIT 正文，GitHub 可识别为 MIT，与 `package.json` 的 `license` 一致 |
| 非 fork、非归档 | 已满足 |
| 展示字段 | `magpie.name`（≤80 字节）、`magpie.summary`（中英各 ≤300 字节）、`magpie.icon`（data URI，<1 MB） |
| 安装命令 | `magpie plugin add github:Alleyf/magpie-research-library` |

安装后 magpie 会把它列在 **Plugins → 发现 → 非官方插件 · GitHub**（magpie 最多每十分钟同步一次 GitHub，仓库打上 topic 后几分钟内出现）。分享链接：`https://usemagpie.ai/p/github/Alleyf/magpie-research-library`。

版本更新：改完代码请同时 `bump package.json` 的 `version` 再提交，否则用户侧不会收到更新提示。GitHub 插件没有版本号可比，magpie 以分支/标签指向的提交判断是否有更新。

## 与 Muse 版的关系

Muse 里的科研资源库和这个插件是**两份独立数据，不会自动同步**。建议之后以 magpie 这份为准（agent 能直接用），Muse 版留作备份。需要搬数据时用两边的导出/导入 JSON 手动同步。

## 卸载

在 magpie 的 Plugins 里移除该插件（或 `magpie plugin remove magpie-research-library`，以 `magpie plugin --help` 为准）。卸载前建议先在页面导出 JSON 备份，因为数据存在插件 options 里，移除插件可能一并清掉。
