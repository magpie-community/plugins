# magpie-loomy-desktop

[![CI](https://github.com/ki11a-Conton/magpie-loomy-desktop/actions/workflows/ci.yml/badge.svg)](https://github.com/ki11a-Conton/magpie-loomy-desktop/actions/workflows/ci.yml)

**Loomy Agent（讯飞 Loomy 桌面端 2.0.2）的 magpie / OpenCode 供应商插件**，provider id：`loomy-desktop`。

把 Loomy 的官方模型（对话 / 图片 / 视频）通过 magpie 反代出来，同时提供：浏览器登录捕捉登录态、每日 / 永久 / 总积分显示、
每日自动与手动签到、设备证据（腾讯图灵盾）采集、请求头与请求体对齐、提示词清洗、自适应限流与请求体上限处理。

> **非官方项目**：与讯飞 / Loomy 官方无关，未经官方授权或认可。协议来自对 Loomy 桌面端 2.0.2 的逆向与真实账号黑盒验证。
> 使用第三方代理/逆向客户端可能违反服务条款并带来账号风险；是否使用、如何使用由你自行判断并承担风险。本项目按 MIT 许可提供，不附带任何担保。
> 请勿用于批量注册、绕过配额、规避风控或任何滥用行为；建议只在你自己的账号、正常使用强度下使用。

English summary: an unofficial magpie/OpenCode provider plugin for iFlytek Loomy desktop (2.0.2). It captures browser login state,
proxies Loomy's chat/image/video models, shows daily/permanent/total points, handles daily & manual check-in, and reproduces the desktop
client's request headers/body plus prompt cleaning and adaptive rate-limit handling. Use at your own risk; not affiliated with iFlytek/Loomy.

## 功能

- **全部官方模型**：对话（含推理档位）、图片生成、视频生成；目录动态从 Loomy 拉取，随账号/上游变化。
- **登录（三选一）**：浏览器登录自动捕捉登录态 / 粘贴登录令牌（`loomy-desktop://auth/callback?...`） / 粘贴 `loomy_web_session` Cookie。
- **积分展示**：每日积分、永久积分、全部总积分（magpie 账号卡片、`magpie quota`、用量页）。
- **签到**：magpie 每个北京日自动签到（`auth.checkin`）+ 账号卡片「立即签到」；需要时打开本地极验 Geetest v4 验证页。
- **反风控**：按真实桌面端抓包对齐请求头/请求体；设备证据（`X-Loomy-Device-Token` + `X-Loomy-Risk-Authorized`）；model-session 自动续期；自适应限流；请求体 3 MiB 上限处理。
- **提示词清洗**：系统消息中的第三方编码代理身份句中性化、残留品牌名清理、零宽/控制字符清理、chat body 字段白名单、空 tools 删除；用户正文与工具调用不改写。

## 环境要求

- magpie（开发与验证使用 0.1.6652，2026-12-21；Windows 上验证；Bun 由 magpie 自带）。
- 如需「浏览器登录」或设备证据采集：本机需有 Chrome 或 Edge（可用 `LOOMY_DESKTOP_BROWSER` 指定）。
- 需要能访问 `https://loomy.xunfei.cn` 与 `https://loomyad.xunfei.cn`。

## 安装

### 方式 1：直接从 GitHub 安装（推荐）

```powershell
magpie plugin add github:ki11a-Conton/magpie-loomy-desktop
```

magpie 会从仓库当前代码加载插件（`package.json`、`index.mjs`、`src/` 都在仓库根目录，无需构建）。

### 方式 2：下载 Release 压缩包

从 [Releases](https://github.com/ki11a-Conton/magpie-loomy-desktop/releases) 下载 `magpie-loomy-desktop-v<版本>.zip`，解压后：

```powershell
magpie plugin add .\magpie-loomy-desktop
```

本插件**没有发布到 npm**；`magpie://plugin?name=...` 链接不适用。安装后 `magpie plugin` 应能看到 `Loomy Agent`（`loomy-desktop`）。
如果之前装过同 provider id 的其它版本，先 `magpie plugin remove loomy-desktop` 再装。

## 登录（三选一）

都走 Loomy 官方桌面授权页：`https://loomy.xunfei.cn/auth/desktop/authorize?...`（手机短信验证码 / 微信扫码；登录自动注册）。
三种方式等价，最终都得到 `loomy_web_session` Cookie，再换取 `model-session`。

### A. 浏览器登录（自动捕捉登录态）

1. magpie → Loomy Agent → 登录 → **「Loomy 浏览器登录（自动捕捉登录态）」**。
2. 插件用本机 Chrome/Edge 打开一个专用窗口（独立 profile：`~/.config/magpie/loomy-desktop/browser-profile`）。
3. 在窗口里完成 Loomy 登录；插件自动读取 `loomy_web_session` → `auth/me` → `auth/model-session`，无需手动复制。
4. 同时会在默认浏览器打开本地状态页显示进度，成功后自动结束。

需要本机有 Chrome/Edge；授权页可能自动跳转 `loomy-desktop://auth/callback`（可能把 Loomy 客户端拉起一次，不影响已写入的 Cookie）；登录窗口 10 分钟内有效。

### B. 登录令牌粘贴（回调链接）

1. 选 **「Loomy 登录令牌粘贴（回调链接）」**，打开给出的授权页并登录。
2. 登录成功后复制页面 / 地址栏中的 `loomy-desktop://auth/callback?code=…&request_id=…&state=…` 链接，粘贴进 magpie。
3. 插件校验后调 `POST /api/auth/desktop/token` 换取会话，保存 `Set-Cookie` 里的 `loomy_web_session`。

> 如果浏览器自动拉起 Loomy 客户端并消耗了回调 code，粘贴会失败——改用方式 A 或 C。

### C. 粘贴网页 Cookie（`loomy_web_session`）

1. 在已登录 `https://loomy.xunfei.cn` 的浏览器里：开发者工具 → Application/存储 → Cookies → 复制 `loomy_web_session` 的值。
2. 在 magpie 里选 **「Loomy 网页 Cookie 粘贴（loomy_web_session）」**，粘贴并确认。
3. 插件校验 `/api/workspace/auth/me` 并调 `/api/workspace/auth/model-session` 换取模型会话。

### 登录信息存在哪

- 保存在 magpie 自己的账号库（`plugin-auth.json`），与其它供应商账号同一机制；字段包括 `access`（模型 session）、`cookie`（`loomy_web_session`）、`userId`、`phone`、`deviceId`。
- 浏览器 profile 与设备证据缓存（`device-evidence.json`）默认在 `~/.config/magpie/loomy-desktop/`。
- 插件不向第三方发送你的登录态；所有请求只发往 Loomy 官方域名。
- 插件不会自动读取 Loomy 桌面端已登录的 Cookie；要复用桌面端登录态，请用方式 C（手动粘贴 Cookie）或重新登录一次。

## 模型

登录后 `provider.models` 按顺序拉取：

1. `GET https://loomyad.xunfei.cn/api/v1/models`（`token` + `Authorization: Bearer` 双头，OpenAI 风格）
2. `GET https://loomyad.xunfei.cn/api/v1/desktop/models`（Bearer）
3. 都失败：保留 magpie 已有列表（首次为内置 8 个兜底 chat 模型）

2026-12-21 真实账号目录（12 个，仅供参考，实际以你的账号拉取为准）：

| 类型 | 模型 |
|---|---|
| chat | `spark-x2.6`、`deepseek-v4.1-flash-1214`、`Hy4-Flash`、`GLM-5.3-Flash`、`qwen3.8-flash`、`auto` |
| image | `doubao-seedream-5.5`、`Hy-Image-3.5-preview`、`doubao-seedream-5-lite` |
| video | `seedance-2-0-fast`、`seedance-2-0`、`seedance-2-5` |

- 类型以目录里的 `capabilities.output_modalities` 为准：含 `text` → chat、含 `image` → image、含 `video` → video（线上有些视频模型的 `type` 写成 `chat`，不能只看 `type`）。
- 推理档位（`variants`）按 `capabilities.reasoning` / `reasoning_efforts` 生成；`capabilities.reasoning === false` 的模型不挂档位。
- 端点映射：chat → `POST /api/v1/chat/completions`（SSE 透传，`usage.points_consumed` → `usage.credit`）；图片 → `POST /api/v1/images/generations`；视频 → `POST /api/v1/videos`、`GET /api/v1/videos/{id}`、`GET /api/v1/videos/{id}/content`。
- 图片不支持 `/images/edits`（只转发 JSON `/images/generations`）。
- 目录若出现 `protocol: anthropic` 的模型，本插件仍按 OpenAI chat 兼容路径请求（未做 `/messages` 转译）。

## 积分、签到与设备证据

- **积分**：`GET /api/workspace/auth/points-summary` → 每日积分 / 永久积分 / 全部总积分三个窗口（`balance` + `balanceText`，标「今日已签到 / 今日待签到 / 签到未开放」）；这些窗口 `aside: true`，只展示，不参与 magpie 路由限流。Cookie 失效时回退到网关 `/api/v2/points/records` 的余额（缺签到状态）。
- **每日自动签到**：magpie 每个北京日调用一次 `auth.checkin`；先读摘要，今天已签 → `done`；未签则 `POST /api/workspace/points/daily-check-in`（带风控证据头）；返回 `FREE_REWARD_VERIFICATION_REQUIRED` 时默认自动打开本地 Geetest 验证页（`LOOMY_DESKTOP_AUTO_OPEN_VERIFY=0` 可关闭，改为提示手动点「立即签到」）。
- **手动签到**：账号卡片 / 额度区的「立即签到」按钮；需要极验时：本地页加载 `https://static.geetest.com/v4/gt4.js`、`initGeetest4({product:'bind'})`，用户完成验证后插件调 `POST /api/workspace/points/reward-verification/verify`，再带 `X-Loomy-Reward-Verification` 重放签到。
- **设备证据（腾讯图灵盾）**：`device-evidence` 流程需要用户在打开的浏览器页面点一次「我同意腾讯图灵盾 SDK…」。采集成功后缓存 `X-Loomy-Device-Token` + `X-Loomy-Risk-Authorized: true`（约 28 分钟）；没有证据时聊天请求照常发送，只是不带这两个头（与真实桌面端无证据时一致）。完整说明见 [docs/PROTOCOL.md](docs/PROTOCOL.md)。

## 反风控与协议对齐

请求头/请求体按 Loomy 桌面端 2.0.2 的反编译结果 + **真实桌面端发消息抓包（Electron 主进程 fetch 拦截）** 对齐：

| 项 | 插件发送 |
|---|---|
| 认证 | `Authorization: Bearer <model-session>`（**不**额外发送 `token` 头；`/models` 目录请求仍带 `token` + Bearer） |
| 客户端 | `X-Loomy-Client: loomy-desktop/2.0.2`（真实桌面端带标记值） |
| Kernel | `X-Loomy-Kernel: pi/1.4.0` |
| 请求 ID | `X-Loomy-Request-Id: <uuid>`（同一次逻辑请求的重试复用） |
| 设备 | `X-Loomy-Device-ID`（优先 `model-session.deviceId` → `~/.loomy/device-id` → 按 userId 派生稳定 ID）；设备证据有效时附 `X-Loomy-Device-Token` / `X-Loomy-Risk-Authorized: true` |
| 链路 | `ChatId`（同会话恒定，由 magpie 会话 ID 哈希成 UUID）、`TurnId`、`MsgId`、`traceparent: 00-…-01` |
| 用途头 | `X-Loomy-Request-Purpose` 只用于图片/视频（chat 不带，抓包确认） |
| 请求体 | chat body 白名单；流式默认 `stream_options: {include_usage: true}`、`store: false`；`model: auto` 时自动从消息补 `loomy_auto: {user_text, prev_user_text, attachments}` |

- **traceparent 的 native mark**：真实桌面端的 `traceparent` 末 8 位由 `loomy-native.node` 的 `mark(...)` 生成；该 native 只在 Loomy 自己的 Electron 进程内启用，独立 Node/Bun 下 `hasMark=false`、`mark()` 返回空。插件**不伪造 mark**，发送普通 traceparent（与其它社区实现一致）。
- **设备证据 Token**：真实桌面端带 `X-Loomy-Device-Token: v2:…`；插件只在用户同意设备证据采集后附带，不伪造 `X-Loomy-Risk-Authorized`。
- **会话续期**：`model-session` 临期 / 401 / 业务码 `100002` 时用 Cookie 重新换取；Cookie 失效才报 `signIn: expired`，不误踢账号。
- **自适应限流**（`src/limiter.mjs`）：正常不设速（并发上限 64、起步间隔 0）；遇到 429 或限流信封（HTTP 429、`Retry-After`/`retry-after-ms`、JSON 业务码/文案信号）时：全账号冷却（完整尊重 `Retry-After`，无则指数退避 + 抖动）、并发上限减半、起步间隔加倍、请求排队；连续成功后逐步恢复直到不限速。超过重试/等待预算才返回 429 + `Retry-After`，让 magpie 路由/退避。5xx/408 与网络错误单独有界重试。
- **请求体上限**：单请求约 3 MiB 上限。chat / 图片 body 超过 `3 MiB - 4 KiB` 时主动返回 413（`loomy_body_too_large`）让宿主压缩上下文；接近上限时上游返回的误导性 400（「请求有误，请重试…」）改写为 413；视频请求独立 3 MiB 检查。
- **工作区只读接口**：GET（points-summary 等）429/5xx/网络错误最多重试 2 次；POST 不自动重试，避免重复签到等副作用。
- **提示词清洗**：仅处理系统消息中的第三方编码代理身份句（Claude Code / Codex / OpenAI / Anthropic / Gemini / Copilot / Cursor / Windsurf / OpenCode / Magpie / Marvis / Qoder / Trae 等）→ 中性身份句，并清掉剩余品牌名；所有消息去零宽/控制字符；chat body 只保留白名单字段；空 `tools` 删除；用户正文与工具调用不改写。`LOOMY_DESKTOP_PROMPT_CLEAN=0` 可关闭身份句/品牌名改写（仍保留结构清洗）。

> 与已装的 `magpie-providers-hub` 的 `loomy` 渠道、`@magpie-community/opencode-loomy-auth` 是不同实现：本插件走 Loomy 桌面端授权 + workspace `points-summary` / `daily-check-in` / `device-evidence`，provider id `loomy-desktop` 避免冲突。

## 环境变量

| 变量 | 默认 | 作用 |
|---|---|---|
| `LOOMY_DESKTOP_DATA` | `~/.config/magpie/loomy-desktop` | 浏览器 profile、device-evidence 缓存目录 |
| `LOOMY_DESKTOP_BROWSER` | 自动找 Chrome/Edge | 指定浏览器可执行文件 |
| `LOOMY_DESKTOP_DEBUG` | `1` | `0` 关闭插件日志 |
| `LOOMY_DESKTOP_PROMPT_CLEAN` | `1` | `0` 关闭系统消息身份句/品牌名改写 |
| `LOOMY_DESKTOP_AUTO_EVIDENCE` | `1` | `0` 禁止聊天请求后台自动采集设备证据（签到仍会按需采集） |
| `LOOMY_DESKTOP_AUTO_OPEN_VERIFY` | `1` | `0` 自动签到时不要自动打开 Geetest 验证页（改为提示手动签到） |
| `LOOMY_DESKTOP_EVIDENCE_MANUAL` | `0` | `1` 不启动浏览器，只在日志打印设备证据页链接 |
| `LOOMY_HOME` | `~/.loomy` | 读取官方客户端 `device-id` 的位置 |
| `LOOMY_DESKTOP_MAX_CONCURRENCY` | `64` | 限流器最大并发；平时不生效，只有 429 降速时才会低于它 |
| `LOOMY_DESKTOP_MAX_RATE_RETRIES` | `8` | 单请求最多重试多少次 429/限流信封 |
| `LOOMY_DESKTOP_MAX_OVERLOAD_RETRIES` | `3` | 单请求 5xx/408 过载重试次数 |
| `LOOMY_DESKTOP_MAX_NETWORK_RETRIES` | `2` | 单请求网络错误重试次数 |
| `LOOMY_DESKTOP_MAX_WAIT_MS` | `300000` | 单请求因限流/过载累计等待上限（毫秒） |

## 验证摘要

详见 [docs/VALIDATION.md](docs/VALIDATION.md)。

- `bun test`：**54 pass / 0 fail**（协议、提示词清洗、积分/签到、设备证据、目录归一化、反代、限流/429/请求体上限、抓包对齐）。
- 真实 Loomy 账号（2026-12-21）：登录态 `auth/me`、`model-session`、积分摘要（永久 11555 / 每日约 5000 起）、12 个真实模型目录、真实 chat（`spark-x2.6` 流式、`auto` 非流式）、签到状态 / 幂等签到、设备证据 API 均通过。
- 真实桌面端发消息抓包：按抓到的 chat 请求修正了 `X-Loomy-Client`（marked）、`X-Loomy-Kernel`、`X-Loomy-Request-Id`、去掉 `token` 头与 chat 的 `X-Loomy-Request-Purpose`、请求体补 `stream_options` / `store` / `loomy_auto`，并重新真实复测通过。
- 限流：真实账号 6 并发 / 15 并发小请求均 200（未触顶，阈值未知）；mock 返回 2 次 429 + `Retry-After: 1` 时，经真实 magpie 宿主客户端得到 200（上游 3 次尝试，约 2.2 秒）。
- 模型指纹检测（magpie-fingerprint 0.5.0，外部接口模式指向沙箱网关）：`deepseek-v4.1-flash-1214` 3 轮 5 语种数字挑战 → **Top-1 `deepseek-v4.1-flash-1214`，概率 97.24%**（`match` / `ok`，3 样本全部 accepted；第 2 名 `deepseek-v4-pro` 1.87%）。这是参考库封闭集合统计排序，不是确定性身份证明。

## 已知边界 / 未验证项

- **traceparent 的 native mark** 插件无法生成（native 只在 Loomy Electron 进程内启用）；只发普通 traceparent，不伪造 mark。
- **设备证据** 需要用户在浏览器页点一次「我同意」；完整采集 / 静默续期尚未在真机完成（API 流程已验证到 `requests` / `result: waiting` / `cancel`，同意页文本已确认）。
- **真实 429** 的阈值与形态未触发（≤15 并发未触顶）；自适应逻辑按已知信号实现，并由 mock 429 在宿主级验证。
- **3 MiB 请求体边界** 未用真实账号打点（按社区四账号实测 + 主动 413 处理）。
- **图片 / 视频真实生成** 未调用（避免擅自消耗积分）；请求格式与类型识别由 mock 宿主 + 真实目录验证。
- **未签到当天的真实签到 / 真实极验** 未触发（验证当天已签到）；Geetest 本地页流程由单元测试覆盖。
- **浏览器自动登录（A）/ 令牌粘贴（B）** 的真实交互未完整真机验证；CDP 启动/读 Cookie/setCookie、状态页、回调等待与取消已单独验证。真实账号验证使用方式 C（桌面端登录态 Cookie）。
- **`X-Loomy-Device-Token`** 无法从 `~/.loomy` 读取复用；需要设备证据采集。
- **Anthropic `/messages` 协议转译** 未实现；`/images/edits` 不支持；自动登录使用独立 Chrome profile（不读取日常浏览器 Cookie）。
- **登录态 / Cookie 失效** 需要重新登录；上游接口、模型名称与积分规则可能随时变化，本项目不保证长期可用。
- 长时间 / 高频使用、风险控制长期行为与封号风险无法在单次会话里评估；请自行控制使用强度。

## 开发与测试

```powershell
bun test        # 54 个测试（index.test.mjs + limiter.test.mjs），无需安装依赖
```

目录：

```
index.mjs                 插件入口（config / auth / provider / chat.headers）
src/
  constants.mjs           端点、版本、清单
  errors.mjs              错误响应与信封解析
  limiter.mjs             每账号自适应限流器
  workspace.mjs           工作区 API 客户端 + 桌面登录协议
  login.mjs               浏览器登录流程（自动捕捉 / 令牌粘贴；Cookie 粘贴在 index.mjs）
  browser.mjs             CDP 浏览器控制（Chrome/Edge）
  evidence.mjs            设备证据（风控）采集
  points.mjs              积分窗口、自动/手动签到
  geetest-server.mjs      极验 Geetest 本地验证页
  local-server.mjs        本地 HTTP 小工具
  models.mjs              模型目录拉取与归一化
  prompt-clean.mjs        提示词清洗
  proxy.mjs               chat/images/videos 反代
  session.mjs             账号会话续期/写回
  store.mjs               数据目录、设备 ID、证据缓存
  util.mjs                工具函数
scripts/live-probe.mjs    真机联调脚本（登录 + 目录 + 积分，可选签到/chat）
index.test.mjs / limiter.test.mjs   测试
docs/PROTOCOL.md          协议与实现说明
docs/VALIDATION.md        验证记录与证据摘要
```

- 贡献：见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [SECURITY.md](SECURITY.md)。修 bug 请附复现步骤与日志（**不要贴 Cookie / token / 手机号**）。
- 发布：打 tag `v<version>` 会触发 GitHub Release（校验 tag 与 `package.json` 版本一致、跑测试、打包 zip/tar.gz）。

## 许可

[MIT](LICENSE)。本项目为独立实现，不包含 Loomy 官方代码；"Loomy"、"讯飞" 等名称与商标归其权利人所有。
