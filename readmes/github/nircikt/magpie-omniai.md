# magpie-omniai

把 [sub.omniai.cc](https://sub.omniai.cc)（**Sub2API** 网关，站点版本 0.2.18）接进 magpie 的 provider 插件：用站点签发的 API Key 反代 `https://sub.omniai.cc/v1`，并补齐额度、自动签到、签到/兑换面板、模型目录与流式协议的完整契约。

当前版本 **0.4.2**：出口地区封锁（`403 region_unavailable`）归 transient failed、不再误判 ineligible 锁死当天签到；面板失败回退读嵌套原因不再「点了没反应」。0.4.1 起 `options.proxy="direct"` 让本插件所有 fetch（含进程内面板/工具）直连，与 provider `proxy=direct` 对齐；不再向 agent 暴露 MCP 工具（不返回 `tool` 钩子），其余能力与 0.3.15 相同。

## 0.4.0 的能力与限制一览

| 能力 | 实际情况 | 限制 |
|---|---|---|
| 聊天协议 | **只走 Responses API**：`POST /v1/responses`（provider 声明 `@ai-sdk/openai`） | 站点已停用 `/v1/chat/completions`（400 `chat_completions_disabled`），`/v1/messages` 该分组 403；换回 chat 兼容族必然全 400 |
| 额度：纯 Key | 支持。`GET /v1/usage` 是**纯 Key 可读**的额度端点：余额、今日用量、`model_stats` 都能读 | 只有 Key 与分组维度，看不到订阅窗口的分组名 |
| 额度：站点账号 | 支持。`/api/v1/subscriptions/progress` 的订阅窗口 + 钱包余额 + Key 额度 | 需要邮箱+密码登录（JWT），纯 Key 登录读不到订阅窗口 |
| 自动签到 | 支持，走 magpie 原生 `auth.checkin` 钩子（`GET /api/checkin/status`、`POST /api/checkin`） | **需要站点账号登录**；纯 Key 登录按契约返回 `ineligible`（不是失败、不清登录态） |
| agent 工具（MCP） | **0.4.0 起移除**：不再返回 `tool` 钩子，magpie 不注册本插件的 MCP server，agent 看不到任何 `omniai_*` 工具 | 需要 agent 调用站点工具的请留在 0.3.15；聊天、额度、签到与面板不受影响 |
| provider 面板（0.3.5） | OmniAI provider 卡片上「每日签到与兑换」入口：签到日历、今日金额/连续天数/本月统计、领取、兑换码兑换与兑换历史 | 仅支持站点账号登录（纯 Key 无签到/兑换身份）；回环服务只做传输壳，业务仍走包内工具（仅面板可达）；`uiPort` 可改默认端口 3500，`ui:false` 可关闭 |
| 流式 | 行状态机同时认 **CRLF / CR / LF**，错误帧走错误通道，不阻塞首字 | 站点事件是 Responses 风格（`response.created` / `response.output_text.delta` / `response.completed`） |
| 模型目录 | `GET /v1/models` 动态拉取，按 Key 隔离缓存，失败保留 **last-good** 目录 | 未登录 0 个模型（站点不提供匿名目录），插件不编造 id；网关不给上下文长度，插件不伪造 `limit.context` |

> 上表只写 0.2.0 源码里确有实现、且被 `npm run check` 逐项断言的东西（缺文件/缺钩子会直接让自检失败）。没列出来的站点功能视为未覆盖，不当作已实现。

## 站点事实（实测 + 源码核对）

| 项 | 事实 |
|---|---|
| 网关 | `https://sub.omniai.cc/v1`，**只走 Responses**：`/v1/models`、`/v1/responses`；`/v1/chat/completions` 已停用，`/v1/messages` 该分组 403 |
| 鉴权 | `Authorization: Bearer sk-…`（站点默认 `sk-` + 64 hex；自定义 Key 要求 ≥16 位，插件按 ≥8 字符放行，兼容代理改写） |
| 用户面 API | `https://sub.omniai.cc/api/v1`，JWT + 信封 `{code:0,message,data}` |
| Key 额度 | `GET /v1/usage`（Bearer Key，无需 JWT） |
| 签到 | `GET /api/checkin/status`、`POST /api/checkin`（JWT） |
| 订阅窗口 | `/api/v1/subscriptions/progress`（`limit_usd/used_usd/percentage/resets_at`） |
| 注册 | 必须邀请码（`settings/public`: `invitation_code_enabled=true`），无验证码 |
| 模型广场 | 关闭（`model_plaza_enabled=false`）；`/v1/models` 必须带 Key 才可读，且按分组过滤 |
| 错误 | 网关 OpenAI 信封；HTTP 200 的 SSE 也可能带 `event: error` / `event: response.failed` |

## 安装（顺序不能反）

```powershell
magpie plugin add github:nircikt/magpie-omniai#<sha>
magpie plugin login omniai          # 先登录（API Key 或站点账号）
magpie provider on omniai           # 登录后才会出现这个 provider
```

> 登录之前 `magpie provider on omniai` 会报 `no provider "omniai"`——宿主只列出「有账号」的 provider（`magpie providers` 同此口径），而 `magpie plugin list` 里卡片与 `not signed in` 已经在了。**先登录，再开 provider。**
>
> 历史坑：若该 provider id 曾被删过，`~/.config/magpie/providers.json` 的 `deleted[]` 会留墓碑（`{"id":"omniai",...}`），此后即使插件装好也不再显示。删掉那条墓碑即可（改前先备份）。本地开发目录同样：`magpie plugin add D:\...\magpie-omniai`。

## 登录

三种方式，任选一种：

1. **API Key（sk-…）** —— 粘贴站点「API Keys」页创建的 Key。聊天 + 纯 Key 额度（`/v1/usage`）可用；订阅窗口与自动签到不可用（没有 JWT）。
2. **站点账号登录（邮箱 + 密码）** —— 插件调用 `/api/v1/auth/login`，自动取用现有 active Key（没有就按首个可用分组创建一个），同时持有 JWT：可用于订阅窗口、自动签到与签到/兑换面板。
   - 账号启用 TOTP 2FA 时，请改用方式 1。
   - 密码只在登录请求里使用，不落盘；落盘的是 Key + JWT refresh_token。
   - 读 Key 列表失败时**绝不新建 Key**（`POST /keys` 不幂等），同一邮箱的登录用账号锁串行化。
3. **导入浏览器站点登录（签到 / 兑换）** —— 已在 Chrome / Edge 登录站点后，选择此登录方式；插件只读该站点 Local Storage 的会话，验证 `/auth/me` 与现有 Key 归属一致才采纳，保留原 Key。没有可用会话时明确失败，不创建 Key、不自动换账号。调度器不会偷偷读浏览器，只有显式登录才导入。

## 额度卡片

三条来源合并成 magpie 窗口：

- **纯 Key**：`GET /v1/usage` → `mode=unrestricted` 的钱包/订阅余额，或 `mode=quota_limited` 的 `quota`、`rate_limits`（只在 `limit>0` 时产 used 百分比，`reset_at` → `resetsAt`，`expires_at` → `aside`）。缓存与并发去重都按 **Key 哈希** 做（Key 原文不进缓存键、不进日志）；同一账号的并发读取共用一次上游请求（inflight 去重），发起方 abort 会真的 abort 上游。403 无分组权限时静默空数组，不标账号过期。
- **站点账号**：`/api/v1/subscriptions/progress` 的日/周/月窗口（`used` = `percentage` 百分比数值、`display` = `$已用 / $上限 · 剩余 $x`、`resetsAt` = 站点 `resets_at`），加钱包余额窗口。
- **Key 额度**：登录时记录 Key 的 `quota/quota_used`，按比例显示。

只读缓存：成功 60 秒、失败 5 秒；宿主显式 `asked` 时用 **2 秒短 TTL 刷新**（不是完全绕过缓存）；上游挂死 15 秒超时并 abort，不会把宿主查询卡住。

## 自动签到

`auth.checkin` 钩子由 magpie 原生调度；插件另提供可选的 10 分钟巡检。默认关闭，在 Plugin options 中显式开启：

```powershell
magpie plugin options magpie-omniai '{"autoCheckin":true}'
```

关闭用 `magpie plugin options magpie-omniai '{"autoCheckin":false}'`。这是 JSON 选项值，不是 schema；设置前保留其他已有选项，避免整份覆盖。

- 巡检间隔 10 分钟，失败退避 30 分钟；按站点北京时间日界与 `next_reset_at` 判断下次资格。
- 同日账本 + 跨进程锁防止重复提交；只有明确 `pending` 才 POST，状态不明不猜、不重发写请求。
- **只在 magpie 常驻进程运行期间有效**；magpie 关闭时不签到，也不是 Windows 系统计划任务。短命 CLI 进程通过持久账本/锁避免重复提交，不能代替常驻调度。
- 多账号必须精确选择账号；无明确选择时停止，不按“最近保存”自动换号。可用 `checkinAccount:"omniai#槽位"` 固定自动签到账号；面板请求用 `account` 参数，宿主有明确账号上下文时沿用该槽位。
- 宿主可能为浏览器 OAuth 导入新增槽位，同时保留原纯 Key 槽；从 `magpie plugin list --json` 的账号记录确认槽位，然后设置 `{"autoCheckin":true,"checkinAccount":"omniai#槽位"}`。面板里的兑换同样用这个 `account`。
- 签到、面板、额度与宿主续期共享 refresh 协调。轮换先保存插件自持会话副本，再尝试宿主写回；副本按账号/Key/登录代际绑定，宿主写回失败如实标记 `degraded`。API Key 始终保留。

- 站点账号登录：`GET /api/checkin/status` 判断今天是否已签，未签则 `POST /api/checkin`；站点信封用数字 `code`，`claimCheckin`/`checkinStatus` 来自 `src/checkin.mjs`，结果如实上报（`claimed/done/ineligible/inactive/failed`）。状态接口只能**否决**（无权限 `ineligible`、未开启 `inactive`、已签 `done`），只有明确 `checked_in:false` 或 `can_checkin:true` 才 `pending`；空 `{}`/资格字段缺失返回 `failed`，不自动领取。金额用严格数值读取，缺值不谎称领取成功。
- 纯 Key 登录：返回 **`ineligible`**（没有 JWT，站点不允许 Key 签到），不是 `failed`，也不清登录态。
- 取消（宿主 abort）与 429/5xx 分开处理：取消不会被伪装成「已签到」，失败保留 `kept` 让宿主退避，不会静默吞掉奖励。

## 模型目录

- 未登录时 provider 卡片显示 **0 个模型**：站点不提供匿名模型目录（`/v1/models` 与 `/groups/available` 都是 401），本插件**不编造模型 id**。
- 登录后由 `GET /v1/models` 动态拉取（按 Key 的分组过滤），10 分钟缓存、失败 30 秒退避、按 Key 隔离。
- **last-good**：目录拉取失败时保留上一次成功的目录，不清空、不让卡片瞬间变 0 个模型。
- 网关不返回上下文长度与模态，插件不伪造 `limit.context`；能力位按模型家族推断（`gpt-6` / `gpt-6.1` / `gpt-5.x` 家族 = 多模态 + 推理 + 工具，其余保守给纯文本）。

## 包内工具（0.4.0 起仅面板可用）

0.4.0 不再返回 `tool` 钩子：magpie 不会为本插件注册 MCP server，agent 调不到任何 `omniai_*` 工具。工具实现仍在同一个包里，只服务于 provider 卡片面板（签到/兑换）与离线测试。

| 工具 | 读/写 | 覆盖 | 面板入口 |
|---|---|---|---|
| `omniai_checkin_status` | 只读 | 今日签到状态（可查指定月份） | 有 |
| `omniai_checkin` | 写 | 执行签到（结果如实回报，已签不重领） | 有 |
| `omniai_redeem` | 写 | 兑换兑换码（`confirm:true`，只 POST 一次） | 有 |
| `omniai_redeem_history` | 只读 | 兑换记录分页，用于核对歧义提交是否已入账 | 有 |
| `omniai_usage` | 只读 | Key 级 `/v1/usage`；有 JWT 时再补余额与订阅进度 | 无 |
| `omniai_models` | 只读 | `/v1/models` 目录（`force` 可强刷） | 无 |
| `omniai_announcements` | 只读 | 站点公告 | 无 |
| `omniai_points_summary` | 只读 | 推荐/积分汇总（`/api/referrals/summary`） | 无 |
| `omniai_key_list` | 只读 | 站点账号的 Key 列表（状态/分组/额度；不输出完整明文） | 无 |
| `omniai_key_update` | 写 | 改 Key 名称/分组（需确认） | 无 |

- 面板只调用前四个；其余实现仍随包发布并有测试覆盖，但没有任何 agent 入口。
- 写操作带 `needConfirm`，兑换还要求参数 `confirm:true`；目标不唯一时返回 `ambiguous`，绝不猜。
- 兑换码原样保留大小写，只提交一次。超时/断连表示**结果未知**，不自动重发 POST；用兑换历史核对是否已入账。成功后重新读取最新余额与并发数；补充读取失败用 `degraded` 如实说明，不撤销已成功的兑换。
- 纯 Key 登录时，签到钩子返回 `ineligible`，面板的签到/兑换不可用（没有 JWT）。
- 站点关闭的功能（模型广场等）面板不提供入口，也不返回假数据。

## 流式与协议

- **分帧**：SSE 行状态机同时接受 `\r\n`、`\r`、`\n`（CRLF 慢流、CRLF 错误帧都按同一套规则处理），跨 chunk 的半个帧由 carry 缓冲补齐（带 1 MiB 护栏，超限按错误退出）。
- **错误优先**：HTTP 200 但首帧是 `event: error` 或 `event: response.failed` 时，归一成真实状态码（429/402/…）+ `Retry-After`，绝不把错误当正文吐给用户。
- **不阻塞**：流式请求拿到上游响应即返回，流内错误用 `controller.error()` 结束，不为了侦察首帧把整个流卡住。
- **取消穿透**：宿主 abort 会取消上游 reader；连接失败 503 `kept` 且 POST 单次不重试。
- 压缩头重包：删 `content-encoding` / `content-length`，避免宿主收到二次压缩的乱流。

## 错误映射（决定 magpie 换号还是搁置模型）

| 上游 | 插件输出 | 说明 |
|---|---|---|
| 401 `API_KEY_REQUIRED/INVALID_API_KEY/API_KEY_DISABLED/USER_*` | 401 + `X-Magpie-Sign-In: expired` | Key 就是登录态，需重新登录 |
| 403 `ACCESS_DENIED/GROUP_*/SUBSCRIPTION_*/API_KEY_EXPIRED` | 403 + `kept` | Key/分组状态错误，不标账号过期 |
| 403 `INSUFFICIENT_BALANCE`、`SUBSCRIPTION_INVALID` | 429 + `Retry-After` | 额度问题，让宿主换号/退避 |
| 429 全部码 | 429 + `Retry-After`（缺失回退 60s，封顶 60s） | 限流/额度/并发 |
| 503 `API_KEY_AUTH_OVERLOADED/billing_service_error` | 503 + `kept` | 瞬时降级 |
| 404 `model_not_found` | 404 | 只搁置该模型 |
| 200 + SSE `event: error` / `response.failed` | 对应状态码 | 首帧侦察，绝不把错误当正文 |

错误体读取有大小/时间上限，响应头按白名单透传，`set-cookie` 一律剔除（不把站点会话 cookie 泄给宿主或日志）。

## 已知边界

- 站点注册需要邀请码；没有账号时只能用「API Key」方式，额度只有 `/v1/usage` 的 Key 维度，签到 `ineligible`。
- Key 的并发上限由站点分组决定，插件 `maxConcurrency=2`。
- 上下文长度未知：magpie 不提前压缩，超长请求由站点返回 400。
- `/v1/models` 只在该 Key 的分组内可见；换 Key/换组后目录会变化（缓存期内可能仍是旧目录）。
- 币种按站点 `$` 展示，不做汇率换算。
- HTTP 200 非 SSE 正文会先探测最多 256KiB、总预算默认 5 秒，识别完整的 JSON 错误信封；超过探测大小或时间后保留原始响应，正文继续完整转发。该边界之外的业务错误可能仍表现为 HTTP 200。`OMNIAI_ERROR_BODY_MS=0` 关闭探测时间上限，体积上限仍生效。

## 验证

```powershell
npm test                            # 全部离线测试（stub fetch，零联网）
npm run check                       # 契约/编码/运行时行为自检；条目数由本次运行动态统计
node scripts/verify-release.mjs .    # 发布门：工作区干净、tag==HEAD、版本一致、Release 已发布、装机与 provider on
```

- `npm test` 用 `node --test tests/*.test.mjs` 做 glob 发现，新增测试文件自动纳入，不在脚本里列文件名。
- `npm run check` 会断言：版本 = `package.json`、打包清单只含运行所需文件、README 不含过时说法、provider 声明 `@ai-sdk/openai`、**不返回 `tool` 钩子（MCP 已移除）**且 `auth.checkin` 钩子存在、面板内部工具表可执行、`src/usage-key.mjs` 与 checkin 模块存在、CRLF 测试存在、CI 工作流存在。
- `verify-release.mjs` 的 tag 可省略，缺省从 `package.json` 的 version 推导成 `v<version>`；tag 与版本不一致直接判失败。
- 装机后真机复核（需登录）：`magpie provider test omniai`、经网关发一条普通对话与一条流式对话、看额度卡片是否读到 `/v1/usage`、看 `auth.checkin` 结果（站点账号 vs 纯 Key 的 `ineligible`）。

## 开发与 CI

`main` 分支与 PR 都由 GitHub Actions 跑（`.github/workflows/ci.yml`）：**Windows runner + Node 22 / 24 矩阵**，先 `npm test` 再 `npm run check`，控制台与文件输出统一 UTF-8（`chcp 65001` + `PYTHONUTF8`/`PYTHONIOENCODING`），避免中文断言消息在 cp936 控制台变成乱码。

不发布 npm：安装一律 `github:nircikt/magpie-omniai#<sha>` 或本地路径。
