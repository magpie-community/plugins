# opencode-by9700 — magpie 供应商插件

给自托管网关 `https://opencode.by9700.dev` 的 magpie 供应商插件。填网关 API key 即生效，只作用于本网关，不影响其他供应商。

解决的问题：客户端每轮把整个会话历史明文重传，慢上行光上传就数秒。本插件在转发前把字节变小：本地裁剪 + gzip + 增量历史上传；并发调度避免多大会话挤爆上行。

## 安装

1. 把本文件夹放入 magpie 插件目录（或 `magpie plugin add` 本地路径）。
2. 供应商列表出现 `opencode-by9700`，填网关 key 保存。
3. 客户端选该供应商的模型即可，裁剪/压缩/增量/并发自动生效；开关在供应商设置页。

前置条件：网关侧须支持入站 gzip 解压与增量拼回（`X-OC-*` 协议）。增量基线不符时网关回 409，插件自动全量重发，所以增量即使网关状态丢失也不会断链；但 gzip 若网关未部署解压会解析失败，上线顺序须网关解压先行，或先关 `compress` 开关。

## 功能

- **填 key 生效**：auth 只有一档 api method；loader 返回 `{baseURL, apiKey, headers, fetch}`，每个请求经插件 fetch。
- **模型动态拉取**：`GET https://opencode.by9700.dev/v1/models` 为准，拉不到保留兜底名单并打 `magpie.fellBack` 标记。兜底为 10 个裸名别名（网关映射到 `-free` 上游）；`jev-1.13` 是 systemone 专用，排除。context 宣称原样透传/不缩水，裁剪只是字节预算准入，不改宣称。
- **本地裁剪**：整包预算 192KiB，与网关同语义——先扣 system/tools overhead、历史保底 32KiB；四阶段够了就停：清旧工具结果载荷（配对/id/顺序不动）→ 旧内联 base64 图换注记 → 整块删最旧轮次组（工具调用与结果同删）→ 最大文本字段中间截断。保 system/developer、工具定义、首条 user 锚点、最近轮次；插入裁剪标记提示模型重读。幂等：已裁且达标的 body 不二次裁。增量发送时本地不裁新增部分（网关拼回后裁）；增量不可用且全量超预算时本地裁。
- **gzip 压缩**：chat 请求体 >8KiB 才压（`Content-Encoding: gzip`，删 `content-length`）；只压 chat/completions，图片等端点明文透传；压失败或压完不更小则发明文且不留残余编码头。增量 body 同样适用。
- **并发**：`package.json` 声明 `magpie.maxConcurrency=4` 交宿主 lane 队列；插件内小请求（<32KiB）优先、同会话串行保序、等待队列封顶 64 超限快速回 429+Retry-After。pacing（出网摊开）默认关。
- **重试**：仅首字节前网络错误重试 1 次（退避 2s±10%）；HTTP 状态（含 429/524）不重试、原样上抛，网关内部消化 429 期间插件首字节超时默认 180s 容忍。流式已开始绝不重放。
- **会话头**：发稳定 `X-Opencode2API-Session`（来自 `chat.headers` 的 sessionID，或既有会话头，或锚点哈希派生）；**不发** `x-opencode-session`（发了网关永不改写身份，槽位换代只换出口）。
- **增量上传**：默认开，见下节协议。
- **fail-open**：裁剪/压缩/调度/账本任一步内部异常 → 回退明文全量原样发出，绝不因优化断链。未知 body 形状原样透传。配置脏值逐项兜底回默认。
- **可观测**：`debug_log` 开时每请求一行结构化日志（stderr）：原始/裁后/压后字节、裁剪阶段、尝试次数、状态码、耗时、会话哈希前缀。**key 与 body 内容永不落日志**。用量卡 aside 行显示请求/增量命中/重试/fail-open 计数。
- **健康自检**：loader 首次运行时探活 `GET /health`，失败只告警不拦请求。

## 增量协议（与网关约定）

插件按 session 保存上一轮全量 messages 的逐条 sha256 哈希链（状态文件只存哈希，0600、目录 0700、临时文件+rename 原子写、写前重读合并；默认 `~/.magpie/opencode-by9700/state.json`）。

当前 messages 前缀与上轮完全一致且新增 ≥1 条时发增量请求：

- 头：`X-OC-Incremental: 1`、`X-OC-Session: <session>`、`X-OC-Base-Count: <上轮条数>`、`X-OC-Base-Hash: <上轮 messages 规范 JSON 的 sha256 hex>`
- body：原 body，但 `messages` 只含新增条，并加字段 `"_oc_incremental": {"base_count": N, "base_hash": "..."}`

全量发送（首轮/409 重发/fail-open）必须带 `X-OC-Session: <session>`，网关只为带此头的全量请求存增量基线（2027-01-02 217 实测：不带则增量必 409）。网关基线不符回 `409 {"error":{"code":"incremental_miss"}}`，插件收到后自动全量重发一次（全量超预算则本地裁剪）。成功（2xx）后更新本地账本，且更新完成才放行同会话下一请求。

