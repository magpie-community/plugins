# 用量速览Pro · magpie 页面插件

在 magpie 窗口左侧栏加一个页面，一处查看 **模型 / Agent / 供应商 / 账号 / 搜索渠道 / 生图 / MCP** 的用量和渠道剩余额度。用量周期可切换今天、7 天和 30 天。

## 安装

```sh
magpie plugin add npm:magpie-page-usage-plus   # 前缀 npm: 必需，短名会去社区 registry 里找
```

装完左侧栏 **插件** 组里出现「用量速览Pro」。没出现就把它关一次再开（或 ⌘R 重载窗口），宿主会重新加载。

## 用量总览

费用、调用、Token 和错误集中在顶部。调用趋势按小时或天显示，悬浮或点选可查看调用、费用、错误、输入、输出、缓存读和总 Token。图表提示用 K/M/B 缩写 Token，缓存读单列。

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

首次打开优先读取当前周期的总览，分类次数随后更新。搜索和 MCP 的明细在打开相应页签时加载，Tavily 额度单独读取。切换周期或页签时，保留当前内容，等目标数据就绪再切换。

## 渠道余额

余额按供应商归组，区分订阅账号、套餐和 API Key。订阅和套餐按各自窗口显示剩余比例及可用的重置时间。支持余额查询的按量付费渠道显示原币种金额，Tavily 显示剩余积分。暂时查不到的账号或 Key 集中在底部并显示原因。

打开余额页时读取额度。点击右上角刷新会重读 Magpie 的额度快照，Tavily 仍按自己的缓存和退避时间查询。需要 Magpie 渠道的最新厂商读数时，可先在 Magpie 的额度界面刷新。

## 年度 Token 热力图

总览底部按天显示全年 Token 用量，滚动接近时才加载。悬浮或点选日期可查看输入、输出和缓存读，读数同样用 K/M/B 显示。热力图分别标示汇总为零、未读到数据和未来日期。

色阶按输入与输出的合计计算。默认自动根据所选年份的用量分布选择「常规」或「高用量」，也可手动切换。窄窗可在图内横向滚动。切换年份时，上一张图会保留到新数据就绪。

年度统计通过本机 Magpie 网关汇总用量。对 Magpie 已授权的本机会话，读取 Magpie 原生的请求汇总并沿用其去重结果，可纳入导入的历史。其余情况使用网关账本汇总。统计以 Magpie 能读取并汇总的数据为准。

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
      ├─ GET /                  界面 ui/*
      ├─ GET /api/data          用量数据
      ├─ GET /api/balances      渠道余额
      └─ GET /api/usage/annual  年度日汇总
```

## 数据从哪来

| 来源 | 拿什么 | 说明 |
|---|---|---|
| `GET /v1/magpie/usage?period=…` | 总量、时序、模型、供应商、供应商 key、账号、Agent | 与窗口里「用量」页同一套 JSON，含费用 |
| `GET /v1/magpie/usage/requests?period=…&limit=1` | 含已授权本机会话的年度日汇总 | 取 Magpie 已聚合的时序。只有网关数据时走 `/v1/magpie/usage` |
| `GET /v1/magpie/quotas?kept=1`、`GET /v1/magpie/accounts` | Magpie 保存的订阅、套餐、API Key 额度及当前渠道清单 | 只读取 Magpie 本机快照。旧版若缺少账号接口，清单只覆盖已保存额度的项目 |
| `GET /v1/magpie/usage/requests?purpose=kind:web_search` | 搜索明细（渠道、key、耗时、状态） | `limit` 上限 500，按页翻完 |
| `GET /v1/magpie/usage/requests?purpose=kind:mcp` | MCP 工具调用（服务器、工具、耗时） | 同上 |
| `~/.config/magpie/usage.jsonl` | 生图（`operation=generate_content`） | 网关接口没有 operation 过滤，见下 |
| `~/.config/magpie/providers.json` | 搜索渠道与 key 清单 | 用来列出「配了但没用过」的 key |
| `https://api.tavily.com/usage` | Tavily 每把 key 已用 / 上限 / 套餐 | 只在服务端问，5 分钟缓存一次（落盘，429 退避 10 分钟） |

**为什么生图单独走账本**：网关的 requests 接口只能按 `purpose` 过滤，`generate_content` 的行落在 `purpose=unmarked`（数万行），翻页不现实；而账本里 `generate_content` 的行没有重复（每行一个 route_id），计数可信。账本里普通对话行会按重试写多条，所以其它类目一律走网关接口。

**模型自带搜索单独列一组**：`providerKeyId` 为空的搜索行是模型供应商自己跑的 web search（Codex 的 `web_search`、WorkBuddy 的搜索），不消耗任何搜索渠道的 key，页面上标成「模型自带搜索 · 不经渠道」。

## 隐私与权限

- 年度统计使用 Magpie 的本机会话读取授权和清除用量记录，读取 Magpie 返回的数字汇总。会话文件、聊天内容和提示词由 Magpie 自身管理。
- 插件从本机用量账本提取生图统计，从供应商配置的搜索部分读取渠道与 Key。查询官方 Tavily 额度时，仅向 `api.tavily.com/usage` 出示对应的 Key，缓存以 Key 的 SHA-256 摘要索引。页面展示的 Key 已脱敏。
- 服务监听 `127.0.0.1`。渠道余额与年度统计接口都要求本机插件页面的服务读取令牌。

## 选项

```json
{ "port": 3486, "annualCacheDir": "" }
```

插件页面需要一个固定端口（页面框架里没法从宿主问「你监听在哪」）。默认 3486；撞端口时在 `plugins.json` 里改这个 option，或：

```sh
magpie plugin options magpie-page-usage-plus '{"port": 3491}'
```

端口被占时服务每 500ms 重试、最多 30 分钟；同一个插件的两个宿主之间用「认领文件」交接：新宿主接手时旧服务主动让出端口，不用等超时。

页面可见时，当前用量或余额每 60 秒刷新。服务端分段缓存 15 秒，点击右上角刷新可跳过这层缓存。

年度缓存只保存历史日期的数字汇总，今天和昨天每次读取年度时都向 Magpie 重查。会话读取授权或 Magpie 清除用量记录变更后，下一次读取使用新的缓存分区。后来导入历史会话，可把热力图滚入视野再点击右上角刷新，重新查询所选年份。

年度缓存默认位于 `$XDG_CACHE_HOME/magpie-page-usage-plus`，未设置 `XDG_CACHE_HOME` 时使用 `~/.cache/magpie-page-usage-plus`。可在插件选项 `annualCacheDir` 指定绝对路径，父目录需已存在。

## 开发

```sh
node --test test/*.test.mjs            # 数据聚合、按需加载、额度与渲染逻辑测试
node lib/server.mjs --port 3486        # 单独起服务，浏览器开 http://127.0.0.1:3486/?lang=zh&theme=light
magpie plugin add "$PWD"               # 装本地这份代码，改完重开页面或 ⌘R
```

单独起服务时拿不到 magpie 的主题变量，可以用 `?theme=dark|light&lang=zh` 指定；装进 magpie 后主题由窗口带过来。

```
index.mjs          宿主部分：起服务（不等端口，交接靠认领文件）
lib/server.mjs     HTTP 服务与静态界面
lib/data.mjs       数据装配与聚合（纯函数，可测）
lib/gateway.mjs    网关用量接口（含翻页）
lib/annual-usage.mjs  年度日汇总与缓存读取
lib/balances.mjs      Magpie 额度快照与账号归组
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
