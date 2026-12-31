# TokenRouter · 20 部分完整架构说明

插件 provider id 为 `tokenrouter-relay`（magpie 里已有同 id 的手动自定义 provider `tokenrouter`，插件另起 id 避免抢占；导入 key 时仍读取该自定义条目）。

面向 magpie 0.1.6649 的 TokenRouter（api.tokenrouter.com）反代 provider 插件。只依赖一条 `sk-` API key：目录、聊天、Responses、额度、过期提醒全走同一凭据。

## 一、插件的 20 个部分

| # | 部分 | 实现位置 | 说明 |
|---|---|---|---|
| 1 | 单一工厂入口 | `index.mjs` | 只导出 `TokenRouterPlugin`，helper 全在 `src/` 或 `_internal` |
| 2 | manifest | `package.json` | `type:module`、`main=exports`、`magpie.{name,icon,providers,maxConcurrency}` |
| 3 | provider 事实 | `src/provider.mjs` | id/name/BASE/SDK/ICON/静态模型表/能力位工厂 |
| 4 | 配置装配 | `index.mjs:config()` | 逐字段 `??=`，未登录也给出静态模型；保留宿主自定义 provider 的 key/picked models |
| 5 | 认证 method：粘贴 key | `index.mjs:auth.methods[0]` | `type:"api"` 原样落 `{type:"api",key}` |
| 6 | 认证 method：本机导入 | `index.mjs:auth.methods[1]` + `src/local-import.mjs` | `type:"oauth"` + callback 读本机自定义 provider key 并 `/v1/models` 校验，authorize 秒回 |
| 7 | loader | `index.mjs:auth.loader()` | 未登录显式 401 + `X-Magpie-Sign-In: expired` + `sign_in_required` |
| 8 | 请求转发 | `src/relay.mjs` | string/URL/Request 归一、header 注入、Bearer 覆写、按响应 content-type 分路；生成/写请求固定 `redirect:"manual"`，任何 3xx 返回 502 `upstream_redirect` + kept（不跟随、不重发计费体） |
| 9 | 并发闸 | `src/relay.mjs:GATES` | 每账号 hash 独立，默认 5；排队 45s 上限；槽位移交；排队中 abort 立即出队返回 499（零上游、不耗槽）；未读 120s 放槽 |
| 10 | TTFB/整包预算 | `src/relay.mjs` | 流式 120s 响应头 + 120s 首个 SSE 事件（可用 `options.streamTtfbMs` / `options.streamFirstEventMs` 覆盖，毫秒；acquire 后才 arm）；非流式 120s 响应头 + 120s 正文；空闲 120s 看门狗；取消/溢出/超时统一分流 499/502/504 |
| 11 | error-first SSE 握手 | `src/relay.mjs:handshake()` | 首帧错误信封→真实状态码；多行 `data` 拼接整体 parse（逐行兜底）；空流/纯注释→502；1MiB carry 溢出→502；透传 pull 驱动背压 + 跨 chunk 晚到错误帧断流报错 |
| 12 | 流式补 usage 与请求透明 | `src/relay.mjs` | `stream:true` 时合并 `stream_options.include_usage:true`（已有 `{}`/`null`/`false`/其它键也合并并保留原键；宿主账本 token 真值），改写后删旧 `content-length/content-encoding`；其余参数（含 `max_tokens`）原样转发 |
| 13 | 200 业务码归一 | `src/errors.mjs:envelopeIsError()` | new-api 200+JSON 错误信封不得当成功正文；字符串成功码放行 |
| 14 | 错误映射 | `src/errors.mjs:asApiError()` | 模型级→404；精确 401→expired；额度→429+failCredit 文案；并发→429 短 rest；真实文案 `Too many requests…` 在 HTTP 429 / 200 信封 / SSE 错误帧统一归 429 `rate_limited` + retry-after；5xx（含 overloaded/限流词）保持 5xx 或 503 `upstream_busy` + kept，文案重建不透传 vendor 限流词 |
| 15 | 限时限量 body | `src/http.mjs` | 错误体/目录/额度共用；成功非流正文上限 8MiB；支持 `signal`：取消立即 cancel reader 并 reject，超时/溢出/取消带标记交调用方分流 |
| 16 | 动态目录 | `src/catalog.mjs` | 成功 TTL 10min / 失败 30s / inflight 去重 / 按 token hash 隔离；只认 `content-type` 含 json 且 `data`/`models` 为显式数组（strict JSON）；权威空集如实返回 `{}`，HTML / 错误信封 / 字段改名 / 截断 JSON 一律走失败 TTL→静态兜底 |
| 17 | 目录解析与执行门禁 | `src/catalog.mjs:parseCatalog()` + `index.mjs` | 原型名 id 拒收；能力位用静态实测表兜底；`free` 只认静态实测表（未知 `-free` 后缀不认定免费）；`freeOnly` 同时过滤展示与执行（付费模型本地 404 零上游） |
| 18 | 额度卡片 | `src/usage.mjs` + `src/redirect.mjs` | `/api/usage/token`：上游 301 尾斜杠到 `/api/usage/token/` 由受控同源重定向跟随（`redirect:"manual"`、https 同源、≤3 跳、跨源/降级拒绝且不外发 Bearer）；无限额度省略 used；有限额度原样上报 used%；`asked/printOnly/force` 真重读 + 代际保护 + 失败节流 + 监听清理；有效期与临期轮换提醒 |
| 19 | 自检与回归 | `scripts/check.mjs` + `tests/*.test.mjs` | Node 24：122 用例 + 199 项 check 全绿；magpie 的 Bun 1.5.0：受影响的 5 个测试文件 98 用例全绿；真实 import 源码，代理环境免疫 |
| 20 | 发布门 | `scripts/verify-release.mjs` | 在线七项断言：干净工作树 / HEAD==tag / 版本一致 / Release 非 draft / 远端 tag / 注册且 on / 装机版本一致；`--offline [repoDir]` 供 CI 离线门使用 |

