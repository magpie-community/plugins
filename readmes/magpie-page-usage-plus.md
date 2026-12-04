# 用量速览Pro · magpie 页面插件

在 magpie 窗口左侧栏加一个页面，把 **模型 / Agent / 供应商 / 账号 / 搜索渠道 / 生图 / MCP** 的用量放在一起看，周期是今天、7 天、30 天。

![模型页](https://cdn.jsdelivr.net/gh/caigg188/magpie-page-usage-plus@main/docs/shot-models.png)

> 截图经 jsDelivr 提供，GitHub 与 npm 包页都能显示。

## 装

```sh
magpie plugin add npm:magpie-page-usage-plus   # 前缀 npm: 必需，短名会去社区 registry 里找
```

装完左侧栏 **插件** 组里出现「用量速览Pro」。没出现就把它关一次再开（或 ⌘R 重载窗口），宿主会重新加载。

## 长什么样

**顶部**：四个磁贴（调用 / 错误 / Token / 费用）、三个类目卡（搜索 / MCP / 生图，点一下切到对应页签）、一条按小时（7 / 30 天按天）的调用柱状图。

**七个页签**：

| 页签 | 内容 | 主指标 |
|---|---|---|
| 模型 | 按「模型 + 供应商」合并（网关原始数据是按账号拆行的） | 费用 |
| Agent | 谁在花钱：Codex、DeepSeek Harness、Hermes、Claude Code、magpie 自己…… | 费用 |
| 供应商 | 每个供应商的调用、Token、费用、错误，以及它在用的 key 数 | 费用 |
| 账号 | 供应商 → 账号（订阅）或 `#key`（按量付费）→ 模型，点一行展开 | 费用 |
| 搜索 | Tavily 每把 key 的官方额度、搜索趋势、模型自带搜索、各渠道每把 key 的明细 | 次数 |
| 生图 | 按「渠道 + 模型」列次数、失败、耗时，外加成功率与趋势 | 次数 |
| MCP | 按服务器分组，每个工具的调用、失败、耗时 | 次数 |

![搜索页](https://cdn.jsdelivr.net/gh/caigg188/magpie-page-usage-plus@main/docs/shot-search.png)
![Agent 页](https://cdn.jsdelivr.net/gh/caigg188/magpie-page-usage-plus@main/docs/shot-agents.png)

## 为什么不是一个纯页面插件

magpie 给页面插件的读只有三个（`internal/plugin/page.go` 的 `PageReads`）：

```
usage:summary   总量 + top 20 模型
usage:day       某天 → 每个 agent → 每个模型（带 provider 名）
providers:list  供应商 id 与名字
```

没有 kind 维度（搜索 / MCP / 生图分不出来），也没有 key 维度。而页面本身跑在 `sandbox="allow-scripts"`、`connect-src 'none'` 的 frame 里，**不能 fetch**，连自己的服务都探测不了——唯一被允许的联网动作是把自身导航到别处。

所以走官方支持的「带路页 + 本地服务」：

```
magpie 窗口
 └─ iframe：page/index.html + boot.js（带路页）
      │  读 magpie.theme / magpie.options / magpie.service
      │  location.replace(服务地址)
      ▼
   127.0.0.1:3486（宿主 index.mjs → lib/server.mjs）
      ├─ GET /            真界面 ui/*
      └─ GET /api/data    数据
```

## 数据从哪来

| 来源 | 拿什么 | 说明 |
|---|---|---|
| `GET /v1/magpie/usage?period=…` | 总量、时序、模型、供应商、供应商 key、账号、Agent | 与窗口里「用量」页同一套 JSON，含费用 |
| `GET /v1/magpie/usage/requests?purpose=kind:web_search` | 搜索明细（渠道、key、耗时、状态） | `limit` 上限 500，按页翻完 |
| `GET /v1/magpie/usage/requests?purpose=kind:mcp` | MCP 工具调用（服务器、工具、耗时） | 同上 |
| `~/.config/magpie/usage.jsonl` | 生图（`operation=generate_content`） | 网关接口没有 operation 过滤，见下 |
| `~/.config/magpie/providers.json` | 搜索渠道与 key 清单 | 用来列出「配了但没用过」的 key |
| `https://api.tavily.com/usage` | Tavily 每把 key 已用 / 上限 / 套餐 | 只在服务端问，5 分钟缓存一次（落盘，429 退避 10 分钟） |

**为什么生图单独走账本**：网关的 requests 接口只能按 `purpose` 过滤，`generate_content` 的行落在 `purpose=unmarked`（数万行），翻页不现实；而账本里 `generate_content` 的行没有重复（每行一个 route_id），计数可信。账本里普通对话行会按重试写多条，所以其它类目一律走网关接口。

**模型自带搜索单独列一组**：`providerKeyId` 为空的搜索行是模型供应商自己跑的 web search（Codex 的 `web_search`、WorkBuddy 的搜索），不消耗任何搜索渠道的 key，页面上标成「模型自带搜索 · 不经渠道」。

## 隐私与权限

这个插件带本地服务，magpie 装它时会在卡片上写一句「运行本地服务，可读取本机文件，包括你的 agent 会话」——那是宿主的统一提示（宿主里的代码本来就能读任何文件），**不是本插件读了会话**。实际行为：

**读**：

- `~/.config/magpie/usage.jsonl`：只挑 `operation=generate_content` 的行（生图计数），不读别的行。
- `~/.config/magpie/providers.json`：只用 `searches` 段（搜索渠道与 key 清单）。**模型供应商的 key 完全不碰。**
- magpie 网关 `127.0.0.1:<gateway>/v1/magpie/usage*`：与窗口「用量」页同一个接口。

**不读**：会话文件、聊天记录、prompt、任何 `~/.claude`、`~/.codex` 之类的目录。

**发到哪**：只有 `api.tavily.com/usage`（带你的 Tavily key，用于查额度）。其余请求全部打到 `127.0.0.1`。Tavily 额度缓存在本机临时目录，只存用量数字，不存 key。

**给页面的数据**：key 一律脱敏（首 4 + `…` + 末 4），页面永远拿不到完整 key；服务只绑 `127.0.0.1`，只允许本页或沙盒 frame 读 `/api/data`，其它来源 403。

## 选项

```json
{ "port": 3486 }
```

插件页面需要一个固定端口（页面框架里没法从宿主问「你监听在哪」）。默认 3486；撞端口时在 `plugins.json` 里改这个 option，或：

```sh
magpie plugin options magpie-page-usage-plus '{"port": 3491}'
```

端口被占时服务每 500ms 重试、最多 30 分钟；同一个插件的两个宿主之间用「认领文件」交接：新宿主接手时旧服务主动让出端口，不用等超时。

**刷新**：页面每 60 秒拉一次（页面不可见时跳过）；服务端对同一周期缓存 15 秒，手点 ↻ 可强制重取。

## 开发

```sh
node --test test/*.test.mjs            # 32 个单测：聚合、脱敏、渲染逻辑
node lib/server.mjs --port 3486        # 单独起服务，浏览器开 http://127.0.0.1:3486/?lang=zh&theme=light
magpie plugin add "$PWD"               # 装本地这份代码，改完重开页面或 ⌘R
```

单独起服务时拿不到 magpie 的主题变量，可以用 `?theme=dark|light&lang=zh` 指定；装进 magpie 后主题由窗口带过来。

```
index.mjs          宿主部分：起服务（不等端口，交接靠认领文件）
lib/server.mjs     HTTP 服务：静态界面 + /api/data + CSP/CORS
lib/data.mjs       数据装配与聚合（纯函数，可测）
lib/gateway.mjs    网关用量接口（含翻页）
lib/ledger.mjs     账本里取生图（按 mtime 缓存）
lib/tavily.mjs     Tavily 额度（落盘缓存、429 退避）
lib/config.mjs     配置目录 / 账本路径 / 网关地址
lib/mask.mjs       key 脱敏与尾号比对
page/              带路页（magpie 里加载的那一页）
ui/                真界面（服务提供的那一页）
test/              node:test 单测
```

## 已知限制

- 只在 **macOS + magpie 0.1.5512** 上验证；Windows / Linux 的临时目录与路径分隔符没测过。
- `magpie web`（用浏览器从另一台机器打开）走的是 `magpie.service` 转发，没实测。
- 按量付费供应商如果有多把 key，模型只归得到 `#key` 这一层——网关的 models 条目不带 key 维度。
- 费用以 magpie 的价格表为准；没有定价的调用算 `unpriced`，不计入费用。
- 模型自带搜索没有耗时（上游不报，显示 `—`）。
- 时序横轴用 magpie 给的 `label`（英文月份缩写），没本地化。

## 许可与致谢

MIT，见 [LICENSE](LICENSE)。其中 `ui/style.css` 的主题变量与基础样式、`ui/view.js` 的数字格式化与组织方式改自 [@magpie-community/page-usage](https://github.com/magpie-community/plugins/tree/main/packages/usage)（MIT），详见 [NOTICE](NOTICE)。[magpie](https://github.com/yetone/magpie) 本体同样是 MIT；本包只是它的插件，不含它的代码。
