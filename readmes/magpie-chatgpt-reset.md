# magpie-chatgpt-reset

一个 Magpie 插件页：在 Magpie 左侧「扩展 → 插件」下的 **ChatGPT 重置** 页面中，跟踪 [@thsottiaux](https://x.com/thsottiaux) 在 X 上发布的 ChatGPT 重置公告并显示下一次重置时间。

- GitHub：[huoshicang/magpie-chatgpt-reset](https://github.com/huoshicang/magpie-chatgpt-reset)
- npm：[magpie-chatgpt-reset](https://www.npmjs.com/package/magpie-chatgpt-reset)
- 许可证：[MIT](LICENSE)

该页面是 Magpie 的独立插件页（`magpie.page`），只出现在左侧插件分组，不嵌入任何供应商的编辑表单，因此不会在其他供应商设置里出现。

![Magpie 中的 ChatGPT 重置插件页](docs/plugin-page-in-magpie.webp)

> 真实 Magpie 窗口截图：左侧「扩展 → 插件」下选中「ChatGPT 重置」，显示北京时间 12/30 08:00、未过期倒计时、预告原文，以及当前使用的大模型解析。

## 功能

- **下一次重置**：解析预告推文，统一显示为**北京时间（Asia/Shanghai）**，并标注「未过期 / 已过期」与倒计时（过期后显示已超过预告时间）。有未来的预告时优先显示最早的一条；「4pm PST」按太平洋时间换算为北京时间次日 08:00。没有写 today/tomorrow 等日期、仅给带 PST/PT/Pacific 钟点的独立公告按发布时刻所在太平洋日期的次日该钟点理解（例如 12/31 14:10 PST 的「5pm PST」显示为北京时间 1/2 09:00；本地规则的「ship a reset by 4pm PST」也按次日理解）。
- **重置进行中**：识别「It is time」「something was pressed」等开始信号和「10–15 minutes」「Give it 15 mins」等时长，显示预计完成时间；若已超过预计时间仍没有完成推文，保留「等待完成公告」并标注「已过期」，不会自行推算成已完成。若之后出现更新的重置预告，则显示新的预告时间。
- **最新完成**：只采纳明确的完成推文（如「Reset landed」「all done」「Back to 100%」「Mostly propagated」），没有完成推文时不会推断完成。
- **最近动态（默认折叠）**：展开后列出与重置相关的推文（预告、开始、时长、完成等），每条都可跳到 X 查看原文。
- **大模型返回展示**：开启大模型辅助解析后，主页面的「大模型返回」区域展示模型原始回复，并逐条列出前 5 篇推文的发布时间、正文摘要、模型给出的北京时间或「没有」；使用缓存或解析失败回退时，原始回复仍会保留展示。
- **两种解析方式**：
  - 默认使用内置的本地规则，不调用大模型；
  - 可在页面的「解析设置」中开启**大模型辅助解析**。默认走本机 Magpie 网关，也可以从下拉菜单选择 Magpie 中配置的供应商，再选择具体模型（或让网关自动选择第一个模型）。不需要在插件里填写 Base URL 或 API Key；每次从公开推文中选出最新 **5 篇原创推文**（跳过回复和转发），把每篇的**北京时间发布时间**和**顶层正文**一次性发给模型，让模型逐条返回北京时间（`YYYY-MM-DD HH:mm`）或「没有」。模型给出的时间既能校准规则已识别的预告，也能为「5pm PST」这类规则未识别出周期的独立公告创建新的重置预告；重置的开始、时长、完成仍由本地规则识别。缓存按整批 5 篇的发布时间、正文、提示词和模型配置复用——点赞数、回复数、媒体、引用及 RSS/API 元数据变化不会触发重新解析，请求失败或输出无效时自动回退到本地规则。
- **双语和主题**：跟随 Magpie 的中英文语言与亮/暗主题；自动更新倒计时，支持手动刷新。
- 推文原文按太平洋时间 `America/Los_Angeles`（自动处理 PST/PDT）解析，页面中所有时间固定显示为北京时间；不显示太平洋时区、推算说明或「尚未公布下一次重置」之类的提示。

## 安装

需要 Magpie 桌面应用，以及可访问 FxTwitter / FixupX 的网络环境（若 Magpie 配置了代理，宿主会跟随系统/环境代理）。X 数据抓取优先调用系统 `curl`（遵循代理环境，能避开 Bun 内置 `fetch` 偶发 HTTP 500 的问题）；系统没有 `curl` 时回退到 Node 的 `https` 模块直连。不需要登录 X 或填写 API Key。

### 从 Magpie 插件页安装

在 Magpie 左侧打开 **扩展 → 插件 → 发现**，搜索 **ChatGPT Reset** 或 `magpie-chatgpt-reset`。也可以通过插件详情链接打开：

<https://usemagpie.ai/p/github/huoshicang/magpie-chatgpt-reset>

本插件以 `magpie-plugin` topic 发布在 GitHub 上，Magpie 会在几分钟内（最多约十分钟）自动收录到「发现 → 非官方插件 · GitHub」；npm 包也可在插件页搜索到。发行包在 GitHub Releases 和 npm 上提供，首次安装后的运行时数据由宿主插件自动生成。

### 用命令行安装

macOS 上 Magpie CLI 位于应用包内，可以按 npm 包名或 GitHub 仓库安装：

```sh
MAGPIE=/Applications/magpie.app/Contents/MacOS/magpie
$MAGPIE plugin add magpie-chatgpt-reset
# 或者直接从 GitHub 安装：
$MAGPIE plugin add github:huoshicang/magpie-chatgpt-reset
```

如果 `magpie` 已在 `PATH` 中，把 `MAGPIE` 替换为 `magpie` 即可。参与开发时也可以在项目目录执行 `$MAGPIE plugin add "$(pwd)"`；本地路径安装直接引用源码目录，修改源码后让 Magpie 重新加载插件即可生效。

安装后：

1. 在 Magpie 左侧展开 **扩展 → 插件**，在底部「插件」分组中点击 **ChatGPT 重置**。
2. 首次打开会先拉取推文，通常几秒内显示数据。
3. 点击页面右上角「刷新」可立即重新抓取。

如果安装时 Magpie 已经在运行，侧栏暂时看不到「ChatGPT 重置」，请先打开一次侧边栏的「插件 → 已安装」页面（这会刷新插件清单），或重启 Magpie。

页面只属于左侧「扩展 → 插件」分组，不在「供应商 → ChatGPT」等编辑页中；这是从内嵌面板改为独立插件页后的预期行为。

卸载：

```sh
/Applications/magpie.app/Contents/MacOS/magpie plugin rm magpie-chatgpt-reset
```

## 大模型解析设置

展开页面底部的「解析设置」，勾选「使用大模型辅助解析」，然后选择：

- **供应商**：默认「Magpie 网关（自动选择模型）」；也可以从下拉列表选择 Magpie 中已配置的供应商（列表来自本机网关的 `/v1/models`）。
- **模型**：选供应商后只列出该供应商的模型；不指定时使用该供应商的第一个模型。

点击「保存并重新解析」后，设置会写入插件 options 并触发一次刷新（页面原地更新，不重新加载页面）。宿主会从本机 Magpie 网关（默认 `http://127.0.0.1:3425`，使用网关本地凭据）读取模型列表。对于最新 **5 篇原创（非回复、非转发）`@thsottiaux` 推文**，宿主把每篇的**发布时间（北京时间，UTC+8）**和**顶层正文**放在同一个批次里交给所选模型，并要求逐条返回 `YYYY-MM-DD HH:mm`（北京时间）或「没有」。提示词明确要求：无日期词、只给 PST/PT/Pacific 钟点的公告，按发布时刻所在太平洋日期的**次日该钟点**理解，再换算为北京时间（「5pm PST」示例返回 `2027-01-02 09:00`）。推文 id、互动数据、媒体、引用/回复元数据及 RSS/API 原始字段都不会发送给模型，仅保存在本地快照中。返回内容会逐行校验、检查日期合法性和合理时间范围；模型说「没有」不会删除规则识别的预告。页面会显示当前使用的是大模型还是本地规则、是否命中缓存以及失败回退原因；开启后主页面会展示**模型原始回复和每篇推文的逐条结果**，原始回复最多保留 4000 字符。

说明：

- 默认关闭大模型解析，因此默认没有模型调用开销。
- 供应商与模型列表来自 Magpie 网关；如果网关不可用，页面会显示上次缓存的模型列表或提示在 Magpie 中配置供应商。
- 通过网关调用会使用你为 Magpie 配置的供应商凭据与额度；如果所选模型较慢，宿主最长等待 60 秒后回退到规则解析。
- 整批 5 篇推文共用一次请求与一份缓存；仅在模型配置、提示词版本、这 5 篇中某篇的正文或发布时间变化，或有新原创推文进入最新 5 篇时才会调用模型。仅点赞数、回复数、媒体、引用、RSS/API 元数据或当前时间变化时会复用缓存，不会重复调用模型（再次刷新会显示「使用缓存」，原始回复与逐条结果仍会展示）。回复和转发不会挤占这 5 篇原创推文的位置。

## 刷新机制

- 插件页 iframe 处于沙盒中、没有联网权限；数据抓取由宿主插件 `index.mjs` 完成，结果写入插件目录下的快照 `page/data.js`，页面只读取这个快照。不要手动编辑 `page/data.js`。
- 宿主插件加载、`options` 变更（也就是点击页面里的「刷新」或保存解析设置）时会刷新；聊天请求经过 `codex` / `chatgpt-api` 时也会在距上次尝试至少 5 分钟后后台刷新。页面可见期间还会定期检查数据是否超过约 5 分钟未更新，并触发同样的刷新。
- 刷新过程中先写入带 `refreshing: true` 的旧数据快照并显示「正在后台更新」；成功则覆盖快照，失败则保留旧数据并显示错误提示，不会清空已有重置信息。
- 页面通过动态加载同源的 `data.js` 快照来**原地更新**数据和倒计时，不调用 `location.reload()`，也不改动 URL hash；宿主后台刷新完成后，页面约每 3 秒检查并自动同步新快照，输入中的解析设置不会被刷新重置。
 - 由于 CLI 的 `plugin options` 会**替换**整个 options JSON，用 CLI 手动触发刷新时请先取出当前 JSON 再只改 `refreshAt`，或直接使用页面上的「刷新」按钮。示例：

```sh
MAGPIE=/Applications/magpie.app/Contents/MacOS/magpie
CUR=$("$MAGPIE" plugin options magpie-chatgpt-reset)
"$MAGPIE" plugin options magpie-chatgpt-reset "$(node -e 'const o=JSON.parse(process.argv[1]); o.refreshAt=Date.now(); console.log(JSON.stringify(o));' "$CUR")"
```

## 数据源与解析

- 并行请求 5 个公开来源：FxTwitter RSS（普通列表、包含回复的列表）、FixupX RSS（普通列表、包含回复的列表）、FxTwitter v2 用户推文 API；按推文 id 去重，RSS 文本优先于 API 文本。
- 每条规范化推文同时保留来源的全部原始信息：RSS 条目保存在 `item.rss`（未改动的 `rawXml`，以及解码后的 `title`、`link`、`guid`、`pubDate`、`descriptionHtml`，含引用、媒体附件等）；API 条目保存在 `item.api`（整行 FxTwitter 数据，含作者资料、指标、引用/回复对象、媒体和 `raw_text`/facets）。合并去重时两个来源的完整快照都会被保留，不会被较短的另一来源覆盖；RSS 与 API 各自更新自己的快照。
- 只采纳作者为 `thsottiaux` 的推文；RSS 正文解析会去掉 `<blockquote>` 内引用/回复的他人推文，避免把别人说的 reset 误认成公告。
- 过滤闲聊、产品更新和 `banked reset` 等非重置公告内容。
- 支持的预告写法示例：`Reset lands by 4pm PST`、`Reset landing tomorrow by 4pm PST`、`Global reset tomorrow around 4pm PST`、`ship a reset by 4pm PST`、`by EOD`、只给日期等。没有日期词且在发布后两小时内说 ship/release/deliver a reset 的 by/before/around 钟点，按次日理解；带 today/tomorrow 的表述不受影响，进行中的 `propagated by 6pm PST` 更新保持当天。
- 如果次日只发 `We will reset again tomorrow` 这类不带钟点的后续预告，会继承前一天最近一条精确预告的太平洋钟点（例如 16:00 → 北京时间次日 08:00）；规则解析和开启大模型辅助解析时都会做这一步。
- 支持的开始/时长/完成信号示例：`It is time`、`something was pressed`、`takes 10-15 minutes`、`Give it 15 mins`、`Reset landed`、`done now`、`all done`、`Back to 100%`、`Mostly propagated`。
- 规则解析（时间解析、分类和重置周期重建）在 `lib/parser.mjs` 中以纯函数实现，可用 `node --test` 单独验证。
- 可选的大模型解析在 `lib/llm.mjs` 中：筛选最新 5 篇原创推文、构造单批提示词、解析逐条回复、校验并合并到重置周期、缓存与失败回退都在这里；`index.mjs` 只负责从 Magpie 网关读取模型列表、解析供应商/模型选择并发起一次 Chat Completions 请求（普通文本返回编号行 `1：YYYY-MM-DD HH:mm` 或 `1：没有`，不含 `response_format`、温度或其他复杂参数）。
- 发给模型的每条推文只有「发布时间：北京时间（UTC+8）」和「正文：顶层推文文本」，按发布时间从早到晚编号为 1–5。不发送推文 id、太平洋时间、RSS/API 原始字段、互动指标、媒体、引用内容或事件生命周期规则；模型不返回 JSON、周期、开始/完成状态或时长。应用模型时间前会校验日期与合理范围，不会把已证明的次日 `ship a reset by 4pm PST` 截止时间错误提前回发布当天，也不会把规则已识别的开始/完成推文改造成新预告。模型给出有效时间时，若该推文还没有规则周期，会新建一个 `scheduleLlmCreated` 预告周期并写入事件；生命周期事件仍由规则提供。缓存指纹覆盖模型配置、提示词版本、系统提示词（`LLM_PROMPT_VERSION = 8`），以及整批 5 篇推文的顶层正文和发布时间。

## 已知限制

- 依赖 FxTwitter / FixupX 的公开接口。这些接口偶尔会返回 500、404、503 或超时；插件会并行尝试多个来源并保留上一次成功的快照，但首次安装时若所有来源都不可用，只能显示加载失败。
- 不登录 X、不绕过限流，也不是实时推送：自动刷新粒度约为 5 分钟，且依赖上述第三方源能看到目标推文。
- 推文是自由文本，规则解析依靠启发式判断，模糊说法可能漏判或误判。启用大模型辅助解析后，模型能补出规则漏掉的独立钟点公告并校正预告时间，但仍取决于所选模型能力和推文内容；模型说「没有」或失败时会保留规则时间，不会删除规则周期。插件不会根据开始公告的时长推断完成；只有出现明确的完成推文才会标记「已完成 / 基本完成」。
- 通过 Magpie 网关调用模型会受所选供应商的可用性、速率限制和延迟影响；网关或模型失败时会回退到规则结果。
- 如果 @thsottiaux 改名、更换发布账号，或 FxTwitter 改变 RSS/API 格式，解析器可能需要相应更新。
- 插件页是独立页面，只在左侧「扩展 → 插件」中显示，不会嵌入 Magpie 的供应商编辑表单。若希望边配置供应商边看重置时间，需同时保持该插件页。

## 开发与测试

需要 Node.js 20+。

```sh
node --test
```

当前共 27 个测试（规则解析 15 个 + 大模型解析 12 个），覆盖实体解码、引用内容剔除、作者过滤、来源合并、太平洋时区/夏令时、预告与时长解析、噪声过滤、真实推文样本重建、无完成推文时不推断完成、次日钟点继承与未来预告优先，以及 LLM 配置、只选最新 5 篇原创推文且跳过回复/转发、只发送北京时间发布时间与正文、批量解析北京时间或「没有」、创建/校准预告周期并保护生命周期事件、缓存与失效、失败回退及原始返回和逐条结果展示字段。

目录说明：

| 路径 | 作用 |
| --- | --- |
| `index.mjs` | 宿主插件：并行抓取、Magpie 网关模型列表、刷新节流、LLM 调用与 `chat.headers` 钩子 |
| `lib/parser.mjs` | RSS/API 解析、时间解析、推文分类、周期重建与摘要 |
| `lib/llm.mjs` | 可选的大模型重置时间提取：最新 5 篇原创推文、仅发送发布时间与正文、逐条返回北京时间或「没有」、校验、创建/合并周期、缓存与回退 |
| `package.json` | Magpie 插件清单，声明独立插件 `page` 与 `refreshAt`/`llmEnabled`/`llmProvider`/`llmModel` 选项 |
| `page/index.html` | 插件页入口（只加载 classic 脚本和页面样式） |
| `page/panel.js` | 页面视图、状态推导、倒计时、刷新协议、模型原始返回与逐条结果展示、解析设置与供应商下拉 |
| `page/panel.css` | 页面样式，适配 Magpie 主题变量和窄宽度 |
| `page/icon.svg` | 插件页侧栏图标 |
| `page/data.js` | 宿主在运行时生成的数据快照缓存（已忽略，不进入 Git 仓库或 npm 包） |
| `test/parser.test.mjs` | 规则解析的 `node:test` 单元测试 |
| `test/llm.test.mjs` | 大模型时间提取、输入字段、北京时间解析、合并、缓存与失败回退测试 |
| `test/fixtures/feed_sample.xml` | 真实公开推文样本 + 一条伪造作者干扰项 |
| `docs/plugin-page-in-magpie.webp` | Magpie 左侧「扩展 → 插件」中独立插件页的真实截图（暗色主题） |
| `LICENSE` | MIT 许可证 |