## 二、协议与端点证据（2026-12-18 活体实测）

| 端点 | 鉴权 | 实测 |
|---|---|---|
| `GET /v1/models` | Bearer sk- | 200；仅返回 key 被授权的模型（`model_limits_enabled`），字段 `id/tags/supported_endpoint_types` |
| `POST /v1/chat/completions` | Bearer sk- | 200；三个 free 模型均 `reasoning_content` / `delta.reasoning`，原生 `tool_calls`（`finish_reason=tool_calls`） |
| `POST /v1/responses` | Bearer sk- | 200；openai-response 协议可用 |
| `GET /api/usage/token` | Bearer sk-（TokenAuthReadOnly） | 2026-12-18 当时无尾斜杠直返 200；2027-01-01 起为 301 → `/api/usage/token/` → 200（插件受控同源跟随）`expires_at / unlimited_quota / total_granted / total_used / model_limits` |
| `GET /v1/dashboard/billing/subscription` | Bearer sk- | 200；`hard_limit_usd / access_until` |
| `GET /api/user/self` | 会话 token（非 sk-） | 401；插件不使用 |

## 三、Key 轮换（用户选定方案）

免费模型 $0，但控制台规则：**超过 30 天 / 永不过期必须 IP 白名单**。因此采用 ≤30 天免白名单 key 轮换：

- 每把 key 在 magpie 里作为独立账号登录（`tokenrouter-relay#<account>`），宿主 `routing=rotate` 在多 key 间轮换；插件不自建 key 池。
- 额度卡片显示 `expires_at` 剩余天数；≤7 天出「轮换提醒」窗口（无「重新登录」字样，避免宿主误标账号失效）。
- 新 key：控制台创建时选 ≤30 天、留空 IP 白名单、勾选三个 free 模型；再用插件的「从本机 magpie 自定义 provider 导入」或粘贴 key 登录。
- 站点官方并发按账户余额分档（>$0~$10 → 5；$10–30 → 10；…）；插件默认 5 并允许 `options.maxConcurrency` 覆盖。

## 四、能力边界

- 默认 `freeOnly:true`：只暴露且只放行实测免费的模型（展示过滤 + 执行门禁双保险，付费/未授权模型本地 404 零上游）；`freeOnly:false` 可展示并放行该 key 授权的全部模型（付费模型价格未知，不编造 rate/cost；目录拉取失败时无法确认授权，放行交上游自判）。
- 请求透明：除流式 `include_usage` 注入外不改写用户请求参数（不再抬高 `max_tokens`）。
- 站点 `checkin_enabled:false`：无签到/领取，插件不提供 checkin。
- 上游 `/v1/models` 不返回 context/output：插件省略 `limit`，不凭印象填。
- 不支持 IPv6 白名单；这与插件无关（key 创建规则）。

## 五、开发与发布

```powershell
node --test tests/*.test.mjs
node scripts/check.mjs
# 私有仓：认证 clone + checkout tag SHA + 路径 spec 装机（github: spec 只支持公开仓）
```

装机后必须 `magpie provider on tokenrouter-relay`，再 `magpie provider test tokenrouter-relay` 与网关 SSE 活体验证；最后 `node scripts/verify-release.mjs . <tag> <spec>` 七项门。
