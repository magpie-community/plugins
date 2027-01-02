# Magpie 免费搜索

在 Magpie 中用 `magpie-free-search-port:free` 搜索网页和资料，无需搜索 API 密钥。可为不同主题指定优先来源，也可启用扩展工具抓取网页、检索论文引用或以图搜图。

[下载 v0.22.0](https://github.com/stanlylove/magpie-free-search/releases/tag/v0.22.0) · [上游 v1.8.9](https://github.com/DDDMUC/dsh-free-search/releases/tag/v1.8.9) · [反馈问题](https://github.com/stanlylove/magpie-free-search/issues)

## 安装并开始搜索

1. 在 Magpie 的**插件 → 添加插件**中输入 `github:stanlylove/magpie-free-search`，或解压 Release 源码包后选择包含 `package.json` 和 `index.mjs` 的文件夹。
2. 打开**设置 → 模型 → 联网搜索 → 搜索 API**，添加 `magpie-free-search-port:free`。也可以添加 `magpie-free-search-port:bing`、`magpie-free-search-port:scholar` 等独立来源。需密钥来源的密钥填在对应搜索 API 中。
3. 打开**设置 → 插件 → 免费搜索 · 搜索 API 设置**，可调整聚合来源、回退、结果与缓存，或启用扩展工具。保存后，在插件列表关闭并重新开启「免费搜索」，让新配置生效。

也可以从命令行安装。

```sh
magpie plugin add github:stanlylove/magpie-free-search
```

插件没有运行时 npm 依赖。首次加载时，Magpie 可能会准备 Bun 运行环境。

## 选择搜索来源

插件提供 **71 个独立来源**（40 个可免密钥使用、31 个需密钥）和 **1 个聚合入口**。`magpie-free-search-port:free` 可从 30 个候选来源中搜索，默认启用 19 个。学术来源独立添加，避免普通网页查询同时调用学术 API。

| 要找什么 | 推荐入口 |
| --- | --- |
| 一般网页与新闻 | `magpie-free-search-port:free`，或独立使用 Bing、DuckDuckGo、360 新闻等 |
| 软件包、代码和图书 | GitHub、npm、PyPI、Hex.pm、Hacker News、Open Library 等独立来源 |
| 学术论文 | `magpie-free-search-port:scholar` 聚合 OpenAlex、Crossref、arXiv、Semantic Scholar 等来源，合并同一论文的预印本与正式版本 |
| 自建实例 | `magpie-free-search-port:searxng` 或 `magpie-free-search-port:degoog`。填写公网可访问的实例，SearXNG 需允许 JSON 输出 |
| 特定供应商或模型内置联网 | 添加对应搜索 API，并按供应商要求配置密钥、模型或端点 |

<details>
<summary>展开 40 个免密钥来源 ID</summary>

添加独立搜索 API 时，在 ID 前加 `magpie-free-search-port:`。

| 分组 | 来源 ID |
| --- | --- |
| 网页与内容 | `bing`、`ddg`、`ddg-lite`、`searxng`、`baidu-html`、`so360`、`so360-baike`、`so360-image`、`so360-news`、`sogou`、`wechat`、`toutiao`、`agy` |
| 可选密钥 | `anysearch`、`tavily`、`firecrawl`、`you`、`exa`、`parallel`、`keenable`、`degoog` |
| 知识、软件包与出版物 | `wikipedia`、`github`、`hackernews`、`npm`、`pypi`、`hex`、`openlibrary`、`crossref`、`arxiv` |
| 学术专项与聚合 | `openalex`、`s2`、`pubmed`、`europepmc`、`dblp`、`zenodo`、`doaj`、`chinaxiv`、`openaire`、`scholar` |

SearXNG、Degoog、360 四个入口、百度网页、搜狗、微信文章、今日头条和 Antigravity 默认不加入聚合。Antigravity 依赖本机 `agy` CLI。匿名接口可能受地区、限流或供应商政策影响。

</details>

<details>
<summary>展开 31 个需密钥来源与申请入口</summary>

密钥由 Magpie 按搜索 API 管理。免费额度、计费和可用地区以供应商说明为准。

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

## 设置搜索方式和抓取缓存

| 设置页 | 能调整什么 |
| --- | --- |
| **路由与回退** | Auto 依次尝试来源，Multi 并发搜索。可设置中英文池、自定义来源池、失败回退条件、总预算和单引擎超时 |
| **搜索来源** | 勾选参与聚合的来源，配置自建实例、兼容网关及各引擎参数。独立来源的启停与密钥由 Magpie 搜索 API 管理 |
| **结果与缓存** | 设置结果数、屏蔽域名和搜索缓存。搜索缓存默认 5 分钟，设为 0 可停用 |
| **网页抓取** | 配置正文抽取、Parallel 或腾讯元宝 FetchPro 回退。正文复用时长 `fetchCacheTtl` 为 0–5 分钟，默认每次实时抓取 |
| **扩展工具** | 选择要注册的工具，或用工具箱模式将 13 个低频工具合并到 `extra_search` |

搜索强度默认跟随所选模式。使用自动预算时，Fast、Balanced、Deep 分别为 8、15、30 秒。Multi 会合并相同链接，并按站点交错返回结果。

### 按关键词选择来源池

在**路由与回退 → 自定义来源池**中每行填一条规则，并在搜索来源页启用要使用的来源。

```text
npm, package => npm, github
paper, doi => crossref, arxiv
```

Auto 与 Multi 按从上到下的顺序选择第一条匹配且有可用来源的规则。关键词不区分大小写。未命中时沿用原路由。独立搜索 API 与显式指定引擎的调用保留原行为。

## 扩展工具与结果标注

扩展工具默认关闭。开启后，插件会检查并补回自身缺失的 Magpie Library MCP（`magpie-free-search-port`）。关闭扩展工具、停用或卸载插件时，仅清理带有本插件标记的记录。

| 用途 | 工具 |
| --- | --- |
| 网页搜索 | `web_search` 智能回退、`advanced_search` 时间筛选、`multi_search` 多源并发 |
| 定向搜索 | `platform_search` 支持 Reddit、Bilibili、YouTube、X 等平台；`domain_search` 提供软件包、金融、法规等垂直来源 |
| 网页与研究 | `web_fetch` 读取公开网页，`parallel_fetch` 通过 Parallel 读取网页，`research` 抓取最多 3 个页面并生成证据包 |
| 学术 | `scholar_fulltext` 查找开放获取全文，`scholar_citations` 查询参考文献和被引论文。学术全文工具遇到 PDF 时返回链接 |
| 图片、视频、天气 | `image_search` 支持 7 种图片搜索引擎，另有 `video_search` 和 `weather` |
| 本地与诊断 | `file_search` 和 `local_html_search` 搜索本地文件，`cache_search` 检索进程内缓存，`free_search_test` 发出真实诊断请求 |

- **来源类型**（`source_tier`）按域名标注官方、学术、论坛等类别，供阅读结果时参考。
- **共识与命中数**（`consensus`、`corroboration`）记录同一链接被几个引擎找到。判断内容是否可靠时仍需核查原文与独立来源。
- **引用编号**（`citationRef`）由最终网址生成，可用来对应网页抓取、研究正文和缓存检索中的同一页面。

<details>
<summary>展开扩展工具的环境变量</summary>

以下凭据由插件进程读取。独立搜索 API 的密钥仍在 Magpie 对应的搜索 API 中填写。

| 功能 | 环境变量或前置条件 |
| --- | --- |
| Parallel 抓取 | 在网页抓取设置中启用 `parallelFetch`。使用 `keyed` 档时设置 `PARALLEL_API_KEY` |
| 腾讯元宝 FetchPro | 在网页抓取设置中启用 `fetchProTier` 并设置 `TENCENTCLOUD_WSA_APIKEY`。请求可能计费，支持渲染 JS 页面和解析 PDF |
| 部分图片引擎 | `DEEPSEEK_TOOLS_API_KEY`（或 `DEEPSEEK_API_KEY`）、`GOOGLE_VISION_API_KEY`、`SERPAPI_API_KEY`、`SAUCENAO_API_KEY` |
| Reddit OAuth | 可选 `REDDIT_CLIENT_ID` 与 `REDDIT_CLIENT_SECRET`。接口不可用时可能回退到公开网页索引 |
| Context7（`context7`） | 可选 `CONTEXT7_API_KEY`，默认匿名查询 |

</details>

## 安全与隐私

- 网页抓取仅接受公开 HTTP(S) 地址。私网、回环及保留地址会被拦截，重定向逐跳校验。外部搜索结果和网页正文应按不可信数据处理。
- 正文复用仅适用于符合条件的公开直连页面。含查询参数或片段、经 GitHub 前缀代理、下发 Cookie 或禁止缓存的页面不缓存。`web_fetch` 命中时附带 `cached: true` 和原抓取时间 `fetchedAt`。
- 使用抓取回退或 GitHub 前缀代理时，目标 URL 会发送给选定的服务。给供应商配置自定义端点时，优先使用可信的 HTTPS 地址。
- 本地文本和 HTML 搜索会跳过隐藏目录、常见敏感文件及符号链接，匹配内容会返回给模型。传给图片搜索的本地图片可能上传至所选供应商。

## 故障排查

| 情况 | 检查方式 |
| --- | --- |
| 搜索 API 里看不到来源 | 确认插件已启用，再到「联网搜索 → 搜索 API」添加 `magpie-free-search-port:free` 或指定来源 |
| 保存设置后没生效 | 关闭并重新开启插件。扩展工具也在重载时更新 |
| 来源返回鉴权失败、无结果或限流 | 检查对应 API 的密钥、实例地址或供应商配额。先用聚合入口确认其他来源是否可用 |
| 插件加载超时 | 确认选中的是包含 `package.json` 与 `index.mjs` 的目录，确保 Magpie 能下载 Bun。用 `magpie plugin list --json` 或 `magpie log` 查询状态 |

## 上游同步范围

本版对照 `DDDMUC/dsh-free-search` `1.8.9`（`e870a68`），检查范围为 `1.8.5`–`1.8.9`。历史适配记录见 [CHANGELOG.md](CHANGELOG.md)。

### 已移植

- **本版新增**关键词来源池、来源分层、多引擎共同命中标注和稳定的网页引用编号。
- **既有适配**包括网页与学术检索、图片搜索、Parallel 和 FetchPro 回退，以及进程内正文缓存。

### 未移植

| 上游功能 | 原因 |
| --- | --- |
| 正则规则、按次计费来源入池 | 采用有界的关键词匹配，聚合只选已启用的免密钥来源 |
| 跨宿主 MCP 安装器、宿主契约包和扩展自动更新 | Magpie 管理插件的安装、更新和工具注册，沿用现有加载入口 |
| DSH 原生图片适配、搜索动态和 Markdown 导出 | 依赖 DSH 的提供方接口与活动面板。Magpie 使用 `image_search` |
| 深度研究 V2、会话提示词、每轮预算、额度面板 | 依赖 DSH 会话及凭据中心。Magpie 提供 `research` 证据包和原生搜索 API 设置 |
| 工具箱默认开启、来源类型排序加权 | 保留 Magpie 已有的工具默认配置和站点轮转，来源类型作为独立标注 |
| 系统代理探测、浏览器抓取、学术 PDF 的 Fake IP 配置 | 使用宿主网络和已集成的抓取服务。学术 PDF 返回链接 |

## 开发与许可

```sh
node --check index.mjs
node --check page/app.js
node --test test.mjs
```

离线测试使用模拟网络响应和临时目录，覆盖搜索、抓取、缓存和插件注册。

本项目是独立维护的 Magpie 适配版，参考 [dsh-free-search](https://github.com/DDDMUC/dsh-free-search) 和 [magpie-websearch](https://github.com/guotree/magpie-websearch)。本仓库采用 [MIT + No Capture License（MITNC-1.1）](LICENSE)，上游使用 MITNC-1.0。再分发涉及上游内容时，请核对适用的许可证与版权声明。
