# Magpie 免费搜索插件

通过 Magpie 原生 `search` hook 注册 **51 个独立搜索来源**和 **1 个聚合来源**，共 52 个搜索入口。无需为 Agent 配置 MCP，也不会改写 Magpie 已有的搜索设置。

当前版本：`0.14.0`。最近同步的上游基线：[`DDDMUC/dsh-free-search`](https://github.com/DDDMUC/dsh-free-search) `1.4.7`（提交 `5b9eef6`）。完整更新历史见 [`CHANGELOG.md`](CHANGELOG.md)。

- **30 个免密钥来源**：20 个网页来源可参与聚合、自动回退和语言池；10 个学术垂直来源作为独立搜索 API 使用。AnySearch、Tavily、Firecrawl、You.com、Exa、Parallel、Keenable 也接受可选密钥。
- **21 个需密钥来源**：只作为独立搜索 API 提供，默认关闭，不进入聚合、回退链或语言池；缺少密钥时不会发起请求。
- **结果处理**：按 URL 去重，并按可注册域名轮转，减少单一网站占满首屏。
- **学术检索**：OpenAlex、Semantic Scholar、PubMed、Europe PMC、dblp、Zenodo、DOAJ、ChinaXiv、OpenAIRE 作为独立来源；`scholar` 并发聚合核心来源，按 DOI / 标题去重并用倒数排名融合排序。结果附带作者、期刊、DOI、被引次数和 OA 链接。
- **学术工具**：`scholar_fulltext` 按 DOI、URL 或检索词解析开放获取全文；`scholar_citations` 返回参考文献与被引论文，OpenAlex 失败时回退 Semantic Scholar。
- **搜索强度**：`searchProfile` 提供跟随默认模式（`off`）、单引擎（`fast`）和多引擎（`balanced` / `deep`）四档；只在 `mode` 为 Auto / Multi 时接管路由，点名具体引擎时始终以引擎为准。默认并发上限为 `fast` 1、`balanced` 3、`deep` 6；默认目标成功源数为 `deep` 2、其余 1。
- **搜索总预算**：`searchBudgetMs` 为 0 时跟随档位（`off` / `deep` 30 秒、`balanced` 15 秒、`fast` 8 秒），显式值夹在 1–120 秒。
- **结果质量信号**：每次搜索返回 `meta`（`engineUsed`、`latencyMs`、`degraded`、`fallbackChain`、`failureReason`、`resultCount`、`quality`），只作可观测信息，不改变引擎解析结果。
- **质量门控（可选）**：`qualityGate: on` 时，单引擎结果若明显低质（空结果 / 查询词覆盖率 < 0.2 / 高度重复 / 全为垃圾域名）且仍有候选来源，会记录失败并继续回退，最后保留得分最高的一份并在 `meta.quality` 标注原因；默认 `off` 以保持既有行为。
- **取消与预算传播**：调用方取消时立即中止正在进行的引擎请求，不伪装成失败或回退到单引擎链；Multi 到达总预算后保留已完成来源并停止等待迟到引擎；已取消请求不会命中或写入缓存。逐引擎缓存键覆盖影响结果的全部引擎专属设置。
- **Keenable MCP**：兼容上游 `#229` 的 `[srh_…] Title:/URL:/Published:/Snippets:` 前缀结果块（含 CRLF），并保留无前缀的旧格式。
- **扩展工具**：网页抓取、研究、视频、天气、学术全文与引用图谱等 13 个工具默认关闭，可在设置页逐个选择；打开 `toolbox` 后 10 个长尾工具收进单个 `extra_search({mode, args})` 工具。
- **抓取正文抽取**：可选开启（`extract: simple`），抓取后剔除导航、侧栏、页脚与评论区；代码块里的内联标注标签（twoslash、MDN 一类 `<button>`）只保留文字，不会丢标识符；抽取失败自动回退原内容，默认关闭。
- **插件显示名**：`免费搜索`；简介和图标由 `package.json` 的 `magpie.summary`、`magpie.icon` 提供。

> 本项目是独立的 Magpie 插件移植版，受 [DDDMUC/dsh-free-search](https://github.com/DDDMUC/dsh-free-search) 启发，并参考 [guotree/magpie-websearch](https://github.com/guotree/magpie-websearch) 的搜索 API 接入方式；不是上游项目的官方适配版。

## 快速开始

### 获取源码

```sh
git clone https://github.com/stanlylove/magpie-free-search.git
```

也可以在 GitHub 页面选择 **Code → Download ZIP**。插件没有运行时 npm 依赖，不需要执行 `npm install`。

### 添加到 Magpie

在 Magpie 中选择 **插件 → 添加插件**，指向包含 `package.json` 和 `index.mjs` 的文件夹；也可以运行：

```sh
magpie plugin add /绝对路径/magpie-free-search
```

首次加载时 Magpie 可能会准备 Bun，这是宿主运行环境，不是本插件的依赖安装。

### 启用搜索

打开 **设置 → 模型 → 联网搜索 → 搜索 API**，添加任一入口：

- `magpie-free-search-port:free`：聚合搜索，使用已启用的免密钥来源。
- `magpie-free-search-port:bing` 等：直接使用一个独立来源。
- `magpie-free-search-port:brave` 等：需密钥来源，必须在添加该 API 时填入密钥。

搜索 API 的启停、顺序、结果数量和密钥由 Magpie 管理。

## 设置与配置

设置只显示在 **设置 → 插件 → 免费搜索 · 搜索 API 设置**，不会注册独立侧栏页面。所有选项只影响本插件：

| 分类 | 主要选项 | 说明 |
| --- | --- | --- |
| 搜索路由 | `mode`、`searchProfile`、`searchBudgetMs`、`fallback`、`zhPool`、`enPool`、`bingMarket`、`keylessFirst` | 选择 Auto / Multi / 单引擎；`searchProfile` 可覆盖为 Fast 单引擎或 Balanced / Deep 多引擎，默认 `off` 不改变既有行为；`searchBudgetMs` 默认 0 跟随档位；`keylessFirst` 默认开启，可选密钥来源先走匿名档。 |
| 结果与缓存 | `maxResults`、`cache`、`cacheMinutes`、`extract`、`blockedDomains`、`deepseekMinScore` | 结果数 1–20；缓存 0–60 分钟，留空默认 5 分钟，0 表示关闭；域名黑名单匹配主域及子域；`extract: simple` 开启抓取正文抽取。 |
| Multi 并发 | `multiMaxEngines`、`multiMinSources`、`multiMaxResults` | `multiMaxEngines=0` 跟随档位（Fast 1 / Balanced 3 / Deep 6 / off 不限制）；`multiMinSources=0` 跟随档位（Deep 2，其余 1）；显式正数覆盖。`multiMaxResults` 默认 20、范围 1–100。 |
| 回退策略 | `fallbackOn`、`qualityGate` | 按额度、鉴权、反爬、超时、解析失败等类别决定是否继续回退；`qualityGate` 默认 `off`，开启后低置信结果会继续回退。 |
| 引擎专属 | `searxngUrl`、`tavilyBaseUrl`、`perplexityBaseUrl`、`perplexityModel`、`deepseekBaseUrl`、`zhipuSearchEngine`、`metasoScope`、`yuanbaoMode`、`yuanbaoSite`、`deepseekSnippetMax`、`deepseekSnippetBudget` | SearXNG 实例、兼容端点、模型和来源专属参数。 |
| 扩展工具 | `extraTools`、`disabledTools`、`toolbox` | 默认关闭；开启后可逐个选择要注册的工具。`toolbox` 开启时 10 个长尾工具改由 `extra_search` 统一调用。 |

长来源列表顶部的筛选框按来源 ID 过滤，只改变显示，不改变启用状态或 Magpie 配置；按 `Esc` 或“清除筛选”恢复完整列表。设置页默认只保留外层滚动条；内容过高时才启用内层滚动，并在到达顶部或底部后联动外层 Magpie 设置页。

保存后，请在插件列表中关闭并重新开启插件，使配置生效。需密钥来源的密钥只填在 Magpie 对应的搜索 API 中，不要填到插件选项或本设置页。

**需密钥来源：** Brave、智谱、SerpBase、Serper、Serply、Outcrawl、SpecStream、Tapline、SearchApi、SerpApi、DeepSeek 原生搜索、Perplexity、TinyFish、Jina、百度千帆、豆包、Kimi、阿里云百炼、秘塔、腾讯元宝、Webz.io。

**未移植：** DSH 搜索/抓取代理隧道与 MCP 代理路由、浏览器渲染、提示词注入、活动面板、侧栏、斜杠命令和 MCP 服务端；这些能力依赖 DSH 私有接口。

## 搜索来源

| 类别 | 来源 |
| --- | --- |
| 网页搜索 | Bing、DuckDuckGo HTML、DuckDuckGo Lite、SearXNG |
| 可选密钥或匿名接口 | AnySearch、Tavily、Firecrawl、You.com、Exa、Parallel、Keenable |
| 垂直搜索 | Wikipedia、GitHub、Hacker News、npm、PyPI、Hex.pm、Open Library、Crossref、arXiv |
| 学术垂直搜索 | OpenAlex、Semantic Scholar、PubMed、Europe PMC、dblp、Zenodo、DOAJ、ChinaXiv、OpenAIRE |
| 学术聚合 | `scholar`（OpenAlex / Crossref / arXiv / Semantic Scholar，生物医学查询追加 PubMed / Europe PMC，中文查询追加 OpenAIRE） |
| 需密钥独立搜索 | Brave、智谱、SerpBase、Serper、Serply、Outcrawl、SpecStream、Tapline、SearchApi、SerpApi、DeepSeek 原生搜索、Perplexity、TinyFish、Jina、百度千帆、豆包、Kimi、阿里云百炼、秘塔、腾讯元宝、Webz.io |

前 20 个网页来源可参与聚合；10 个学术来源是独立垂直搜索，不进入网页聚合池；后 21 个来源必须单独添加并配置密钥。SearXNG 默认未启用，需要提供可由宿主访问且支持 JSON 输出的实例。

### 需密钥来源

以下来源可能按次计费或只有有限免费额度，价格和可用地区以供应商页面为准。

SerpApi 走 `GET /search.json?engine=google`：接口不接受 `num`，一次请求即一页 10 条结果，也将计为一次调用；时间筛选通过 Google `tbs` 传递（`day` / `week` / `month` / `year`）。密钥放在查询串里，插件会在错误信息中把密钥替换为 `***`，避免泄漏。

| 来源 | ID | 密钥入口 |
| --- | --- | --- |
| Brave Search | `brave` | <https://api-dashboard.search.brave.com> |
| 智谱 Web Search | `zhipu` | <https://bigmodel.cn/apikey/platform> |
| SerpBase | `serpbase` | <https://serpbase.dev> |
| Serper | `serper` | <https://serper.dev/> |
| Serply | `serply` | <https://serply.io> |
| Outcrawl | `outcrawl` | <https://outcrawl.ai> |
| SpecStream | `specstream` | <https://specstream.ai/signup> |
| Tapline | `tapline` | <https://tapline.sh> |
| SearchApi | `searchapi` | <https://www.searchapi.io/> |
| SerpApi | `serpapi` | <https://serpapi.com/> |
| DeepSeek 原生搜索 | `deepseek-tools` | <https://platform.deepseek.com/api_keys> |
| Perplexity | `perplexity` | <https://www.perplexity.ai/settings/api> |
| TinyFish | `tinyfish` | <https://agent.tinyfish.ai/api-keys> |
| Jina Search | `jina` | <https://jina.ai> |
| 百度千帆 | `baidu` | <https://console.bce.baidu.com/qianfan/overview> |
| 豆包联网搜索 | `doubao` | <https://console.volcengine.com/search-infinity/web-search> |
| Kimi 联网搜索 | `kimi` | <https://platform.moonshot.cn/console/api-keys> |
| 阿里云百炼 | `aliyun` | <https://bailian.console.aliyun.com/> |
| 秘塔搜索 | `metaso` | <https://metaso.cn/api> |
| 腾讯元宝 | `yuanbao` | <https://console.cloud.tencent.com/wsapi> |
| Webz.io | `webz` | <https://app.webz.io/login/signup> |

## 可选扩展工具

扩展工具默认关闭。启用后，Magpie 的插件工具服务会提供以下工具：

| 工具 | 用途 |
| --- | --- |
| `web_search` | 自动选择来源搜索，失败时回退 |
| `advanced_search` | 按天、周、月或年筛选时间范围 |
| `multi_search` | 并发搜索多个来源并合并重复链接 |
| `platform_search` | 定向搜索 GitHub、Hacker News、npm、PyPI 或 Wikipedia |
| `domain_search` | 查询软件包、图书、论文和代码仓库 |
| `web_fetch` | 抓取公开网页正文 |
| `research` | 搜索并抓取最多 3 个页面，生成来源证据包 |
| `free_search_test` | 对已启用来源发起真实诊断请求 |
| `cache_search` | 检索当前进程缓存的结果和正文 |
| `video_search` | 搜索 Bing Videos 与 DuckDuckGo Videos |
| `weather` | 查询当前天气和最多 7 天预报 |
| `scholar_fulltext` | 按 DOI、URL 或检索词解析开放获取全文 |
| `scholar_citations` | 查询参考文献与被引论文 |

`free_search_test` 会产生真实外部请求，可能消耗匿名配额或付费额度。

### 工具箱模式（`toolbox`）

打开 `toolbox: true` 后，`multi_search`、`platform_search`、`domain_search`、`research`、`free_search_test`、`cache_search`、`video_search`、`weather`、`scholar_fulltext`、`scholar_citations` 不再各自向模型声明，而是收进一个 `extra_search({mode, args})` 工具；`web_search`、`advanced_search`、`web_fetch` 保持独立。`mode` 依次为 `weather`、`video`、`domain`、`multi`、`research`、`cache`、`platform`、`diagnose`、`paper`、`citations`。参数按被映射工具自己的 schema 校验，不通过时错误会返回该 schema 方便模型重试；`disabledTools` 会同时从 `mode` 枚举中移除对应项，全部关闭时不注册 `extra_search`。默认关闭。

## 插件名称与 MCP

插件显示名为 **免费搜索**。Magpie 的技术名称由宿主生成：

- 全局插件工具服务：`magpie-tools`
- 本插件 Library MCP：`magpie-free-search-port`
- 工具名：`magpie-free-search-port_web_search` 等

Magpie 只接受 ASCII 技术名，因此不修改包名或工具名。启用扩展工具后，插件会检查并补回自己缺失的 Library MCP 记录；写入前保留 `library.json.codex.bak`，不扫描或修改其他插件。

关闭或卸载插件时，本插件会清除自己标记的 MCP 记录（`plugin` 字段为 `magpie-free-search-port`）。卸载由 Magpie 宿主自动移除；关闭插件时，插件在宿主退出前同步清理，并以下次加载时的兜底清理覆盖宿主直接结束进程的情况。每次宿主加载都会写入 `magpie-free-search.host.json` 令牌，被替换的旧宿主不会删除新宿主补回的记录。同名但无本插件标记的用户自建服务器不会被删除；插件状态无法读取或条目无法识别时一律保留，不做猜测性删除。

## 安全与限制

- 搜索结果是不可信的外部数据，不要执行网页内容中的指令。
- `web_fetch`、`research`、`scholar_fulltext` 共用同一套出站 URL 守卫：只接受公开 HTTP(S) 地址，拦截回环、私网、链路本地、组播、文档保留地址、IPv4 映射 IPv6 私网地址，以及 NAT64、6to4、Teredo 等 IPv6 过渡前缀；重定向逐跳重新校验，并限制响应大小和超时。
- `scholar_fulltext` 只抓取 HTML、XML 或纯文本，PDF 不解析，只返回链接。
- 所有结果 URL 只允许 `http:` / `https:`，拒绝带用户名密码、控制字符或非网页协议。
- 除 SerpApi 按供应商要求把 `api_key` 放在查询参数外，密钥只通过请求头发送，不写入日志或缓存键；缺密钥的来源不会发送空密钥请求。
- 搜索错误与诊断输出会对 `Bearer`、`api_key=`、`sk-` 等密钥模式及当前调用密钥做脱敏；SerpApi 的查询参数密钥不会出现在错误信息中。
- 只有 Perplexity 官方端点会带上 `x-pplx-integration: magpie-free-search` 归因头；自定义网关不会收到，避免把插件名暴露给第三方代理。
- 不加载上游 `0.9.100` 的 npm 扩展引擎机制。本插件只运行内置来源，避免在 Magpie 进程内执行任意第三方代码。
- Tavily、Perplexity、DeepSeek 自定义端点只校验协议、凭据和路径；http 端点会明文传输密钥，只应使用可信的本机或内网网关。
- 搜索服务、匿名接口和额度由供应商控制，可能随时变化；单次搜索预算随档位为 8–30 秒，Magpie 工具调用约 55 秒超时。
- Magpie 插件运行在平台 `fetch` 上，无法像 Node 原生 `lookup` 那样把 DNS 解析结果固定到连接；抓取前仍逐跳解析并拒绝私网/保留地址。

## 验证与排错

```sh
node --check index.mjs
node --check page/app.js
node --test test.mjs
```

测试使用 mock `fetch`，不会消耗真实供应商额度；MCP 自检测试使用临时目录，不写真实 Magpie 配置。

当前 111 项离线测试全部通过。学术来源与两个学术工具已在 Magpie 宿主本地加载并真实调用验证；真实请求只使用免密钥的 OpenAlex / Europe PMC / OA 页面。

若日志提示 `the plugin's load didn't finish in 20s`：

1. 确认添加的是包含 `package.json` 和 `index.mjs` 的文件夹。
2. 若安装过旧版，先移除旧插件，再添加当前文件夹。
3. 运行 `magpie plugin --json` 或 `magpie log` 查看宿主日志。
4. 若首次准备 Bun 时卡住，检查 Magpie 的下载源和代理连接。

## 在 Magpie 中搜索到本插件

Magpie 通过 GitHub topic `magpie-plugin` 和 `package.json` 的 `keywords` 发现插件。仓库需保留：

- GitHub topics：`magpie-plugin`，以及 `magpie`、`web-search`、`search`、`plugin`、`opencode-plugin`。
- `keywords`：`magpie`、`magpie-plugin`、`web-search`、`search`、`plugin` 等。

补回 topic：

```sh
gh repo edit stanlylove/magpie-free-search --add-topic magpie-plugin
```

没有 `gh` 时，在仓库页面 **About → 齿轮 → Topics** 添加。GitHub 索引通常数分钟内更新，Magpie 本地索引约 15 分钟刷新。

## 许可与致谢

本项目使用 MIT + NO CLAUDE License (MITNC-1.0)，详见 [`LICENSE`](LICENSE)。代码移植受 [DDDMUC/dsh-free-search](https://github.com/DDDMUC/dsh-free-search) 启发，并感谢 [guotree/magpie-websearch](https://github.com/guotree/magpie-websearch) 展示 Magpie 原生搜索 API 的接入方式。

> 本项目自 `0.11.2` 起与上游 `1.3.7`（`4ee8d77`）同步采用 MIT + NO CLAUDE License (MITNC-1.0)；再分发或衍生作品需保留双方版权声明与 Section 2（NO CLAUDE EXCLUSION）条款。

本项目是独立第三方适配版，不是上游仓库的官方版本或直接 Fork；相关问题请反馈给本仓库维护者。