规范 JSON 定义（网关必须一致）：对象键按 UTF-16 码元字典序排序、数组保序、无空白、原语用 `JSON.stringify`、对象中 undefined/function/symbol 值丢弃、数组中 undefined 变 null；哈希为该字符串 UTF-8 的 sha256 hex。

一处语义细节：本地裁剪过的全量发送后，网关基线是裁剪后 body 而非客户端全量历史，账本会标记基线未知、后续不尝试增量（否则每轮必然 409），直到一次未裁剪全量或增量成功重新建立基线。典型长会话从小长大时基线在未超预算阶段已建立，之后增量持续可用，网关拼回后裁剪。

## 配置

数值配置走插件 options（`magpie.options` 示例即默认值），布尔开关在供应商设置页（auth.options）。逐项校验，非法值回退默认。

| 配置 | 默认 | 说明 |
|---|---|---|
| `budget_kib` | 192 | 整包预算，与网关对齐 |
| `history_floor_kib` | 32 | 历史额度保底 |
| `compress` | true | gzip 开关 |
| `compress_threshold_kib` | 8 | 超过才压 |
| `max_concurrency` | 4 | 插件内并发（宿主声明同为 4，用户设置优先） |
| `queue_max` | 64 | 等待队列上限，超限 429 |
| `small_first` | true | 小请求优先 |
| `small_threshold_kib` | 32 | 小请求界定 |
| `retry_network` | 1 | 首字节前网络重试次数，0 关闭 |
| `retry_backoff_ms` | 2000 | 重试退避（±10% 抖动） |
| `first_byte_timeout_s` | 180 | 首字节超时，容忍网关 429 消化 |
| `pacing` / `pacing_ms` | false / 250 | 出网摊开，默认关 |
| `debug_log` | false | 结构化日志 |
| `incremental` | true | 增量上传 |
| `base_url` | `https://opencode.by9700.dev/v1` | 网关地址 |
| `state_file` | `~/.magpie/opencode-by9700/state.json` | 增量账本路径 |

## 包结构

- `opencode.mjs` — magpie / OpenCode 1.x 入口，只 re-export 插件函数
- `opencode2.mjs` — OpenCode 2.x 适配层（`{id, setup(ctx)}`，能力探测式注册）
- `index.mjs` — 插件实现（辅助导出收在 `_internal`，避免宿主把每个导出函数当插件）
- `lib/config.mjs` / `lib/trim.mjs` / `lib/incremental.mjs` / `lib/scheduler.mjs`
- `test/plugin.test.mjs` — fake fetch 单元测试：`npm test`（node）或 `bun test`

零运行时依赖，只用 Node/Bun 内置（fetch、zlib、crypto、fs）。

## 借鉴来源

形态与模式来自 yetone/magpie 官方插件文档与 magpie-community/plugins 66 个供应商包的逐个源码学习（报告：`~/workspace/research/magpie-study/report.md`；设计：`../DESIGN.md`）：

- 包结构 `opencode.mjs` + `opencode2.mjs` + `package.json`、api method 填 key、loader 自定义 fetch：社区 66/66 有 loader、46 包自定义 fetch；起步模板参考社区指定订阅类模板 `packages/zen-free`（本插件为 API key 型，auth 只需一档）。
- 动态模型 + `magpie.fellBack` 保留旧列表：社区真拉列表 36 包、fellBack 21 包。
- `magpie.maxConcurrency` 声明交宿主排队：社区 29/66 声明，本插件取 4。
- gzip 压 body + 删 content-length、压失败删头发明文、只压 chat 不压图片端点：`packages/workbuddy` 的 `gzipped()` 及其 0.1.43 全压致上游 400 的回归教训；>8KiB 阈值借 `packages/devin`（照抄其官方客户端行为）。
- 「只 parse 一次」串联改写：workbuddy（45MiB 历史曾 parse 六次的教训）。
- fail-open 全包裹、配置脏值逐项兜底、内容标记幂等：fovea 中间件的自律模式；未知 body 原样透传：workbuddy Messages 路由先例。
- 状态文件 0600/0700、临时文件+rename、写前重读合并：workbuddy `state.json` 模板。
- 首字节前重试参数（退避 2s±10%、尊重 Retry-After 封顶、计费 POST 不重发、524 不重试）：raccoon `resilience.mjs` 与社区共识；pacing 思路同源（默认关）。
- `chat.headers` 填会话头：社区 16 包。
- auth.options 开关渲染设置页：workbuddy/cursor 模式（社区 16 包）；用量 aside 旁路展示：社区 52 包 usage 模式。
- 裁剪四阶段策略：网关自身 `history_budget.go` 同语义对齐，避免双重裁剪漂移（插件已裁时网关裁剪自然 no-op）。

## 安全

- key 只经 auth 填入、只放 Authorization 头，不落日志/状态文件/错误信息。
- 状态文件只存消息哈希链，无正文、无 key。
- 插件不读无关文件、不发无关网络请求（仅网关 `/models`、`/health` 与请求本身）。
