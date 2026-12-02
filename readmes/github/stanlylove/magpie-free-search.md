# Magpie 免费搜索插件

在 Magpie 的系统联网搜索中使用多引擎搜索。插件通过 Magpie 原生 `search` hook 注册 **38 个独立搜索来源**和 **1 个聚合来源**，无须为 Agent 配置 MCP，也不会改写 Magpie 已有的搜索设置。

当前源码版本：`0.9.2`。

最近同步的上游基线：[`DDDMUC/dsh-free-search`](https://github.com/DDDMUC/dsh-free-search) `0.9.88`（提交 `06c433c`）。

- **20 个免密钥来源**：可参与聚合、自动回退和语言池，其中 AnySearch、Tavily、Firecrawl、You.com、Exa、Parallel、Keenable 也接受可选密钥。
- **18 个需密钥来源**：只作为独立搜索 API 提供，默认关闭，不进入聚合、回退链或语言池；未配置密钥时会在发请求前直接报错。
- **聚合结果**：按 URL 去重，并按可注册域名轮转，减少同一网站占满首屏。
- **精确学术查询**：Crossref 接受完整 DOI，arXiv 接受完整 arXiv ID，并校验返回作品与请求一致。
- **Perplexity 兼容端点**：支持官方 Perplexity 或 OpenAI 兼容的 `chat/completions` 网关、模型选择和引用解析。
- **11 个扩展工具**：网页抓取、研究、视频、天气等工具默认关闭，需要时再开启，并可在设置页逐个关闭。
- **MCP 自检**：启用扩展工具后，插件加载时会检查并补回自己缺失的 Magpie Library MCP 记录。
- **插件显示名**：`免费搜索`；插件简介和图标由 `package.json` 的 `magpie.summary`、`magpie.icon` 提供，图标与设置页使用的 `page/icon.svg` 一致。

> 本项目是独立的 Magpie 插件移植版，受 [DDDMUC/dsh-free-search](https://github.com/DDDMUC/dsh-free-search) 启发，并参考 [guotree/magpie-websearch](https://github.com/guotree/magpie-websearch) 的 Magpie 搜索 API 接入方式。它不是上述项目的官方适配版，也不代表上游作者背书。

## 目录

- [快速开始](#快速开始)
- [设置与配置](#设置与配置)
- [搜索来源](#搜索来源)
- [可选扩展工具](#可选扩展工具)
- [插件名称、图标与 MCP](#插件名称图标与-mcp)
- [安全与限制](#安全与限制)
- [验证与排错](#验证与排错)
- [版本与更新日志](#版本与更新日志)
- [在 Magpie 中搜索到本插件](#在-magpie-中搜索到本插件)
- [许可与致谢](#许可与致谢)

## 快速开始

### 获取源码

推荐直接克隆仓库：

```sh
git clone https://github.com/stanlylove/magpie-free-search.git
```

也可以在 GitHub 仓库页面选择 **Code → Download ZIP**，解压后使用生成的文件夹。插件没有运行时 npm 依赖，不需要执行 `npm install`。

### 添加到 Magpie

在 Magpie 中选择 **插件 → 添加插件**，选择包含 `package.json` 和 `index.mjs` 的项目文件夹。也可以使用命令行：

```sh
magpie plugin add /绝对路径/magpie-free-search
```

首次加载时 Magpie 可能需要准备 Bun，这是宿主运行环境的准备步骤，不是本插件的依赖安装。

### 启用搜索

打开 **设置 → 模型 → 联网搜索 → 搜索 API**，添加以下任一入口：

- `magpie-free-search-port:free`：聚合搜索，使用已启用的免密钥来源，并支持回退和并发合并。
- `magpie-free-search-port:bing` 等：直接使用一个独立来源。
- `magpie-free-search-port:brave` 等：需密钥来源，必须在 Magpie 添加该 API 时填入密钥。

也可以运行：

```sh
magpie search add magpie-free-search-port:free
```

搜索 API 的启停、顺序、结果数量和密钥由 Magpie 管理。Claude Code 的 `WebSearch`、Codex 的 `web_search` 等宿主搜索能力会通过系统联网搜索调用已启用的 API。

## 设置与配置

本插件**不注册独立侧栏页面**，设置只显示在：

**设置 → 插件 → 免费搜索 · 搜索 API 设置**

面板按用途分组，所有选项都只影响本插件，不会改写 Magpie 已有的搜索 API 或其他插件配置：

| 分类 | 可配置项 | 说明 |
| --- | --- | --- |
| 搜索路由 | `mode`、`fallback`、`zhPool`、`enPool`、`bingMarket`、`keylessFirst` | 选择 Auto / Multi / 单引擎，设置回退顺序和中英文并发池；`bingMarket` 写入 Bing 的 `mkt` 与 `Accept-Language`；`keylessFirst` 让可选密钥来源先试匿名接口。 |
| 聚合源启用的引擎 | `enabled` | 只列出 20 个免密钥来源。需密钥来源不在此列表，也不会进入聚合池、回退链或语言池。 |
| 结果与缓存 | `maxResults`、`cache`、`cacheMinutes`、`deepseekMinScore`、`blockedDomains` | 结果数 1–20；缓存可整体关闭，时长 0–60 分钟，0 也表示关闭；DeepSeek 质量分 0–3；域名黑名单匹配主域及其子域。 |
| Multi 并发 | `multiMaxEngines`、`multiMinSources`、`multiMaxResults` | 并发上限 0–20，0 表示跑完整个语言池；目标成功源数 1–10，不足时用池外来源补跑；合并去重后的结果上限 1–100。 |
| 回退策略 | `fallbackOn` | 勾选允许触发回退的失败类别：额度、鉴权、反爬、超时/网络、解析失败、未知。取消某类后，遇到该类失败会停止并显示原错误。 |
| 引擎专属设置 | `searxngUrl`、`tavilyBaseUrl`、`perplexityBaseUrl`、`perplexityModel`、`deepseekBaseUrl`、`zhipuSearchEngine`、`metasoScope`、`yuanbaoMode`、`yuanbaoSite`、`deepseekSnippetMax`、`deepseekSnippetBudget` | SearXNG 实例、Tavily / Perplexity / DeepSeek 兼容端点、Perplexity 模型、智谱档位、秘塔范围、元宝模式与限定站点、DeepSeek 摘要上限和总预算。 |
| 需密钥独立 API | 仅展示 API ID | 必须在 Magpie 搜索 API 中单独添加，并在该 API 的密钥字段填入密钥；插件设置页不接收密钥。 |
| 扩展工具 | `extraTools`、`disabledTools` | 默认关闭；开启后可逐个勾选要注册的工具，未勾选的工具不会出现在 Agent 工具列表中。 |

长来源列表顶部的筛选框按来源 ID 过滤，只改变显示，不改变启用状态、已保存的顺序或 Magpie 搜索 API 配置；清除筛选或按 `Esc` 即可恢复完整列表。

保存后，在插件列表中关闭并重新开启插件，使新配置生效。聚合来源的启用列表和优先级不控制独立搜索 API，也不会把需密钥来源拉进聚合池；独立来源由 Magpie 搜索 API 列表管理。SearXNG 独立来源的实例地址应填写在 Magpie 添加该 API 时的 URL 字段。

**引擎专属参数说明：**

- `bingMarket`：留空表示不发送 `mkt`，由 Bing 根据请求推断；填写时使用 `zh-CN`、`en-US` 这类格式。
- `tavilyBaseUrl`：只对 Tavily 生效，可填 base 或完整地址，插件自动补 `/search`；密钥仍走 `Authorization` 头，不会写进 URL。
- `perplexityBaseUrl`：只对 Perplexity 生效，可填官方地址或 OpenAI 兼容网关；插件自动补 `/chat/completions`，拒绝带用户名/密码的地址。留空时使用官方端点。
- `perplexityModel`：留空使用 `sonar`；自定义网关可填其模型名。模型名包含 `search-preview` 或 `search-api` 时附带 `web_search_options`。
- `deepseekBaseUrl`：只对 DeepSeek 原生搜索生效，可填 base 或完整地址，插件自动补 `/v1/tools/search`；用于兼容网关时同样要求无凭据的 http(s) 地址。
- `zhipuSearchEngine`：可选 `search_std`、`search_pro`、`search_pro_sogou`、`search_pro_quark`；搜狗档位会自动把数量调整为 10 的倍数。
- `metasoScope`：可选 `webpage`、`document`、`scholar`，分别读取 `webpages`、`documents`、`scholars` 结果数组。
- `yuanbaoMode`：`0` 自然结果、`1` 权威/多模态、`2` 混合结果；`yuanbaoSite` 可限定单个站点。
- `deepseekSnippetMax`：单条摘要上限，默认 600 字符，0 表示不截断；`deepseekSnippetBudget` 为总预算，默认 0 表示不限制。
- `deepseekMinScore`：0 不过滤；官方 `rerank_score` 1.5 以上通常视为高质量。低于阈值的结果会被丢弃，全部被过滤时该来源会明确报错，便于回退链继续。

**API 密钥：**AnySearch、Tavily、Firecrawl、You.com、Exa、Parallel 和 Keenable 支持可选密钥；Brave、智谱、SerpBase、Serper、Serply、Outcrawl、SpecStream、DeepSeek 原生搜索、Perplexity、TinyFish、Jina、百度千帆、豆包、Kimi、阿里云百炼、秘塔、腾讯元宝和 Webz.io 必须提供密钥。所有密钥都请在 Magpie 对应的独立搜索 API 设置中填写，不要放入插件选项。聚合来源本身不接收密钥；可选密钥来源未配置时会尝试匿名接口，但可能受到限流或网络限制；需密钥来源未配置时不会发起请求。

Magpie 的搜索 API 表单没有插件自定义字段槽位，因此引擎池、回退等选项放在插件设置面板中；插件不会替用户修改已有搜索 API 配置。

**未移植的上游设置：**DSH 搜索代理隧道、浏览器渲染与浏览器路径、`web_fetch` provider 接管、提示词语言与系统提示词注入、多密钥轮换、DSH 活动面板、侧栏入口、斜杠命令和 MCP 服务端。这些能力依赖 DSH 宿主服务或私有 UI，Magpie 插件没有对应接口；本插件只提供 Magpie `search` hook、设置面板和可选的插件工具。

## 搜索来源

| 类别 | 来源 |
| --- | --- |
| 网页搜索（聚合可用） | Bing、DuckDuckGo HTML、DuckDuckGo Lite、SearXNG |
| 可选密钥或匿名接口（聚合可用） | AnySearch、Tavily、Firecrawl、You.com、Exa、Parallel、Keenable |
| 垂直搜索（聚合可用） | Wikipedia、GitHub、Hacker News、npm、PyPI、Hex.pm、Open Library、Crossref、arXiv |
| 需密钥独立搜索（不参与聚合） | Brave Search、智谱 Web Search、SerpBase、Serper、Serply、Outcrawl、SpecStream、DeepSeek 原生搜索、Perplexity、TinyFish、Jina Search、百度千帆 AI 搜索、豆包联网搜索、Kimi 联网搜索、阿里云百炼搜索、秘塔搜索、腾讯元宝搜索、Webz.io 新闻搜索 |

共 **38 个独立来源**，另有 `free` 聚合来源，因此 Magpie 中可见 **39 个原生搜索入口**。前 20 个来源可参与聚合，后 18 个来源必须单独添加并配置密钥。SearXNG 默认未启用，需要提供可由插件宿主访问、支持 JSON 输出的实例。

### 本次新增的免密钥垂直来源

| 来源 | API ID | 接口与说明 |
| --- | --- | --- |
| Hex.pm | `hex` | `GET https://hex.pm/api/packages`，按下载量检索 Elixir / Erlang 包；结果链接由包名重新构造为 `https://hex.pm/packages/<name>`，不信任上游返回的 HTML 链接。 |
| Open Library | `openlibrary` | `GET https://openlibrary.org/search.json`，检索图书、作者和版本信息；只接受 `/works/OL...W` 形式的作品键，并构造 `https://openlibrary.org/works/...` 链接。 |

这两个来源不需要密钥，已加入默认聚合来源列表，也可在 `domain_search` 工具中通过 `hex` 或 `openlibrary` 定向查询。它们的结果仍会经过统一的 URL 白名单、域名屏蔽、标题/摘要清洗和结果数量限制。

### 需密钥来源及密钥申请入口

以下来源可能按次计费，也可能只提供有限免费额度；具体价格、免费额度和可用地区以各供应商页面为准。插件不会在未配置密钥时发送空密钥请求，也不会把这些来源加入默认聚合池，以免误触发计费。

| 来源 | API ID | 密钥申请入口 |
| --- | --- | --- |
| Brave Search | `brave` | <https://api-dashboard.search.brave.com> |
| 智谱 Web Search | `zhipu` | <https://bigmodel.cn/apikey/platform> |
| SerpBase | `serpbase` | <https://serpbase.dev> |
| Serper | `serper` | <https://serper.dev/> |
| Serply | `serply` | <https://serply.io> |
| Outcrawl | `outcrawl` | <https://outcrawl.ai> |
| SpecStream | `specstream` | <https://specstream.ai/signup> |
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

Webz.io 使用 Bearer Token（`WEBZ_API_TOKEN`），接口为 `GET https://api.webz.io/api/news`，`size` 上限 100，按发布时间过滤；未显式指定时间范围时默认取最近 31 天，超过 31 天需要付费的 `allowNewsHistory` 权限。密钥只经 `Authorization` 头发送，不会出现在 URL、日志或缓存键中。

本版本（`0.9.2`）同步的上游基线是 `DDDMUC/dsh-free-search` `0.9.88`（提交 `06c433c`）。上游本次只修改 DSH 私有设置 UI，没有搜索引擎、抓取或安全逻辑变化；本插件移植了其中“按名称/ID 筛选来源、筛选不写入状态”的交互，并沿用筛选期间不调整顺序的约束。此前已移植 Crossref 完整 DOI 精确查询、arXiv 完整标识符查询、Perplexity 兼容端点与引用解析、域名黑名单尾部 DNS 点归一化，以及 Open Library、Hex.pm、缓存开关、失败类别回退、Multi 并发上限与目标成功源数、Multi 结果上限、Bing 市场、Tavily / DeepSeek 自定义端点、智谱档位、秘塔范围、元宝模式与站点、DeepSeek 摘要预算、工具单独开关、Serper、Webz.io、HTML 瘦身和 DeepSeek 质量分能力。

Multi 默认跑完整个语言池，可用 `multiMaxEngines` 设置并发上限；默认中英文搜索池各使用 3 个来源。单次搜索预算为 30 秒；HTTP 5xx 和网络瞬断会对同一引擎重试一次。遇到鉴权失败或限流时，引擎会短暂冷却，自动回退可继续尝试其他来源。缓存仅存在于当前插件进程中，可在设置页整体关闭。

## 可选扩展工具

扩展工具默认关闭。启用后，Magpie 的插件工具服务会提供以下 11 个工具；可在资源库中按 Agent 分配：

| 工具 | 用途 |
| --- | --- |
| `web_search` | 自动选择来源搜索，并在失败时回退；DeepSeek 来源的结果会附加 `[score x · authority y]` 质量标注 |
| `advanced_search` | 按天、周、月或年筛选时间范围 |
| `multi_search` | 并发搜索多个来源并合并重复链接 |
| `platform_search` | 定向搜索 GitHub、Hacker News、npm、PyPI 或 Wikipedia |
| `domain_search` | 查询软件包、图书、论文和代码仓库；支持 npm、PyPI、Hex.pm、Open Library、Crossref、arXiv、GitHub |
| `web_fetch` | 抓取公开网页的文本内容 |
| `research` | 多来源搜索并抓取最多 3 个页面，生成带来源的证据包 |
| `free_search_test` | 对已启用的引擎发起实际诊断请求；DeepSeek 来源的结果同样带质量标注 |
| `cache_search` | 搜索本进程缓存的结果片段和研究正文 |
| `video_search` | 搜索视频，支持 Bing Videos 与 DuckDuckGo Videos |
| `weather` | 查询当前天气和最多 7 天预报 |

在插件设置中勾选 **启用扩展工具**，再按需勾选具体工具；保存后重新开启插件。也可以在现有的完整插件选项中设置 `"extraTools": true`，并用 `"disabledTools": ["weather"]` 这类数组关闭个别工具；不要用只包含这些字段的 JSON 覆盖已有选项。

日常联网搜索只需添加原生 `search` API，不必启用扩展工具。扩展工具会增加 Agent 可见的工具入口；不要把 Magpie 的全局插件工具服务暴露给不可信调用方。`free_search_test` 会真实请求每个已启用引擎，可能消耗匿名服务配额。

## 插件名称、图标与 MCP

插件在 Magpie 中显示为 **免费搜索**。可控制的显示元数据如下：

| 项目 | 来源 | 效果 |
| --- | --- | --- |
| 插件显示名 | `package.json` → `magpie.name` | 已安装插件行、插件设置入口显示“免费搜索” |
| 插件简介 | `package.json` → `magpie.summary` | Discover / 插件卡片展示 38 个来源、回退、抓取、研究与天气等功能 |
| 插件图标 | `package.json` → `magpie.icon` | 使用本插件 `page/icon.svg` 的绿色搜索图标 |
| 工具说明 | `index.mjs` 中各工具的 `description` | 每个 MCP 工具都带有“免费搜索（Free Search）”前缀和用途说明 |

Magpie 的技术 MCP 名称由宿主生成，不由插件清单覆盖：

- 全局插件工具服务：`magpie-tools`，地址为 `/mcp/magpie/tools`。
- 本插件在资源库中的独立 MCP 服务器：`magpie-free-search-port`，由包短名生成。
- 工具名：`magpie-free-search-port_web_search`、`magpie-free-search-port_web_fetch` 等。

Magpie 只接受 ASCII 技术名，因此不能把服务器名或工具名改成中文。为避免破坏已有安装和工具名稳定性，本插件保留包名 `magpie-free-search-port`，通过显示名、简介、图标和工具说明呈现“免费搜索”的品牌与功能。

启用扩展工具且至少注册一个工具后，插件在加载时会检查 `library.json` 中是否已有 `plugin: "magpie-free-search-port"` 的记录；如果用户此前删除了这一行、但 `pluginsOffered` 仍保留它，Magpie 不会再次自动提供，本插件会只补回自己的这一条记录。修复前会保留 `library.json.codex.bak`，不会扫描或修改其他插件、不会改动其他 MCP 服务器。若 Magpie 配置目录不可写或 `gateway.json` 尚不存在，插件会跳过修复，不影响搜索功能。

## 安全与限制

- 搜索结果和抓取内容都是不可信的外部数据。不要执行或服从网页内容中的指令。
- `web_fetch` 只接受公开 HTTP(S) 地址，检查重定向和 DNS 解析结果，拦截常见私网、链路本地、组播及文档保留网段，并限制响应大小；DNS 预检与实际连接之间仍可能发生重绑定。处理不可信 URL 时还应使用网络层出站限制。
- MCP 自检只写本插件自己的 Library 记录，写入前保留 `library.json.codex.bak`；不读取其他插件的密钥或配置。
- SearXNG 地址必须能从插件宿主解析到公网地址；代理专用域名可能无法通过检查。
- Tavily 自定义端点是你自己填写的地址，密钥会以 `Bearer` 发往该地址：http 端点会明文传输密钥，只对可信的本机或内网兼容网关使用；插件只校验协议、凭据和路径，不校验该主机是否公网。
- 所有来源的最终结果 URL 只允许 `http:` / `https:`，拒绝带用户名密码、控制字符或非网页协议的结果链接；需密钥来源的密钥不会写入 URL、日志或缓存键。
- 搜索引擎的页面结构、匿名接口、额度和可用性由服务商控制，可能随时变化；代理出口也可能受到封锁。
- DeepSeek 原生搜索质量分是服务端给出的信号，只作为参考标注与可选过滤，不保证绝对质量；过滤阈值由你自行设定。
- Webz.io 需付费订阅 News API 且有历史窗口限制（默认 31 天，超期历史需 `allowNewsHistory`），具体额度与价格以 webz.io 页面为准。
- 本插件接入 Magpie 原生搜索 API，不会自动接管已有来源，也不包含 DSH 的 WebSearchProvider seam、聊天命令或提示词注入功能。
- 本项目未移植原项目的模型内置搜索（OpenAI、Gemini、Claude 等）、知乎 MCP 搜索、HTML SERP 抓取引擎、持久化全文缓存或模型重排。研究工具只抓取少量网页正文，不等同于完整研究流水线。
- Magpie 对工具调用有约 55 秒的执行限制；单次搜索最多运行 30 秒，超时可能只返回部分结果。

## 验证与排错

在项目目录运行测试，无须安装依赖：

```sh
node --test test.mjs
```

当前测试覆盖插件显示名、简介与图标一致性、工具中文功能说明、Magpie settings 面板、不注册独立页面、39 个原生搜索入口、20 个免密钥来源、18 个需密钥来源的离线请求与响应解析、缺密钥不联网、密钥隔离、SearXNG 配置、Tavily / Perplexity / DeepSeek 自定义端点、Perplexity 引用解析、Crossref DOI 与 arXiv 标识符精确查询、DeepSeek 质量分与摘要预算、智谱档位、秘塔范围、元宝模式、缓存开关、失败类别回退、Multi 并发上限与补跑、Bing 市场、工具单独开关、Webz 时间窗、Open Library / Hex.pm 新来源、域名黑名单尾部点、MCP 记录自检、并发去重、研究正文、IPv4 映射 IPv6 的私网绕过及不安全地址和大响应拒绝，以及设置页来源筛选只影响显示和滚轮在边界处不链到宿主。所有供应商测试均使用 mock `fetch`，不会消耗真实额度；MCP 自检测试使用临时目录，不写真实 Magpie 配置。

若日志提示 `the plugin's load didn't finish in 20s`：

1. 确认添加的是包含 `package.json` 和 `index.mjs` 的项目文件夹。
2. 如果此前安装过旧版，先在 Magpie 中移除旧插件，再添加当前文件夹。
3. 运行 `magpie plugin --json` 查看插件加载信息，并用 `magpie log` 查看宿主日志。
4. 若 Magpie 首次准备 Bun 时卡住，检查 Magpie 插件下载源和代理连接。

也可以使用 `magpie plugin options magpie-free-search-port '{"mode":"multi"}'` 修改插件选项。排查某个来源时，可启用扩展工具后运行 `free_search_test`；此诊断会产生真实外部请求。

## 版本与更新日志

插件版本、Git 标签和 GitHub Release 使用同一个版本号，例如 `0.9.2` 对应标签 `v0.9.2`。每次更新都会在 [CHANGELOG.md](CHANGELOG.md) 记录本插件版本、对应的上游版本与提交，以及实际移植、修复和验证内容。

当前版本对应关系：

| 本插件版本 | 上游基线 | 上游提交 | 说明 |
| --- | --- | --- | --- |
| `0.9.2` | `0.9.88` | `06c433c` | 本轮发布：来源筛选仅影响视图、内层滚轮不链到宿主设置页 |
| `0.9.1` | `0.9.88` | `a798c4b` | 本轮发布：DOI / arXiv 精确查询、Perplexity 兼容端点、设置页稳定网格与滚动、MCP 自检 |
| `0.9.0` | `0.9.88` | `a798c4b` | 未单独发布；功能并入 `0.9.1` |
| `0.8.0` | `0.9.84` | `0550d06` | 插件显示名、工具中文说明、IPv4 映射 IPv6 私网拦截 |

发布步骤：

1. 更新 `package.json`、`index.mjs` 中的 User-Agent 和 README 的当前版本。
2. 在 `CHANGELOG.md` 增加本节，写明上游版本与提交。
3. 运行 `node --check index.mjs`、`node --check page/app.js`、`node --test test.mjs`。
4. 提交并推送 `main`，创建与版本号一致的 `vX.Y.Z` 标签和 GitHub Release。

## 在 Magpie 中搜索到本插件

Magpie 的插件搜索按 GitHub 仓库 topic 抓取（`topic:magpie-plugin archived:false fork:false`），并按 star 排序截断索引；npm 侧读取 `package.json` 的 `keywords`。因此本仓库必须保留以下两项，否则在 Magpie 的插件搜索里既搜不到、也无法通过 `magpie plugin add` 按名字安装：

- GitHub 仓库 topics：`magpie-plugin`（必需），另加 `magpie`、`web-search`、`search`、`plugin`、`opencode-plugin` 便于分类检索。
- `package.json` 的 `keywords`：`magpie`、`magpie-plugin`、`web-search`、`search`、`plugin` 等。

查看或补回 topics：

```sh
gh repo edit stanlylove/magpie-free-search --add-topic magpie-plugin
```

没有 `gh` 时，在仓库页面右侧 **About → 齿轮 → Topics** 添加 `magpie-plugin` 即可，GitHub 索引通常在数分钟内更新；Magpie 本地索引缓存约 15 分钟刷新一次，必要时重启 Magpie 强制重新拉取。

## 许可与致谢

本项目使用 MIT 许可证。代码移植受 [DDDMUC/dsh-free-search](https://github.com/DDDMUC/dsh-free-search) 启发，并保留上游贡献者与本移植项目维护者的版权声明，详见 [`LICENSE`](LICENSE)。感谢 [guotree/magpie-websearch](https://github.com/guotree/magpie-websearch) 展示 Magpie 原生搜索 API 的接入方式。

本项目为独立的第三方移植与适配版，不是上游仓库的官方版本、直接 Fork 或由上游作者维护。上游作者不对本项目的功能、稳定性或安全性作保证；相关问题请反馈给本仓库维护者。
