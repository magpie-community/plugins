# magpie-perchai

Perch AI（`https://chat.perchai.app/`）的 magpie / OpenCode 供应商插件：把 magpie 的 Chat Completions 请求反代到 Perch 的 `POST /api/perch-terminal/model-call`，再把 Perch 的 SSE 事件流翻译成标准 Chat Completions 流，因此任何 agent 都能用 `perchai/<模型>`。

## 上游协议（实测）

| 用途 | 端点 | 说明 |
| --- | --- | --- |
| 模型调用 | `POST /api/perch-terminal/model-call` | body 必须是 `{ request: {...}, lane: "chat" }`；SSE 事件：`answer_delta`、`reasoning_delta`、`tool_call_delta`、`tool_use_end`、`done`（还有 `stream_restart` / `continuation_seam` / `retrying`，本插件忽略为控制帧） |
| 模型目录 | `GET /api/perchai/models` | 已登录可用，插件用它做动态目录 |
| 账号与额度 | `GET /api/perchai/account` | `session` / `profile` / `usageMeter` / `creditBalancePt` / `tierSelectionRequired` |
| 登录态 | Cookie（网页）或 `Authorization: Bearer <token>`（CLI） | 两种都支持 |

未登录时 `GET /api/perchai/account` 返回 `401 {"ok":false,"error":"not_authenticated"}`；`POST /api/perch-terminal/model-call` 用扁平 body 回 `400 {"error":"Missing messages."}`，用 `{request:{...}}` 才进入鉴权、回 `401 {"ok":false,"error":"Unauthorized","errorCode":"not_authenticated"}`。**成功响应是 SSE，错误响应是普通 JSON**——两者都要处理（0.1.0 只处理了前者）。

## 安装

从 GitHub 安装：

```powershell
magpie plugin add github:nircikt/magpie-perchai
magpie plugin login perchai
magpie provider on perchai
magpie provider test perchai
```

本地开发就地加载（不安装、每次命令重读当前内容）：

```powershell
magpie plugin add "<你的本地仓库绝对路径>"
magpie provider on perchai
```

登录时按提示选一种（前三种不用手粘凭据）：

1. **浏览器登录（打开独立窗口）** —— 默认推荐。隔离 Chromium（一次性 profile，不碰日常浏览器），你在窗口里登录，插件通过 CDP 读会话 Cookie 并用 `/api/perchai/account` 实测校验，成功后自动关窗并清理临时 profile。
2. **从本机浏览器导入** —— 日常 Chrome / Edge 已登录过就直接解 Cookie 库（DPAPI + AES-256-GCM）。**Chrome 127+ 的 v20 App-Bound Encryption 解不出来**，会给出明确提示。
3. **从 Perch 软件导入** —— 读本机 Perch 客户端 / CLI 的进程内存与配置目录（每个 PID 只扫一次）。
4. **手动粘贴 Cookie / Token** —— 远程 / 无浏览器环境的兜底。

> 会话过期后重登即可。Perch 没有公开的 refresh 端点（`/auth/v1/token` 在本站 404），插件**不伪造**续期协议；需要「自动从本机浏览器重新导入」可开 `autoRelogin`。

## 模型

`<key>` 即 `perchai/<key>`，`free: true` 的条目带 `[free]` 标记（Starter 档可用、不占付费额度）。

插件同时维护两层来源：

1. **动态目录**（优先）：登录后拉 `GET /api/perchai/models`，10 分钟缓存、失败 30 秒后重试；新上架的模型会自动出现。
2. **静态兜底表**：23 条，来自站点前端 bundle 的 `FREE_MANUAL_MODEL_NAME_TO_OPTION_ID`（模块 515949）与 `starter_model_blocked` 白名单（模块 895505）。

免费档（Starter/Roost）：`auto`（Roost 自动路由）、`deepseek-v4.1-flash`、`glm-5.3-flash`、`ernie-5.5-flash`、`qwen3.8-flash`、`kimi-k2.5`、`minimax-m2`。

付费档：`gpt-5.5` / `gpt-5.4` / `gpt-5.4-mini`、`claude-sonnet-5.5` / `claude-opus-5.5` / `claude-haiku-5.5`、`gemini-4-argon/carbon/hydrogen/neon` / `gemini-3.8-flash`、`deepseek-v4.1-flash-1017`、`glm-5.3`、`kimi-k3`、`grok-4.6`、`promo-deepseek`。

> ⚠ 套餐不含某模型时 Perch 回 `403 plan_model_blocked / starter_model_blocked`，插件把它映射成**模型级 404 + kept**（只搁置该模型，不会把账号标成登录失效）。
> ⚠ 新免费账号 `tierSelectionRequired: true` 时所有 chat 调用都会被拦：先在网页上点一次「选择 Starter 套餐」（免费），`planCode` 变化后免费档才可用。额度卡片会显示「未选套餐」。

## 可选配置

`magpie plugin options <完整 spec> '<json>'`（注意：参数要用 `plugins.json` 里的完整 spec，短名 `perchai` 不保证能命中）：

