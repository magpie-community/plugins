# magpie-loomy-desktop

[![CI](https://github.com/ki11a-Conton/magpie-loomy-desktop/actions/workflows/ci.yml/badge.svg)](https://github.com/ki11a-Conton/magpie-loomy-desktop/actions/workflows/ci.yml)

**Loomy Agent（讯飞 Loomy 桌面端 2.0.2）的 magpie / OpenCode 供应商插件**，provider id：`loomy-desktop`。

把 Loomy 的官方模型（对话 / 图片 / 视频）通过 magpie 反代出来，同时提供：免滑块短信验证码登录（社区同款 HMAC）、每日 / 永久 / 总积分显示、
每日自动与手动签到、设备证据（腾讯图灵盾）采集、请求头与请求体对齐、提示词清洗、自适应限流与请求体上限处理、
**每账号设备/身份伪造（`LOOMY_SPOOF=1`，机器 ID / 设备 ID / UA / 证据浏览器 profile / 证据 token 复用）**、
**免费 0 积分补全通道 `loomy-free`（`/api/v1/free/assistant/completion` 分段续写，402/积分不足自动回退）**、
**积分农场（`loomy-farm` 一键收菜：首登 / 签到 / onboarding / 宠物奖励）**。

> **非官方项目**：与讯飞 / Loomy 官方无关，未经官方授权或认可。协议来自对 Loomy 桌面端 2.0.2 的**针对性协议逆向**（插件所需登录/模型/积分/签到/设备证据链路）+ 真实账号抓包/黑盒验证，**不是**对整个客户端的完全逆向，也不包含服务端风控实现。
> 使用第三方代理/逆向客户端可能违反服务条款并带来账号风险；是否使用、如何使用由你自行判断并承担风险。本项目按 MIT 许可提供，不附带任何担保。
> 请勿用于批量注册、绕过配额、规避风控或任何滥用行为；建议只在你自己的账号、正常使用强度下使用。

English summary: an unofficial magpie/OpenCode provider plugin for iFlytek Loomy desktop (2.0.2). It captures browser login state,
proxies Loomy's chat/image/video models, shows daily/permanent/total points, handles daily & manual check-in, and reproduces the desktop
client's request headers/body plus prompt cleaning and adaptive rate-limit handling. Use at your own risk; not affiliated with iFlytek/Loomy.

## 功能

- **全部官方模型**：对话（含推理档位）、图片生成、视频生成；目录动态从 Loomy 拉取，随账号/上游变化。
- **登录（三选一）**：免滑块短信验证码登录（`account.xfinfr.com`，HMAC-SHA1）/ 粘贴登录令牌（`loomy-desktop://auth/callback?...`） / 粘贴 `loomy_web_session` Cookie。
- **积分展示**：每日积分、永久积分、全部总积分（magpie 账号卡片、`magpie quota`、用量页）。
- **签到**：magpie 每个北京日自动签到（`auth.checkin`）+ 账号卡片「立即签到」；需要时打开本地极验 Geetest v4 验证页。
- **反风控**：按真实桌面端抓包对齐请求头/请求体；设备证据（`X-Loomy-Device-Token` + `X-Loomy-Risk-Authorized`）；model-session 自动续期；自适应限流；请求体 3 MiB 上限处理。
- **提示词清洗**：系统消息中的第三方编码代理身份句中性化、残留品牌名清理、零宽/控制字符清理、chat body 字段白名单、空 tools 删除；用户正文与工具调用不改写。
- **设备/身份伪造（`LOOMY_SPOOF=1`）**：每账号独立持久化伪造身份（随机 MachineGuid → 同算法 `desktop-machine-…`、`desktop-<uuid>` 设备 ID、UA/`X-Loomy-Client`、独立证据浏览器 profile、证据 token 注入/复用）；登录身份槽可采纳为账号身份；账号卡片「轮换设备身份」一键换新（generation+1，旧设备证据失效）。详见 `docs/SPOOF-IDENTITY.md`。
- **免费 0 积分通道 `loomy-free`**：虚拟模型 `/api/v1/free/assistant/completion`，单次 ≤15 completion tokens、`points_consumed=0`，插件分段续写拼接长答案；普通模型遇 402 / `POINTS_*` / 积分不足自动回退（`x-loomy-free-fallback: 1`），`LOOMY_DESKTOP_FREE_ONLY=1` 可全部走免费通道。
- **积分农场**：账号卡片「一键收菜」（`loomy-farm`）与 `LOOMY_DESKTOP_AUTO_FARM=1` 自动收首登 / onboarding / 宠物奖励；奖励路径附设备证据，遇安全验证返回待验证提示。详见 `docs/SPOOF-QUOTA.md` 与 `docs/SPOOF-DELIVERY.md`。

## 环境要求

- magpie（开发与验证使用 0.1.6652，2026-12-21；Windows 上验证；Bun 由 magpie 自带）。
- 如需设备证据采集 / 手动签到极验页：本机需有 Chrome 或 Edge（可用 `LOOMY_DESKTOP_BROWSER` 指定）。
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

- **A. 短信验证码登录（免滑块，推荐）**：直接调 Loomy 账号域 `account.xfinfr.com/login/phone/{sendMsgCode,checkCode}`（社区插件 `@magpie-community/opencode-loomy-auth` 同款、HMAC-SHA1 签名），**不经过带极验滑块的网页授权页**；6 位验证码换 14 天 `model-session`。可同时填 `loomy_web_session`（可选，积分/签到用）。
- **B / C** 走 Loomy 官方桌面授权页：`https://loomy.xunfei.cn/auth/desktop/authorize?...`（手机短信验证码 / 微信扫码；登录自动注册），最终得到 `loomy_web_session` Cookie，再换取 `model-session`。

> 原「浏览器登录（自动捕捉登录态）」已移除（插件窗口里极验滑块无法稳定通过）；改用 A 免滑块短信登录，或 B/C 在你自己的日常浏览器里登录后粘贴。

### A. 短信验证码登录（免滑块，推荐）

1. magpie → Loomy Agent → 登录 → **「Loomy 短信验证码登录（免滑块，推荐）」**。
2. 填手机号（可选同时填 `loomy_web_session`）→ 插件调用 `account.xfinfr.com/login/phone/sendMsgCode` 发码（HMAC-SHA1 九段签名，与社区插件一致）→ 输入收到的 6 位验证码。
3. 插件调 `checkCode` 换取 14 天 `model-session`（`access`）；如同时填了网页会话，则积分/签到也可用。
4. 不打开浏览器、不经过极验滑块。若一直收不到短信，改用下方 B（登录令牌粘贴）或 C（粘贴 Cookie）。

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
- 设备证据缓存（`device-evidence.json`）默认在 `~/.config/magpie/loomy-desktop/`；如曾用过旧版浏览器登录，遗留的 `browser-profile/` 也可一并删除。
- 插件不向第三方发送你的登录态；所有请求只发往 Loomy 官方域名。
- 插件不会自动读取 Loomy 桌面端已登录的 Cookie；要复用桌面端登录态，请用方式 C（手动粘贴 Cookie）或重新登录一次（方式 A 免滑块短信登录）。

## 模型

登录后 `provider.models` 按顺序拉取：

1. `GET https://loomyad.xunfei.cn/api/v1/desktop/models`（`Accept: application/json` + Bearer；与桌面端一致）
2. `GET https://loomyad.xunfei.cn/api/v1/models`（`token` + `Authorization: Bearer` 双头；兼容回退）
3. 都失败：保留 magpie 已有列表（首次为内置 8 个兜底 chat 模型）

2026-12-21 真实账号目录（12 个，仅供参考，实际以你的账号拉取为准）：

| 类型 | 模型 |
|---|---|
| chat | `spark-x2.6`、`deepseek-v4.1-flash-1214`、`Hy4-Flash`、`GLM-5.3-Flash`、`qwen3.8-flash`、`auto` |
| image | `doubao-seedream-5.5`、`Hy-Image-3.5-preview`、`doubao-seedream-5-lite` |
| video | `seedance-2-0-fast`、`seedance-2-0`、`seedance-2-5` |
| free（虚拟） | `loomy-free` —— 免费补全通道（`/api/v1/free/assistant/completion`，0 积分，单次≤15 tokens，分段续写，不支持工具/多模态） |

- `loomy-free` 由插件加在真实目录之后（`withFreeModel`）；线上目录拉取失败时，兜底目录也包含它。普通模型遇 402 / `POINTS_*` / 积分不足会自动回退到免费通道（默认开；`LOOMY_DESKTOP_FREE_FALLBACK=0` 关闭）。
- 免费通道实测：`continue` 每次 15 completion_tokens 上限、`points_consumed:0`；返回字面量 `NO_SUGGESTION` 时停止；分段续写默认 8 段（`LOOMY_FREE_MAX_SEGMENTS`）。

- 类型以目录里的 `capabilities.output_modalities` 为准：含 `text` → chat、含 `image` → image、含 `video` → video（线上有些视频模型的 `type` 写成 `chat`，不能只看 `type`）。真实 `/desktop/models` 行没有 `outputTypes/inputTypes`，按 `capabilities.*_modalities` 回退解析（0.4.0 修复；此前真实 12 个模型会被误归为 chat）。
- 倍率取 `display_multiplier`（名称里的 `(x…)` 兼容），聊天 `token_pricing` 与图片 `image_pricing.points_per_image` 保留到模型条目（`tokenPricing` / `imagePricing`）。
- 推理档位（`variants`）按 `capabilities.reasoning` / `reasoning_efforts` 生成；`capabilities.reasoning === false` 的模型（如 `spark-x2.6`）不挂档位；`function_calling` 决定 `tool_call`。
- 端点映射：chat → `POST /api/v1/chat/completions`（SSE 透传，`usage.points_consumed` → `usage.credit`）；图片生成 → `POST /api/v1/images/generations`（body 归一为 `{model, prompt, n:1, image?}`）；图片改图 → `POST /api/v1/images/edits`（multipart 原样转发，purpose `image_edit`；也支持 JSON 归一）；视频 → `POST /api/v1/videos`、`POST /api/v1/videos/{id}/cancel`、`GET /api/v1/videos/{id}`、`GET /api/v1/videos/{id}/content`。
- 各端点按桌面端 2.0.2 的实际请求族发送不同头：chat 带 Kernel/Request-Id/traceparent/ChatId/TurnId/MsgId/Device-ID；images（含 edits）只带 purpose(`image_generate`/`image_edit`)/Device-ID/证据，不带 Kernel/Request-Id/traceparent；videos 创建不带 purpose（2.0.2 不存在 `video_generate`）/Kernel/Request-Id/traceparent/Device-ID，只带 `Idempotency-Key` + 证据；视频 GET/取消只带 Authorization + Client。
- 图片生成会丢弃 `size`/`quality`/`response_format` 等桌面端不发送的字段；`/images/edits` 的 multipart 字段原样转发（桌面端字段：`model,prompt,n=1,image` 或 `image[]`，无 mask 字段；可含部分模型支持的 `size`/`background`/`output_format`），由上游决定模型是否支持改图（实测仅 `doubao-seedream-5.5` 成功；`Hy-Image-3.5-preview` / `doubao-seedream-5-lite` 返回 400 `model_operation_unsupported`，插件保留上游错误语义）。
- 目录若出现 `protocol: anthropic` 的模型，本插件仍按 OpenAI chat 兼容路径请求（未做 `/messages` 转译）。

## 积分、签到与设备证据

- **积分**：`GET /api/workspace/auth/points-summary` → 每日积分 / 永久积分 / 全部总积分三个窗口（`balance` + `balanceText`，标「今日已签到 / 今日待签到 / 签到未开放」）；这些窗口 `aside: true`，只展示，不参与 magpie 路由限流。Cookie 失效时回退到网关 `/api/v2/points/records` 的余额（缺签到状态）。
- **配额农场（`loomy-farm`）**：`POST points/first-login`、`points/daily-check-in`、`points/activation`、`points/redemption-codes/redeem`、`onboarding/tasks/complete`、`pet-work/rewards`；`src/quotafarm.mjs` 负责编排、幂等、错误分类与配额耗尽检测。账号卡片动作「一键收菜（首登/签到/任务）」；`LOOMY_DESKTOP_AUTO_FARM=1` 时 `auth.checkin` 签到后顺带收首登/onboarding/宠物奖励（签到仍走原 Geetest 流程）。
- **配额实测（2026-12-22）**：签到日期只能是今天（明天/昨天 → 409 `DAILY_CHECK_IN_DATE_CHANGED`；非法日期 400）；今日重放幂等；`points/first-login` 重放返回 `alreadyProcessed:true`；`onboarding/tasks/complete` 重放返回 `alreadyCompleted:true`、未知 key 400。单账号重复领奖不可行；账号配额是账号级，轮换设备身份不会重置。
- **免费通道验证**：`live-proxy-free.mjs`（`LOOMY_SPOOF=1`，走完整 `createModelFetch`）非流式 / 流式 `loomy-free` 均 200，`usage.credit=0`，余额 `permanent 11555 / daily 4656` 不变；对应真机探针脚本位于工作区 `loomy-re/probe/spoof/`（研究记录，未随插件包发布）。
- **每日自动签到**：magpie 每个北京日调用一次 `auth.checkin`；先读摘要，今天已签 → `done`；未签则先走 `headersForGrant`（silent 证据 → 最多等 12s）再 `POST /api/workspace/points/daily-check-in`（带风控证据头）；返回 `FREE_REWARD_VERIFICATION_REQUIRED` 时默认自动打开本地 Geetest 验证页（`LOOMY_DESKTOP_AUTO_OPEN_VERIFY=0` 可关闭，改为提示手动点「立即签到」）。自动签到不自动弹设备证据同意页；需要用户同意时提示手动点「立即签到」。
- **手动签到**：账号卡片 / 额度区的「立即签到」按钮；需要极验时：本地页加载 `https://static.geetest.com/v4/gt4.js`、`initGeetest4({product:'bind'})`，用户完成验证后插件调 `POST /api/workspace/points/reward-verification/verify`，再带 `X-Loomy-Reward-Verification` 重放签到；被要求设备证据同意时打开系统默认浏览器证据页并等待（最多 120s）。
- **设备证据（腾讯图灵盾）**：与桌面端一致，**优先 silent 无头 Chrome 采集**（`requests {silent:true}` → 无头/隐藏 Chromium 加载官方证据页 `openUrl`，不注入 Cookie、不点击任何按钮 → 2s 轮询 `result` → `complete`）；对已同意过的账号实测约 5.6–7.9s 拿到 `X-Loomy-Device-Token` + `X-Loomy-Risk-Authorized: true`（约 28 分钟有效，`lead = min(3min+rand·3min, 剩余寿命/2)`）。只有服务端返回 `403 DEVICE_EVIDENCE_CONSENT_REQUIRED` 时才回退到系统默认浏览器交互式同意（30 分钟冷却）；`headersForGrant`（奖励路径）先缓存、无缓存时触发 silent 并等待 12s；模型请求只对 POST 命中 `MODEL_EVIDENCE_PATHS` 的路径附缓存证据并触发后台 silent 预热。`LOOMY_DESKTOP_EVIDENCE_SILENT=0` 可关闭 silent（回到交互式）；`LOOMY_DESKTOP_AUTO_EVIDENCE=0` 关闭聊天请求的后台 silent 预热（签到仍按需）。完整说明见 [docs/PROTOCOL.md](docs/PROTOCOL.md)。

## 反风控与协议对齐

请求头/请求体按 Loomy 桌面端 2.0.2 的反编译结果 + **真实桌面端发消息抓包（Electron 主进程 fetch 拦截）** 对齐：

| 项 | 插件发送 |
|---|---|
| 认证 | `Authorization: Bearer <model-session>`（**不**额外发送 `token` 头；模型目录默认 `GET /desktop/models` 仅 Bearer，失败才回退 `/models` 带 `token` + Bearer） |
| 客户端 | `X-Loomy-Client: loomy-desktop/2.0.2`（真实桌面端带标记值） |
| Kernel / Request-Id | `X-Loomy-Kernel: pi/1.4.0`、`X-Loomy-Request-Id: <uuid>` **仅 chat**（图片/视频/GET 视频不带） |
| 设备 | `X-Loomy-Device-ID`（优先 `model-session.deviceId/loomyId/loomy_id` → `~/.loomy/device-id` → 按 userId 派生稳定 ID）；仅 chat/images 带 Device-ID（videos 不带）；证据有效时 **POST 命中 `MODEL_EVIDENCE_PATHS`** 才附 `X-Loomy-Device-Token` / `X-Loomy-Risk-Authorized: true` |
| 链路 | chat：`ChatId`（同会话恒定，由 magpie 会话 ID 哈希成 UUID）、`TurnId`、`MsgId`、`traceparent: 00-<traceId>-<random8><mark8>-01`（**2.0.2 原生 mark 已还原**）；images/videos 不带 traceparent/Kernel/Request-Id |
| 用途头 | `X-Loomy-Request-Purpose`：images=`image_generate`；chat 不带；videos **不带**（2.0.2 无 `video_generate`） |
| 请求体 | chat body 白名单；`max_tokens` 归一成 `max_completion_tokens`；流式默认 `stream_options: {include_usage: true}`、`store: false`；`loomy_auto` 形状对齐（`user_text≤4000`、`prev_user_text≤500`、`attachments≤16×128` 字符串）；images 归一为 `{model,prompt,n:1,image?}` |

**traceparent mark（0.3.0 新增）**：`mark = HMAC-SHA256(HMAC-SHA256(K, ASCII(sessionHash)), "lm1\n"+minute+"\n"+METHOD+"\n"+PATH+"\n"+DIGEST+"\n"+RANDOM8)[0:4]`，`K` 为 2.0.2 内嵌 32 字节 key（从 `.rdata` 表派生，版本绑定）；`mark` 已验证与真实 native 43/43 一致、与抓包 `af54bce8` 一致。插件只对 `CLIENT_VERSION=2.0.2` 的 chat 请求签名（使用 body 前 64KiB 的 sha256、当前分钟 + 响应 Date 头校正的时钟偏移）；失败/版本不符回退普通 traceparent；`LOOMY_DESKTOP_CLIENT_MARK=0` 关闭。

**模型请求传输层（0.3.0 新增，可选）**：默认 `auto`——检测到系统 **Node 24 + undici 7.21**（与桌面端同档）时，仅 chat/images/videos 的模型网关请求经一个本机 Node sidecar 发出（127.0.0.1 随机端口 + 随机 token；懒启动约 80ms；空闲 5 分钟退出；SSE/取消/429 透传）；无 Node 或启动失败自动回退 Bun fetch，不重复发送已发往上游的请求。这样模型请求的 TLS/JA3（Node OpenSSL：`d67b0948…`）、HTTP/1.1、头顺序/大小写与桌面端 Node fetch 一致。`LOOMY_DESKTOP_MODEL_TRANSPORT=bun` 关闭，`=node` 强制（Node≥18），`LOOMY_DESKTOP_NODE` 指定/禁用 Node 路径。workspace/登录/目录/证据仍走 Bun（与桌面 Chromium h2 不同，见已知边界）。

**安装归因（0.4.0）**：按桌面端只读解析 `channel/visitedId`——Windows 读 `%ProgramData%\Loomy\installer-filename-v2`（UTF-16LE、`Loomy-Setup-CH-<ch>-VID-<vid>[-N].exe\r\n安装目录`，目录需等于 Loomy.exe 所在目录；用 `LOOMY_EXE` 指定 Loomy.exe，或 marker 目录里的 `Loomy.exe` 自动确认）；macOS 扫 `~/Downloads` 最新 7 天内 `Loomy-CH-…-VID-….dmg`（`LOOMY_MAC_DOWNLOAD_SCAN=off` 关闭）。登录 `/auth/desktop/requests` 候选顺序：`deviceId+attribution → deviceId → attribution+base → base(deviceEvidence) → 无 deviceEvidence`。普通直装（含本机 `Loomy-2.0.2-<suffix>.exe`）没有 CH/VID → 不发送归因（与桌面端一致；本机实测 `attributionUsed:false`）。

**登录种子 acceptLogin（0.4.0，best-effort）**：`/auth/desktop/requests` 响应带 `deviceEvidence:{version:1, requestId}`（真实实测 requestId 等于登录 requestId）；`startDesktopLogin` 校验 version/43 位/相等后返回 `deviceEvidenceRequestId`，令牌粘贴登录（paste）成功后后台调用 `EvidenceManager.acceptLogin(auth, {requestId, codeVerifier})`，只轮询 `device-evidence/result`（不重新 requests、不开浏览器）、失败静默、不阻塞登录；Cookie 粘贴登录不接。真实探针：未完成登录前轮询 result 返回 **409 `DEVICE_EVIDENCE_EXPIRED`**（种子由授权页 `device-evidence/open|finish` 采集，未登录不可领取）；`/auth/desktop/complete` 伪造 43 位 → 409 `DESKTOP_LOGIN_EXPIRED`，非法 requestId → 400 `INVALID_REQUEST`。真实登录后的 delivered 路径未验证（不会为测试去消耗你的登录会话）。

**真实 429 实测（2026-12-22）**：受控探测共 50 个 `spark-x2.6`（20 并发 + 间隔 10.5s 后 30 并发）——**20 并发 20/20 成功；30 并发 20×200 + 10×429**（快速拒绝 279–659ms，早于成功请求返回）。429 形态：HTTP 429 JSON `error.code=429`、`type=rate_limit_error`、文案「模型服务当前繁忙，请稍候」、`metadata.provider_name=iflytek-spark-loomy-2`，**无 `Retry-After`、无 `x-ratelimit-*`**；插件识别为限流、映射 `loomy_rate_limited` 并合成 1–2s Retry-After。阈值线索：并发上限≈20 或短窗口配额≈40 次（两者均吻合；20 并发全 200 安全，30 并发必触发 10 个 429）。插件 limiter 从 64 → 35（首个 429 降到 32 + 100ms，同波成功后恢复）。**建议**：若想避免触发 429，可设 `LOOMY_DESKTOP_MAX_CONCURRENCY=20`；默认仍 64（正常不主动限速，429 后自适应）。计费差异：50 次请求实际扣 34 分（40 个成功响应 `usage.credit` 合计 40，6 个成功 200 未入账，3 次复核未补记）。

**DeepSeek V4.1 Flash 补充实测（2026-12-22 12:00，用户问“现在 DeepSeek 还会限流吗”）**：会，且当时比上午的 spark 更敏感。原始 429 同属 `iflytek-spark-loomy-2` 池（`rate_limit_error`/「模型服务当前繁忙，请稍候」，无 Retry-After）。观测：单请求 200 但慢（5.8s / 8.5s / 24.2s，1 分/次）；20 并发 → 20×429；5 并发 → 5×200 但一个慢到 25.5s；间隔 10.5s 后 10 并发 → 10×429；刚成功一次后紧接的 2 并发/单请求也可能 429，短等后偶有恢复。推测是服务端容量/短窗口或账号级 DeepSeek 并发窗口（2–5 之间），无法唯一区分；本轮 45 次尝试 12×200/33×429、实扣 10 分。**建议：DeepSeek 日常 1–2 并发、批量把 `LOOMY_DESKTOP_MAX_CONCURRENCY` 设为 2（最多 4–5），不要 10+ 突发；需要高并行改用 spark-x2.6；429 时交给 limiter 冷却/重试，不要立即重放。** 详见 `loomy-re/evidence/deepseek-v4.1-rate-limit-2026-12-22.md`。

**真实图片/改图实测（2026-12-22）**：图片生成（`Hy-Image-3.5-preview`，110 分/张）经插件 200，返回 PNG 1.93MB；`/images/edits` 用 `hy-image`/`seedream-5-lite` 均 400 `model_operation_unsupported`（0 分，字段被接受）；**`doubao-seedream-5.5` 经插件 multipart 改图 200、11.8s、扣 185 分**（`points_consumed=185`、`usage.credit=185`），出站头为 Node 默认 + Client + `X-Loomy-Request-Purpose: image_edit` + `X-Loomy-Device-ID`（无 Kernel/Request-Id/traceparent/证据）；`/videos` 因目录无价格字段、倍率均 1×、成本不明确，**未真实创建**（跳过；0 分）。

**线上头（wire-level）对齐**——桌面端有两种网络栈，插件分别模拟（2026-12-22 用真实客户端 + 本地回显服务器实测；`Loomy.exe` Node 模式实测默认头顺序与 `accept-encoding: gzip, deflate`）：

| 请求类别 | 桌面端网络栈 | 插件发送的线上默认头 |
|---|---|---|
| 模型推理（chat / images / videos） | Electron 主进程 Node fetch(undici)（经 Node sidecar 时与桌面同栈） | `User-Agent: node`、`Accept: */*`、`Accept-Language: *`、`Sec-Fetch-Mode: cors`、`Accept-Encoding: gzip, deflate` |
| 工作区 / 登录 / 模型目录 / 设备证据 | Electron `session.fetch`(Chromium) | `User-Agent: Mozilla/5.0 (…) Loomy/2.0.2 Chrome/144.0.7559.236 Electron/40.8.2 Safari/537.36`、`Accept-Language: zh-CN`、`Accept-Encoding: gzip, deflate, br, zstd`、`Sec-Fetch-Site: none`、`Sec-Fetch-Mode: no-cors`、`Sec-Fetch-Dest: empty` |

其他对齐点：
- **模型目录**：先 `GET /api/v1/desktop/models`（`Accept: application/json` + Bearer，Chromium 头），失败才回退 `/models`。
- **登录请求**：`/api/auth/desktop/requests` 优先带机器设备 ID（`desktop-machine-<sha256("loomy-device:" + MachineGuid)[:32]>`，与桌面端同算法；`LOOMY_MACHINE_ID_DISABLED=true` 可关）+ 安装归因；400 `INVALID_REQUEST/INVALID_PARAM` 时依次回退：`deviceId+attribution` → `deviceId` → `attribution+base` → `base` → 不带 `deviceEvidence`；`authorizeUrl` 严格校验 query 仅 `request_id` 且匹配；token 响应含 43 位 `completionToken` 时自动 `POST /api/auth/desktop/complete`（3 次 / 500ms，失败忽略）。
- **工作区头细节**：`auth/model-session` 不带 Origin；`points/*` 等 GT POST 带 Origin；设备证据五个 op 带 Origin、不带 `X-Loomy-Client`（与桌面一致）。
- **限流/额度错误码**：除 429 外，识别 `RATE_LIMITED`、`RATE_LIMIT_*`（RPM/TPM/CONCURRENCY/DAILY）、`ACCOUNT_RATE_LIMITED`、`REQUEST_BUDGET`、`TOO_MANY_REQUESTS`、`THROTTLED` 及中文限流文案（每分钟请求/token、并发上限、当日上限等），即使 HTTP 200/401/403 信封也会进入自适应冷却。
- **免 Bun 默认头暴露**：Bun 默认 `User-Agent: Bun/1.5.0` 与不同的 `Accept-Encoding`、缺少 `Accept-Language`/`Sec-Fetch-*`——现已全部显式覆盖。

- **设备证据 Token**：插件按桌面端语义 silent 采集（见上）；不伪造 `X-Loomy-Risk-Authorized`，只转发真实 `device-evidence/result` 返回的 token 与校验字段。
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
| `LOOMY_DESKTOP_AUTO_EVIDENCE` | `1` | `0` 禁止模型请求后台 silent 预热/续期设备证据（签到仍会按需采集） |
| `LOOMY_DESKTOP_EVIDENCE_SILENT` | `1` | `0` 关闭 silent 无头 Chrome 采集（回到交互式浏览器同意流程） |
| `LOOMY_DESKTOP_AUTO_OPEN_VERIFY` | `1` | `0` 自动签到时不要自动打开 Geetest 验证页（改为提示手动签到） |
| `LOOMY_DESKTOP_EVIDENCE_MANUAL` | `0` | `1` 不自动启动任何浏览器（无头/系统浏览器都不开），只在日志打印设备证据页链接 |
| `LOOMY_DESKTOP_CLIENT_MARK` | `1` | `0` 不计算 traceparent 的 2.0.2 native mark（回退普通 traceparent） |
| `LOOMY_DESKTOP_MODEL_TRANSPORT` | `auto` | 模型请求传输：`auto` 仅在 Node 24 + undici 7.21 时启用 Node sidecar；`bun` 关闭；`node` 强制（Node≥18） |
| `LOOMY_DESKTOP_NODE` | 自动查找 | 指定 Node 可执行文件；`0`/`off` 禁用 sidecar（与桌面端同名 `LOOMY_*` 风格，插件自定义） |
| `LOOMY_HOME` | `~/.loomy` | 读取官方客户端 `device-id` 的位置 |
| `LOOMY_EXE` | 自动 | 安装归因校验用的 Loomy.exe 路径（默认尝试 marker 目录里的 `Loomy.exe`） |
| `LOOMY_MAC_DOWNLOAD_SCAN` | 开 | `off` 关闭 macOS `~/Downloads` 安装归因扫描 |
| `LOOMY_MACHINE_ID_DISABLED` | 未设置 | `true` 时登录请求不读取 / 不发送机器设备 ID（与桌面端同名开关） |
| `LOOMY_DESKTOP_MAX_CONCURRENCY` | `64` | 限流器最大并发；平时不生效，只有 429 降速时才会低于它 |
| `LOOMY_DESKTOP_MAX_RATE_RETRIES` | `8` | 单请求最多重试多少次 429/限流信封 |
| `LOOMY_DESKTOP_MAX_OVERLOAD_RETRIES` | `3` | 单请求 5xx/408 过载重试次数 |
| `LOOMY_DESKTOP_MAX_NETWORK_RETRIES` | `2` | 单请求网络错误重试次数 |
| `LOOMY_DESKTOP_MAX_WAIT_MS` | `300000` | 单请求因限流/过载累计等待上限（毫秒） |
| `LOOMY_SPOOF` | 关 | `1` 启用设备/身份伪造（per-account 持久化 profile：machineGuid/machineDeviceId、deviceId、UA、证据浏览器 profile、token 注入） |
| `LOOMY_SPOOF_RESET` | — | `1`/`all` 清空全部 spoof 身份；`<userId>` 只清该账号（每进程一次） |
| `LOOMY_SPOOF_DIR` | `<LOOMY_DESKTOP_DATA>/spoof` | spoof 存储根目录 |
| `LOOMY_SPOOF_LOGIN_KEY` | `login` | 登录前使用的身份槽（登录成功后采纳为账号身份） |
| `LOOMY_SPOOF_APP_VERSION` / `_CHROMIUM_VERSION` / `_ELECTRON_VERSION` / `_PLATFORM` / `_LANG` | 2.0.2 默认 | 身份 UA/`X-Loomy-Client` 字段（保持默认以匹配 2.0.2 mark） |
| `LOOMY_DESKTOP_FREE_FALLBACK` | `1` | 402 / `POINTS_*` / 积分不足自动回退免费通道 |
| `LOOMY_DESKTOP_FREE_ONLY` | `0` | `1` 时全部 chat 都走免费通道（0 积分） |
| `LOOMY_FREE_MAX_SEGMENTS` | `8` | 免费通道单次回答最多分段调用数（上限 256） |
| `LOOMY_DESKTOP_AUTO_FARM` | `0` | `1` 时每日签到后自动收首登/onboarding/宠物奖励 |

## 验证摘要

详见 [docs/VALIDATION.md](docs/VALIDATION.md)。

- `npx --yes bun test`：**223 pass / 0 fail / 1791 expect**（9 个文件：index / limiter / headers / mark / sidecar / attribution / spoof / free / quotafarm）。新增：spoof 身份伪造 37、free 免费通道 17、quotafarm 78。
- 真机（2026-12-22，真实账号）：
  - 设备/身份伪造（`LOOMY_SPOOF=1`）：`WorkspaceClient({spoofKey}).pointsSummary()` 200、`auth/model-session` ok、模型目录 12 个、`/api/auth/desktop/requests` 用伪造 machineDeviceId → `deviceIdUsed:true`；
  - 免费通道：`/free/assistant/completion` 实测 0 积分（`points_consumed:0`）、单次≤15 tokens、可分段续写（4 段拼「杭州…」、8 段 51 tokens）；`createModelFetch` 端到端 `loomy-free` 非流式+流式均 200，余额不变（permanent 11555 / daily 4656）；
  - 配额：签到今日幂等、明天/昨天 409 `DAILY_CHECK_IN_DATE_CHANGED`；first-login `alreadyProcessed:true`、onboarding `alreadyCompleted:true`、未知 task key 400；`pet-work/rewards` 空 body 400；
  - 真机探针（工作区脚本，未随包发布）：`loomy-re/probe/spoof/`（`live-quota-recon`、`live-quota-probe`、`live-free-completion`、`live-free-capability`、`live-free-boundary`、`live-free-chat-algo`、`live-proxy-free`、`live-spoof-verify`）；`loomy-free` 指纹检测结果见 `loomy-re/evidence/fingerprint-loomy-free.md`。
- 真实 Loomy 账号（2026-12-21/22）：登录态 `auth/me`、`model-session`（无 Origin）、积分摘要、12 个真实模型目录（`/desktop/models` 仅 Bearer 成功；**0.4.0 修复后真实分类为 6 chat / 3 image / 3 video，倍率 1/2/0.5/0.8，image_pricing 110/150/185**）、真实 chat（`spark-x2.6` 流式、`auto` 非流式；新线上头 + `max_completion_tokens` 复测 200）、登录请求带机器设备 ID（`deviceIdUsed=true`、attributionUsed=false、authorizeUrl 严格 query）、**silent 设备证据 5.8–7.8s 拿到 token（287/307 字符，`v2:`）并成功附到 chat**、**Node sidecar 发出 200（ready 79–83ms，fallbacks=0）**、**chat traceparent mark 与 JS 复算及 native 对拍一致（native 43/43 + 3 个固定/真实向量）**、签到状态 / 幂等签到、设备证据 API 均通过。
- 真实桌面端抓包与线上头采集：按抓到的 chat 请求修正 `X-Loomy-Client`（marked）、`X-Loomy-Kernel`、`X-Loomy-Request-Id`、去掉 `token` 头与 chat 的 `X-Loomy-Request-Purpose`、请求体补 `stream_options` / `store` / `loomy_auto`；2026-12-22 按实测补齐 Node/Chromium 两套线上默认头、Chromium UA、`Sec-Fetch-*`、`max_completion_tokens`、`/desktop/models` 优先与登录 machineDeviceId；`Loomy.exe` Node 模式回显确认 Node 默认头顺序与 `accept-encoding: gzip, deflate`。
- 深挖（2026-12-22，4 个子代理）：native mark 算法还原（43/43 对拍、抓包 `af54bce8` 一致）；设备证据 silent 首试实测；全客户端表面审计（69 条端点、图片/视频/限流/workspace 头细节）；Node sidecar 传输层（JA3 `d67b0948…` 与 Node 24 完全一致）。详见仓库外 `loomy-re/evidence/` 四份报告与 `deep-dive-v0.3.0.md`。
- **0.4.0 真机实测（2026-12-22，3 个子代理）**：图片生成 `Hy-Image-3.5-preview` 200（110 分，PNG 1.93MB）；`/images/edits` 用 `hy-image`/`seedream-5-lite` → 400 `model_operation_unsupported`（0 分），**`doubao-seedream-5.5` 经插件 multipart 改图 200（185 分，11.8s）**；视频因目录无价格/成本不明确跳过（0 分）；**限流：20 并发 20/20 成功；30 并发 20×200 + 10×429**（真实 429 形态、插件识别、limiter 64→35；实扣 34 分）；登录种子探针：`deviceEvidence.requestId===登录 requestId`、未登录前 result 409 `DEVICE_EVIDENCE_EXPIRED`、`complete` 伪造值 409/400；授权页代码级显示已登录会自动采集证据并回调（带 Cookie 加载会消费登录请求，未执行）。详见 `loomy-re/evidence/v0.4.0-live-attempts.md`。
- 限流：真实账号 6/15 并发 200；0.4.0 受控探测发现 20 并发全 200、30 并发触发 10 个 429（阈值≈并发 20 或短窗口 40 次）；mock 返回 2 次 429 + `Retry-After: 1` 时，经真实 magpie 宿主客户端得到 200（上游 3 次尝试，约 2.2 秒）。
- 模型指纹检测（magpie-fingerprint 0.5.0，外部接口模式指向沙箱网关）：`deepseek-v4.1-flash-1214` 3 轮 5 语种数字挑战 → **Top-1 `deepseek-v4.1-flash-1214`，概率 97.24%**（`match` / `ok`，3 样本全部 accepted；第 2 名 `deepseek-v4-pro` 1.87%）。这是参考库封闭集合统计排序，不是确定性身份证明。

## 已知边界 / 未验证项

- **设备/身份伪造**：`LOOMY_SPOOF=1` 仅伪造客户端可生成的字段（machineDeviceId、`X-Loomy-Device-ID`、UA/`X-Loomy-Client`、证据浏览器 profile、证据 token 注入/复用）；`X-Loomy-Device-Token`/Cookie/model-session 由服务端签发，不能凭空伪造。**身份轮换不会重置账号配额**（配额为账号级，已实测）。`X-Loomy-Risk-Authorized` 单独无 token 是否被接受、服务端对 deviceId 一致性的校验强度仍是黑盒（见 `docs/SPOOF-IDENTITY.md` H1–H9）。改 `LOOMY_SPOOF_APP_VERSION` 会让 UA/`X-Loomy-Client` 与 2.0.2 mark 脱节，建议保持 2.0.2。
- **免费通道（`loomy-free`）**：`/api/v1/free/assistant/completion` 是输入补全形态——单次硬顶 15 completion_tokens、无工具/多模态/长上下文、可能返回 `NO_SUGGESTION`（停止并报错）；长回答靠分段续写（默认 8 次调用），质量/速度低于正常模型。服务端是否对免费端点另有限流未测。
- **配额农场**：`pet-work/rewards` 参数形状未在客户端主 chunk 找到（空 body 400）；`points/activation`、`redemption-codes/redeem` 缺有效码未实测；`inviteeReward/inviterReward/registerReward` 实测为 0。`FREE_REWARD_VERIFICATION_REQUIRED` 在插件里返回 needs-verification（未把 Geetest 回调接进 `createQuotaFarm`）。单账号无法重复领奖（服务端幂等/日期校验实测）；多账号需自行在 magpie 登录（注册仍需真实手机号/微信）。
- **traceparent mark**：2.0.2 的算法/key 已还原（纯 JS）；若 Loomy 升级到其它版本/轮换 key，插件只对 2.0.2 启用，版本不符自动回退普通 traceparent（不伪造）。服务端是否实际校验 mark/时间窗容差未知（带 mark 真实 chat 200）。
- **模型 TLS / 头顺序**：Node sidecar 可让模型请求 TLS/JA3、HTTP/1.1、头顺序与桌面 Node fetch 一致；未装 Node 24 + undici 7.21 时回退 Bun（TLS 指纹不同、头按名称排序）。sidecar 依赖系统 Node，非捆绑；原生 Windows/macOS/Linux 其它 Node 版本未验证。
- **工作区 TLS/HTTP 版本**：桌面工作区是 Chromium `session.fetch`（预期 HTTP/2 + Chromium JA4）；插件工作区/登录/目录/证据仍是 Bun fetch（BoringSSL + HTTP/1.1）。纯 Bun 的 `protocol:'http2'` 实验特性无法复刻 Chromium 指纹且不支持 HTTPS_PROXY，暂不采用；实测 Bun h1.1 工作区接口正常，当前未被硬拦。
- **设备证据**：silent 无头 Chrome 已对“已同意过的账号”真机跑通（无 Cookie、无点击、5.6–7.9s）；**从未同意/已撤回账号的 403 `DEVICE_EVIDENCE_CONSENT_REQUIRED` 响应体与交互式同意页未真实触发**（冷却 30min/退避 15s..600s 由单测覆盖）。无头 Chrome 指纹与桌面隐藏 BrowserWindow 的差异对风控评分影响未知；`X-Loomy-Device-Token` 不能从 `~/.loomy` 读取复用。
- **登录**：`complete` 已实现（仅当 token 响应含 43 位 completionToken）；`acceptLogin` 登录种子已接线（paste 后台 best-effort；校验 version/43 位/与登录 requestId 相等）；**未完成真实登录验证 `completionToken`、`/complete` 成功、`acceptLogin` delivered/skipped**（完成真实登录需消费你的登录请求/会话，未做）；自动登录 A / 令牌粘贴 B 的完整真实交互未验证（真实账号用 Cookie 方式 C）；安装归因已实现并用合成 marker 单测，**本机普通安装无 CH/VID → 真机 `attributionUsed:false`**。
- **图片 / 改图 / 视频**：图片生成与改图已真机验证（生成 110 分；改图仅 `doubao-seedream-5.5` 成功 185 分；另两个图片模型 400 不支持改图）；改图 multipart 字段原样转发（未按模型重写/裁剪 `mask` 等；桌面端本身不发 mask；`background`/`output_format` 由宿主传入时透传）；视频头/body profile 按桌面源码静态对齐，**真实视频创建/轮询/下载未调用**（目录无价格、成本不明确，跳过；0 分）；3 个视频模型真实分类/倍率已由 0.4.0 目录修复验证。
- **限流 / 风控服务端**：真实 429 已触发（30 并发 → 10×429；无 Retry-After/x-ratelimit 头；20 并发安全）；并发≈20 与 40 次/短窗口两种解释均吻合，21–29 并发未测，默认重试恢复路径未真机验证；6/40 个成功响应未入账（usage.credit 40 vs 实扣 34，3 次复核未补记）；风险评分、设备证据签发校验、Geetest 触发、腾讯图灵盾行为仍是黑盒。
- **真实 3 MiB 边界** 未用真实账号打点；**真实签到/极验** 未触发（验证当天已签到），Geetest 本地页流程由单测覆盖。
- **`<turn_context>`** 未注入（桌面 harness 生成，无等价上下文）；`client-features`/`client-login-banner` 不涉风控且无消费方，不复刻；analytics 疑似 inert，不复刻；`<turn_context>` 为有意不做。
- **登录态 / Cookie 失效** 需要重新登录；上游接口、模型名称与积分规则可能随时变化，本项目不保证长期可用。
- 长时间 / 高频使用、风险控制长期行为与封号风险无法在单次会话里评估；请自行控制使用强度。

## 开发与测试

```powershell
bun test        # 91 个测试（index / limiter / headers / mark / sidecar / attribution 六个文件），无需安装依赖
```

目录：

```
index.mjs                 插件入口（config / auth / provider / chat.headers）
src/
  constants.mjs           端点、版本、清单
  desktop-headers.mjs     Node/Chromium 线上默认头与 Loomy UA
  attribution.mjs         安装归因（channel/visitedId）只读解析（Windows marker / macOS dmg）
  spoof.mjs               设备/身份伪造（per-account profile、轮换、UA、证据浏览器隔离、token 注入）
  free-channel.mjs        proxy 免费通道（loomy-free 分段续写 + 0 积分响应）
  quotafarm.mjs           配额农场（首登/签到/onboarding/宠物奖励/免费补全/配额耗尽分类）
  client-mark.mjs         2.0.2 traceparent native mark（纯 JS 复刻）
  errors.mjs              错误响应与信封解析
  limiter.mjs             每账号自适应限流器
  machine-id.mjs          机器设备 ID（MachineGuid → desktop-machine-…）
  workspace.mjs           工作区 API 客户端 + 桌面登录协议
  login.mjs               令牌粘贴登录（toAuthSuccess / startPasteLogin）
  account-login.mjs       免滑块短信验证码登录（account.xfinfr.com，HMAC-SHA1，社区插件同款）
  browser.mjs             CDP 浏览器控制（Chrome/Edge；设备证据/测试工具）
  evidence.mjs            设备证据状态机（silent 无头、headersForGrant、冷却/退避/TTL）
  evidence-window.mjs     无头/隐藏 Chromium 设备证据窗口
  points.mjs              积分窗口、自动/手动签到
  geetest-server.mjs      极验 Geetest 本地验证页
  local-server.mjs        本地 HTTP 小工具
  models.mjs              模型目录拉取与归一化
  prompt-clean.mjs        提示词清洗
  proxy.mjs               chat/images/videos 反代（端点 profile、限流、mark、sidecar 入口）
  sidecar-client.mjs      Node sidecar 客户端（仅模型网关请求，自动回退 Bun）
  sidecar-server.mjs      Node sidecar 服务端（127.0.0.1 + token 的 fetch 桥）
  session.mjs             账号会话续期/写回
  store.mjs               数据目录、设备 ID、证据缓存
  util.mjs                工具函数
scripts/live-probe.mjs    真机联调脚本（登录 + 目录 + 积分，可选签到/chat）
index.test.mjs / limiter.test.mjs / headers.test.mjs / mark.test.mjs / sidecar.test.mjs / attribution.test.mjs / spoof.test.mjs / free.test.mjs / quotafarm.test.mjs   测试（220 个）
docs/PROTOCOL.md          协议与实现说明
docs/VALIDATION.md        验证记录与证据摘要
```

- 贡献：见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [SECURITY.md](SECURITY.md)。修 bug 请附复现步骤与日志（**不要贴 Cookie / token / 手机号**）。
- 发布：打 tag `v<version>` 会触发 GitHub Release（校验 tag 与 `package.json` 版本一致、跑测试、打包 zip/tar.gz）。

## 许可

[MIT](LICENSE)。本项目为独立实现，不包含 Loomy 官方代码；"Loomy"、"讯飞" 等名称与商标归其权利人所有。
