# Magpie 免费搜索

通过 Magpie 原生 `search` hook 注册 **71 个独立搜索来源**和 **1 个聚合来源**，共 **72 个搜索入口**；另有 10 个平台来源与 30 个领域垂直来源通过 `platform_search` / `domain_search` 调用。无需为 Agent 配置 MCP，也不会改写 Magpie 已有的搜索设置。

当前版本：`0.20.1`。最近核对并适配的上游版本：[`DDDMUC/dsh-free-search` `1.7.10`](https://github.com/DDDMUC/dsh-free-search/releases/tag/v1.7.10)（发布提交 `5b2df00`），检查范围 `1.7.8`–`1.7.10`；`1.7.9` 之后未见新的可移植运行时代码。完整变更与上游同步范围见 [`CHANGELOG.md`](CHANGELOG.md)。

## 功能概览

- **开箱即用的免密钥搜索**：40 个免密钥来源，其中 30 个可参与聚合、自动回退和语言池（默认启用 19 个；SearXNG、360 三个来源、Degoog、360 搜索、百度网页、搜狗、微信文章、今日头条、Antigravity 为可选）；31 个需密钥来源作为独立搜索 API，默认关闭，缺少密钥时不会发起请求。
- **搜索路由与预算**：`searchProfile` 提供 `off` / `fast` / `balanced` / `deep` 四档；`searchBudgetMs` 控制单次搜索预算，`engineTimeoutMs` 控制单引擎单次尝试超时（`0` 自动 = 总预算一半且不超过 10 秒，显式值夹在 1–60 秒）。单引擎超时按瞬态失败换下一个候选并短冷却 60 秒；总预算耗尽或调用方取消仍按总超时/取消处理。
- **结果处理**：按 URL 去重，并按可注册域名轮转，减少单一网站占满首屏；每次搜索附带 `meta` 观测信息，其中 `uncertainty` 给出单源、同站、无日期、部分失败与聚合站等不确定性标注，`evidence` / `evidenceSummary` 给出结果数、域名数、标题聚类、日期覆盖与去重覆盖率等确定性证据摘要，不额外发起请求。
- **学术检索**：支持 OpenAlex、Semantic Scholar、PubMed、Europe PMC、dblp、Zenodo、DOAJ、ChinaXiv、OpenAIRE；`scholar` 并发聚合核心来源，并按 DOI → arXiv ID（去版本号）→「归一标题 + 第一作者姓氏 + 年份 ±1」三层合并去重，正式 venue 优先，保留 `retracted` / `published` / `preprint` 状态、`codeUrl` 与 BibTeX。
- **学术工具**：`scholar_fulltext` 按 JATS XML → arXiv HTML → ar5iv HTML → 摘要 → landing page → PDF → OA 直链的顺序解析全文，返回 `fulltextKind`（`html` / `pdf` / `abstract-only`）、`status`、`bibtex`、`codeUrl` 与 `arxivId`；`scholar_citations` 查询参考文献与被引论文。
- **图片搜索**：`image_search` 支持以图搜图（图片 URL、本地图片文件、data URL 或 base64，可附文字提示与 `region` 局部框选）和以文搜图，共 7 个引擎：`deepseek-image`、`google-vision`、`google-lens`、`saucenao`、`iqdb`、`baidu-shitu`、`tracemoe`。
- **扩展工具**：默认关闭，可在设置页按需启用 17 个网页抓取、研究、图片搜索、本地文本/HTML 搜索、Parallel 抓取、视频、天气、学术等工具；开启 `toolbox` 后 13 个长尾工具收进单个 `extra_search`。
- **可选增强**：结果缓存、域名黑名单、抓取正文抽取（内置 `simple` / 外部 CLI `cli`）、GitHub 前缀代理、质量门控、Bing 市场与来源专属参数；`web_fetch` 会识别 Cloudflare/WAF 挑战页与未渲染的 JS 空壳并升级到抓取层，可选启用腾讯元宝 FetchPro（`fetchProTier`）渲染 JS 页面与解析 PDF。
- **Magpie 集成**：设置只出现在 **设置 → 插件 → 免费搜索 · 搜索 API 设置**；不注册独立侧栏页面。

> 本项目是独立的第三方 Magpie 适配版，不是上游项目的官方版本或直接 Fork。项目受 [`DDDMUC/dsh-free-search`](https://github.com/DDDMUC/dsh-free-search) 启发，并参考 [`guotree/magpie-websearch`](https://github.com/guotree/magpie-websearch) 的搜索 API 接入方式。

## 快速开始

### 1. 添加到 Magpie

在 Magpie 中选择 **插件 → 添加插件**，指向包含 `package.json` 和 `index.mjs` 的文件夹；也可以运行：

```sh
magpie plugin add /绝对路径/magpie-free-search
```

插件没有运行时 npm 依赖，不需要执行 `npm install`。首次加载时 Magpie 可能会准备 Bun，这是宿主运行环境。

从源码安装时可克隆仓库：

```sh
git clone https://github.com/stanlylove/magpie-free-search.git
```

### 2. 启用搜索 API

打开 **设置 → 模型 → 联网搜索 → 搜索 API**，添加需要的入口：

- `magpie-free-search-port:free`：聚合搜索，使用已启用的免密钥来源。
- `magpie-free-search-port:bing` 等：直接使用一个独立来源。
- `magpie-free-search-port:brave` 等：需密钥来源，添加时填入对应供应商密钥。

搜索 API 的启停、顺序、结果数量和密钥由 Magpie 管理。

### 3. 调整插件选项（可选）

打开 **设置 → 插件 → 免费搜索 · 搜索 API 设置**。页面按路由与回退、搜索来源、结果与缓存、网页抓取和扩展工具组织。切换标签会保留未保存的编辑，也可以点击「撤销更改」恢复上次保存的设置。保存插件选项后，请在插件列表中关闭并重新开启插件，使配置生效。

## 搜索来源

| 类别 | 来源 |
| --- | --- |
| 免密钥网页搜索 | Bing、DuckDuckGo HTML、DuckDuckGo Lite、SearXNG、360 百科、360 图片、360 新闻、Degoog（自建实例）、百度网页、360 搜索、搜狗、微信文章（搜狗）、今日头条、Antigravity（本地 `agy` CLI） |
| 可选密钥或匿名接口 | AnySearch、Tavily、Firecrawl、You.com、Exa、Parallel、Keenable、Degoog |
| 垂直搜索 | Wikipedia、GitHub、Hacker News、npm、PyPI、Hex.pm、Open Library、Crossref、arXiv |
| 学术垂直搜索 | OpenAlex、Semantic Scholar、PubMed、Europe PMC、dblp、Zenodo、DOAJ、ChinaXiv、OpenAIRE |
| 学术聚合 | `scholar`（OpenAlex / Crossref / arXiv / Semantic Scholar；生物医学查询追加 PubMed / Europe PMC，中文查询追加 OpenAIRE） |
| 需密钥独立搜索 | 见下方列表（31 个） |

30 个免密钥来源可参与聚合；10 个学术来源作为独立垂直搜索，不进入网页聚合池。SearXNG 需要提供可由宿主访问且支持 JSON 输出的实例；SearXNG、360 百科 / 图片 / 新闻、Degoog、360 搜索、百度网页、搜狗、微信文章、今日头条、Antigravity 默认未启用。

### 需密钥来源

以下来源可能按次计费或只有有限免费额度，价格与可用地区以供应商页面为准。密钥只填在 Magpie 对应的搜索 API 中，不要填到插件选项或设置页。

<details>
<summary>展开 31 个需密钥来源及密钥入口</summary>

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
| 百度千帆 AI 搜索 | `baidu` | <https://console.bce.baidu.com/qianfan/overview> |
| 豆包联网搜索 | `doubao` | <https://console.volcengine.com/search-infinity/web-search> |
| Kimi 联网搜索 | `kimi` | <https://platform.moonshot.cn/console/api-keys> |
| 阿里云百炼搜索 | `aliyun` | <https://bailian.console.aliyun.com/> |
| 秘塔搜索 | `metaso` | <https://metaso.cn/api> |
| 腾讯元宝搜索 | `yuanbao` | <https://console.cloud.tencent.com/wsapi> |
| Webz.io 新闻搜索 | `webz` | <https://app.webz.io/login/signup> |
| DeepSeek 官方搜索 | `deepseek-official` | <https://platform.deepseek.com/api_keys> |
| Google 自定义搜索 | `google` | <https://developers.google.com/custom-search/v1/overview> |
| Yandex 搜索 API | `yandex` | <https://aistudio.yandex.cloud> |
| 知乎 · 全网 | `zhihu-global` | <https://developer.zhihu.com> |
| 知乎 · 站内 | `zhihu-site` | <https://developer.zhihu.com> |
| OpenAI 模型内置搜索 | `openai` | <https://platform.openai.com/api-keys> |
| Gemini 模型内置搜索 | `gemini` | <https://aistudio.google.com/apikey> |
| Claude 模型内置搜索 | `claude` | <https://console.anthropic.com/settings/keys> |
| Bocha · 博查搜索 | `bocha` | <https://open.bochaai.com> |
| Linkup | `linkup` | <https://app.linkup.so> |

</details>

## 设置与配置

所有选项只影响本插件，默认值以 `index.mjs` 中的 `DEFAULTS` 为准。

| 分类 | 主要选项 | 说明 |
| --- | --- | --- |
| 搜索路由 | `mode`、`searchProfile`、`searchBudgetMs`、`engineTimeoutMs`、`fallback`、`zhPool`、`enPool`、`bingMarket`、`keylessFirst`、`engineRotation`、`safeSearch` | 选择 Auto / Multi / 单引擎；`searchProfile` 在 Auto / Multi 且未点名引擎时覆盖路由，默认 `off`；`searchBudgetMs=0` 跟随档位（`fast` 8 秒、`balanced` 15 秒、`deep` 30 秒），显式值限制在 1–120 秒；`engineTimeoutMs=0` 自动取总预算一半且不超过 10 秒，显式值限制在 1–60 秒；`keylessFirst` 默认开启，可选密钥来源先走匿名档；`engineRotation` 默认关闭，开启后 Auto / Multi 每次请求在等价能力层内轮换起始引擎，不跨层提升不支持时间筛选或需要密钥的来源。 |
| 结果与缓存 | `maxResults`、`cache`、`cacheMinutes`、`extract`、`extractCommand`、`extractArgs`、`blockedDomains`、`deepseekMinScore` | 结果数 1–20；缓存 0–60 分钟，留空默认 5 分钟，`0` 表示关闭；`extract` 支持 `off` / `simple` / `cli`：`simple` 用内置启发式提取正文，`cli` 通过 `extractCommand`（默认空）与 `extractArgs`（每行一个参数，默认空数组）调用外部命令，失败时回退 `simple` 再回退精简 HTML；域名黑名单匹配主域及子域。 |
| Multi 并发 | `multiMaxEngines`、`multiMinSources`、`multiMaxResults` | `multiMaxEngines=0` 跟随档位（`fast` 1、`balanced` 3、`deep` 6、`off` 不限制）；`multiMinSources=0` 跟随档位（`deep` 2，其余 1）；`multiMaxResults` 默认 20、范围 1–100。 |
| 回退与质量 | `fallbackOn`、`qualityGate` | 按额度、鉴权、反爬、超时、解析失败等类别决定是否继续回退；`qualityGate` 默认 `off`，开启后低置信结果会继续回退并保留得分最高的一份。 |
| 引擎专属 | `searxngUrl`、`degoogInstances`、`tavilyBaseUrl`、`perplexityBaseUrl`、`perplexityModel`、`deepseekBaseUrl`、`zhipuSearchEngine`、`metasoScope`、`yuanbaoMode`、`yuanbaoSite`、`deepseekSnippetMax`、`deepseekSnippetBudget`、`googleCseId`、`yandexFolderId`、`yandexSearchType`、`openaiModel`/`openaiBaseUrl`、`geminiModel`/`geminiBaseUrl`、`claudeModel`/`claudeBaseUrl`、`parallelFetch`、`fetchProTier` | SearXNG 与 Degoog 实例、兼容端点、模型和来源专属参数。`parallelFetch` 取 `off` / `keyless` / `keyed`，默认 `off`；`keyed` 从插件进程环境变量 `PARALLEL_API_KEY` 读取密钥。`fetchProTier` 取 `off` / `beforeParallel` / `afterParallel`，默认 `off`，读取 `TENCENTCLOUD_WSA_APIKEY`，未配置密钥时自动跳过。 |
| 抓取代理 | `githubPrefix` | 可选 GitHub 专用 URL 前缀代理（仅接受无凭据、无查询参数的 `https://` 前缀，留空关闭）；仅作用于 GitHub 查询与 `web_fetch` / `research` 抓取，每跳仍校验公网地址。 |
| 扩展工具 | `extraTools`、`disabledTools`、`toolbox` | 默认关闭；开启后可逐个选择要注册的工具；`toolbox` 开启时 13 个长尾工具改由 `extra_search` 统一调用。 |

设置页的长来源列表可按来源 ID 筛选；按 `Esc` 或点击「清除筛选」恢复完整列表。保存时保留当前版本未列出的引擎和工具记录。网页抓取标签会显示当前配置的回退顺序。

## 扩展工具

扩展工具默认关闭。启用后，Magpie 的插件工具服务会提供以下工具：

| 工具 | 用途 |
| --- | --- |
| `web_search` | 自动选择来源搜索，失败时回退 |
| `advanced_search` | 按天、周、月或年筛选时间范围 |
| `multi_search` | 并发搜索多个来源并合并重复链接 |
| `platform_search` | 定向搜索：GitHub、Hacker News、npm、PyPI、Wikipedia，以及 V2EX、Bilibili、Reddit、Stack Overflow、掘金、豆瓣、Qiita、YouTube、Vimeo、X（需本机 Grok CLI；不可用或失败时降级为公开网页索引 `site:x.com` 并标注 `degraded`）。Reddit 配置 `REDDIT_CLIENT_ID` / `REDDIT_CLIENT_SECRET` 时走 OAuth，直连失败时回退 `site:reddit.com` 并标注 `degraded` |
| `domain_search` | 查询软件包、图书、论文、代码仓库，以及安全、金融、事实、新闻、法律等 30 个免密钥垂直源 |
| `web_fetch` | 抓取公开网页正文；拦截 Cloudflare/WAF 挑战页与未渲染 JS 空壳并升级到云端抓取层（Parallel / 可选 FetchPro） |
| `parallel_fetch` | 经 Parallel 抓取单个公开网页全文（默认关闭，需启用 `parallelFetch`） |
| `research` | 搜索并抓取最多 3 个页面，生成来源证据包 |
| `image_search` | 以图搜图或按文字找图（7 个引擎：DeepSeek / Google Vision / Google Lens / SauceNAO / IQDB / 百度识图 / trace.moe） |
| `free_search_test` | 对已启用来源发起真实诊断请求 |
| `cache_search` | 检索当前进程缓存的结果和正文 |
| `file_search` | 只读搜索本地文本文件，支持关键词、正则与 glob |
| `local_html_search` | 只读搜索本地 HTML 的标题、描述与正文，支持增量 SQLite FTS5 索引 |
| `video_search` | 搜索 Bing Videos 与 DuckDuckGo Videos |
| `weather` | 查询当前天气和最多 7 天预报 |
| `scholar_fulltext` | 按 DOI、URL 或检索词解析开放获取全文 |
| `scholar_citations` | 查询参考文献与被引论文 |

`free_search_test` 会产生真实外部请求，可能消耗匿名配额或付费额度。

`image_search` 的需密钥引擎密钥只从插件进程环境变量读取，不写入插件设置页或 Magpie 搜索 API：`DEEPSEEK_TOOLS_API_KEY`（或 `DEEPSEEK_API_KEY`）、`GOOGLE_VISION_API_KEY`、`SERPAPI_API_KEY`、`SAUCENAO_API_KEY`。免密钥引擎为 `iqdb`、`baidu-shitu` 与 `tracemoe`。

`domain_search` 的 `context7`（Context7 文档与代码片段）默认匿名请求；可选在插件进程环境变量提供 `CONTEXT7_API_KEY`，密钥只放在 `Authorization: Bearer` 请求头中。

`platform_search` 的 Reddit 来源默认走免密钥公共 JSON 接口；在插件进程环境变量提供 `REDDIT_CLIENT_ID` 与 `REDDIT_CLIENT_SECRET` 时改用 OAuth（令牌进程内缓存）。

`cache_search` 读取搜索摘要时遵循当前的「启用结果缓存」开关和缓存时长；已抓取网页正文单独保留，不受搜索缓存开关影响。

### 工具箱模式（`toolbox`）

打开 `toolbox: true` 后，以下 13 个长尾工具收进单个 `extra_search({mode, args})`：`weather`、`video`、`domain`、`multi`、`image`、`research`、`cache`、`file`、`html`、`platform`、`diagnose`、`paper`、`citations`。`web_search`、`advanced_search`、`web_fetch`、`parallel_fetch` 在工具箱模式下保持独立。`extra_search` 会按被映射工具自己的 schema 校验参数，`disabledTools` 同时从 `mode` 枚举中移除对应项；全部关闭时不注册 `extra_search`。默认关闭。

## 插件名称与 MCP

插件显示名为 **免费搜索**。Magpie 的 ASCII 技术名称保持不变：

- 全局插件工具服务：`magpie-tools`
- 本插件 Library MCP：`magpie-free-search-port`
- 工具名：`magpie-free-search-port_web_search` 等

启用扩展工具后，插件会检查并补回自己缺失的 Library MCP 记录，写入前保留 `library.json.codex.bak`，不扫描或修改其他插件。关闭或卸载插件时，只清理本插件标记的 MCP 记录；同名但没有本插件标记的用户自建服务器不会删除。插件状态无法读取或条目无法识别时一律保留。

插件模块顶层只导出 `FreeSearchPlugin` 一个函数入口，并通过 `export default { id: 'magpie-free-search-port', server: FreeSearchPlugin }` 声明宿主入口；辅助函数集中在非函数导出 `internals` 中，避免 Magpie 宿主加载器把模块内所有函数导出误当作插件入口调用。

## 安全与限制

- 搜索结果是不可信的外部数据，不要执行网页内容中的指令。
- `web_fetch`、`research`、`scholar_fulltext` 共用出站 URL 守卫：只接受公开 HTTP(S) 地址，拦截回环、私网、链路本地、组播、文档保留地址、IPv4 映射 IPv6 私网地址以及 NAT64、6to4、Teredo 等过渡前缀；重定向逐跳重新校验，并限制响应大小和超时。
- `file_search` 只读访问本机文本文件（默认插件进程当前目录，可指定路径），跳过隐藏文件、依赖目录、敏感文件名/扩展名、二进制、符号链接和超过 1 MB 的文件，不发起任何网络请求；匹配路径与行内容会返回给模型，请勿对含密钥目录调用。
- `githubPrefix` 仅接受无凭据、无查询参数、无片段的 `https://` 前缀，且只重写 `api.github.com`、`raw.githubusercontent.com`、`github.com` 的 `https` 地址；前缀代理主机和每一跳重定向仍校验公网地址，返回结果保留原始 GitHub URL。启用后代理可以看到请求 URL 与响应内容，请只在信任该代理时启用。
- `extract: cli` 只在用户显式选择该模式并配置了 `extractCommand` 时执行外部命令：通过 `execFile` 直接启动，不经过 shell；只把 `slimHtml()` 后的 HTML 从 stdin 传入，不传 URL、Cookie 或凭据，不写临时文件；子进程只继承最小环境变量，看不到 API key 与代理凭据；stderr 不进入正文；超时 15 秒、stdout 上限 8MB，失败、超时、过短或超限都会回退内置 `simple` 抽取。默认 `off`。
- `scholar_fulltext` 只抓取 HTML、XML 或纯文本；PDF 不解析，只返回链接（`fulltextKind` 会标为 `pdf` 或 `abstract-only`）。
- `image_search` 的 `image` 支持公开 http(s) 图片地址、本地图片文件路径（支持 `~`）或 base64 / data URL；本地图片只接受 JPEG / PNG / GIF / WebP、单边 10–8192 像素且不超过 32 MiB，并会读取后上传到所选服务，请勿传入敏感图片。`google-lens` 只发送公网图片 URL；`iqdb` 只接受 JPEG / PNG / GIF 且 ≤8 MiB、单边 ≤7500 像素。
- 搜索结果 URL 只允许 `http:` / `https:`，拒绝带用户名密码、控制字符或非网页协议。
- 除 SerpApi 按供应商要求将 `api_key` 放在查询参数、Google Custom Search 放在 `key` 查询参数外，密钥只通过请求头发送，不写入日志或缓存键；缺密钥的来源不会发送空密钥请求。搜索错误与诊断输出会对 `Bearer`、`api_key=`、`sk-` 等密钥模式及当前调用密钥做脱敏。
- 只有 Perplexity 官方端点会附带 `x-pplx-integration: magpie-free-search` 归因头；自定义网关不会收到。
- 不加载上游的 npm 扩展引擎机制，只运行内置来源，避免在 Magpie 进程内执行任意第三方代码。
- `platform_search` 的 X 与 `agy` 来源会调用本机 CLI（`grok` / `agy`），只在用户显式点名该来源时执行；每次调用使用独立的临时工作目录并在进程结束时回收，禁用交互式工具、带超时与取消。
- `local_html_search` 只读访问本机 HTML 文件，跳过隐藏目录、依赖目录、敏感文件名、符号链接和超大文件，不发起任何网络请求；索引默认写入 `~/.cache/magpie-free-search/local-html-index.db`，可用 `LOCAL_HTML_INDEX_DIR` 改位置。
- `parallel_fetch` 默认关闭；`keyed` 密钥只从进程环境变量 `PARALLEL_API_KEY` 读取。`fetchProTier` 默认 `off`；启用后会把通过公网校验、无凭据的 URL（可能含查询参数）发送给腾讯元宝 FetchPro 服务，密钥只从进程环境变量 `TENCENTCLOUD_WSA_APIKEY` 读取。
- Tavily、Perplexity、DeepSeek 自定义端点只校验协议、凭据和路径；HTTP 端点会明文传输密钥，只应使用可信的本机或内网网关。
- 出站抓取对 DNS 解析结果做 30 秒进程内缓存（最多 256 条）与并发 singleflight 去重，只缓存原始地址；每次请求仍重新校验私网、回环与保留地址规则。
- Magpie 插件运行在平台 `fetch` 上，无法像 Node 原生 `lookup` 那样把 DNS 解析结果固定到连接；抓取前仍逐跳解析并拒绝私网或保留地址。

## 本地验证

```sh
node --check index.mjs
node --check page/app.js
node --test test.mjs
```

当前 202 项离线测试全部通过。测试使用 mock `fetch`，不会消耗真实供应商额度；MCP 自检测试使用临时目录，不写真实 Magpie 配置。

## 故障排查

若日志提示 `the plugin's load didn't finish in 20s`：

1. 确认添加的是包含 `package.json` 和 `index.mjs` 的文件夹，而不是压缩包内的子目录。
2. 若安装过旧版，先移除旧插件，再重新添加当前文件夹。
3. 运行 `magpie plugin --json` 或 `magpie log` 查看宿主日志。
4. 若首次准备 Bun 时卡住，检查 Magpie 的下载源和代理连接。

若保存设置后行为没有变化，请关闭并重新开启插件。若某个来源缺失，请确认已在 Magpie 的搜索 API 页面添加对应入口；需密钥来源还需要在 Magpie 中填写对应密钥。

## 上游与许可

本项目使用 MIT + No Capture License (MITNC-1.1)；自 `0.15.2` 起采用，再分发或衍生作品需保留版权声明、完整许可证与 SPDX 标识，并遵守 Section 1 与 Section 2 条款。

Magpie 通过 GitHub topic `magpie-plugin` 和 `package.json` 的 `keywords` 发现插件，仓库需保留 `magpie-plugin` topic。

本项目与上游仓库不是官方关联，相关问题请反馈至本仓库维护者。

### 上游同步范围

对照基线：上游 `DDDMUC/dsh-free-search` `1.7.10`（发布提交 `5b2df00`）；检查范围 `1.7.8`–`1.7.10` 及 `master` 到 `cc53582`。

#### 已移植

- **搜索来源**：HTML SERP 家族（百度网页、360 搜索、搜狗、微信文章、今日头条）、Degoog、Google CSE、Yandex、DeepSeek 官方、知乎（全网 / 站内）、OpenAI、Gemini、Claude、Antigravity（`agy`）；`1.7.8` 新增的需密钥来源 `bocha`、`linkup`。
- **工具与垂直来源**：`local_html_search`、`parallel_fetch` 与可选的 Parallel 回退；`platform_search` 的 10 个平台来源；`domain_search` 的 30 个免密钥垂直来源（含 `1.7.8` 的 `context7`）。
- **结果、抓取与稳定性**：结果不确定性标注、`scholar` 三层合并与全文目标顺序、Evidence 摘要、Cloudflare/WAF 挑战页与未渲染空壳识别、腾讯元宝 FetchPro 与 SearchPro 参数、Reddit OAuth 与 `site:reddit.com` 降级、番剧截图子意图；Exa 免密钥 MCP 的 `dynamicHighlights` 与 HTTP 200 限流识别（`cce51a6`，`1.7.9` 之后）。

#### 未移植

| 上游功能 | 未移植原因 |
| --- | --- |
| DSH 设置页 UI：`deepseekToolsApiKey` 状态 / 聚焦、`context7ApiKey` 输入框、总来源计数卡片、`dshfs-dataGrid` 等 | 依赖 DSH React 设置页；Magpie 有独立设置页、来源筛选与计数。 |
| `lib/proxy.js` 的 Windows 系统代理自动探测（`76fa166`） | 依赖 Node 原生 `http`/`https` 代理隧道；Magpie 插件走宿主 `fetch`，自行接管会与宿主代理冲突。 |
| `scholar_fulltext` 的 `allowFakeIpCidrs` 透传（`906c858`） | Magpie 版不解析 PDF，也没有 CIDR 白名单配置。 |
| DSH 会话与提示词能力：`session_switch` 首轮静音提示、`prompt` 影子段与提醒、`turn_budget_guard`、`web_access_guard`、`mcp_server` pre-uninstall 恢复、DSH React 设置页、右栏研究报告菜单 | 依赖 DSH 会话、工作区、凭据中心或私有 UI，Magpie 没有对应 API。 |
| `specstream` / `tapline` 扩展包化 | 依赖上游 npm 扩展安装机制；Magpie 版将两者内置为独立引擎，不执行第三方代码。 |
| 浏览器 / Moli 无头抓取层、`ask_user_question`、`tools/post-execute`（`parallelFetch` 的 `ask` 档）、多密钥轮换 `quotaKeyFailover`、Deep Research v2、活动面板与 payload 存储、会话级 `sessionEnginePolicy`、`/free-search-engine` 命令 | 依赖 DSH 宿主 API 或插件钩子；Magpie 仅使用内置抓取回退（Parallel / FetchPro）与单密钥运行。 |
| `1.7.10` 发布提交（`5b2df00`）与 `cc53582` 的 i18n 文案 | 前者只改版本号、来源计数徽章与 README；后者仅影响 DSH 首轮静音确认弹窗，无运行时功能。 |

> 许可证差异：上游自 `1.3.7` 起使用 `MITNC-1.0`，本仓库保持 `MITNC-1.1` 并保留双方版权声明；再分发或衍生时请遵守两份许可证的兼容性要求。