```json
{
  "baseUrl": "https://chat.perchai.app",
  "locale": "zh-CN",
  "lane": "chat",
  "clientSurface": "cli",
  "manualMonthlyPt": 75000,
  "idleMs": 90000,
  "maxConcurrency": 1,
  "autoRelogin": false,
  "catalogTtlMs": 600000,
  "extraHeaders": { "x-custom": "value" },
  "extraBody": {}
}
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `baseUrl` | `https://chat.perchai.app` | 自建 / 镜像地址 |
| `locale` | 不发送 | 发送 `x-perch-locale` |
| `lane` / `clientSurface` | `chat` / `cli` | Perch 请求标记 |
| `manualMonthlyPt` | 不设 | 手工月额度上限（站点不报上限时用来算百分比） |
| `idleMs` | 90000 | 流式空闲看门狗；首字节后无数据即视为超时 |
| `maxConcurrency` | 1 | 每账号并发（宿主允许 1–1000；上游稳定后可调大） |
| `autoRelogin` | false | 开启后从本机浏览器/客户端自动重新导入会话（无公开 refresh 端点，只能这样续） |
| `catalogTtlMs` | 600000 | 动态目录成功缓存时长 |
| `extraHeaders` / `extraBody` | 空 | 追加请求头 / model-call body |

**没有** `retries` 选项：生成请求不自动重发（重发 = 同一轮对话可能被计费两次）。

## 行为细节

- **流式**：`answer_delta` → `delta.content`，`reasoning_delta` → `delta.reasoning_content`，`tool_call_delta` / `tool_use_end` → `delta.tool_calls`（`choices[].index` 恒 0，工具槽位在 `tool_calls[].index`），`done` → `finish_reason` + **usage 帧** + `[DONE]`。
- **非流式**：把 SSE 折叠成一个 `chat.completion`（带 usage）；上游若直接回 JSON 也能翻译。
- **错误分层**：401（精确鉴权码）→ `X-Magpie-Sign-In: expired`；403 套餐不足 → 模型级 404 + `kept`；额度耗尽 → 429 + 欠费词；限流 → 429 + `retry-after`（头与 body 都给）；5xx / 网络死 → 503 + `kept`；取消 → 499。
- **空答案闸**：上游没有正文/思考/工具产出 → 502 `empty_answer`，绝不返回 `200 + content:null`。
- **额度卡片**：`used` 是 0–100 百分比；厂商没报用量就省略（宿主转 null，不参与路由），**绝不填 0**；金额放 `amount/limit/unit`。
- **工具**：`perchai_account`（套餐、额度百分比、积分、`tierSelectionRequired`）、`perchai_models`（目录 + 免费档 + 上游 optionId），凭据复用本插件登录态，只读。
- **卡片动作**（宿主 `magpie.cardActions` 支持时）：`recheck` 重新读账号、`models` 强制刷新目录。

## 验证

```powershell
node --check index.mjs
node scripts/check.mjs                                  # 自检门：manifest / 契约形状 / 编码纪律
node --test unit.test.mjs protocol.test.mjs integration.test.mjs login.test.mjs selfcheck.test.mjs
node --test browser-login.e2e.test.mjs                  # 真实浏览器（会短暂开一个隔离窗口）
node scripts/verify-release.mjs --offline .             # 离线发布门：入口/钩子/工具形状
```

当前结果：**62 项单元/契约测试 + 2 项 e2e 全绿，`check` 652 项断言 0 fail，离线发布门全过**。

## 0.2.1 修复与边界

- 传输层：`loader.fetch` 最外层兜底；连接重置→502、取消→499；非流式成功正文限额 32 MiB，长回答不再截断。
- 协议层：SSE 按 content-type + 正文首行双判；`event:` 名参与类型归一；`stream` 缺省按非流式；reasoning-only 不算空答案。
- 额度：滚动窗口支持 `*Usd` / `*Pt` 与直接百分比；缺侧省略，不编造 0。
- 模型/目录：动态目录优先于静态表且贯通请求层（optionId 漂移直接生效）；`api.url` 跟随 `baseUrl`；目录读取限 4 MiB、显式 key 防串名、异常小 context 不覆盖。
- 额度：统一 clamp 0–100、按完整度择优、不猜 USD→PT 汇率、秒级 reset 转毫秒。
- 缓存：账号/目录缓存按实例隔离，键含鉴权模式 + SHA-256，单飞不互相清任务。

未验证项（无账号，需要真实抓包）：`stream_restart` 的真实重发语义、工具调用完整闭环、`auto` 档工具位、逐模型 `context`/`reasoning` 实测。详见 [KNOWN_ISSUES.md](KNOWN_ISSUES.md)。

### 自检记录

- 2026-12-05：登录「点了没反应 / 读不到登录态」根因（提前成功抓到 CSRF、把 Chrome 启动器退出当关窗）。
- 2026-12-13：全面自检（0.1.0 → 0.2.0），协议/额度/错误分层/登录收尾共 24 项发现，修复明细见 [CHANGELOG.md](CHANGELOG.md)。
