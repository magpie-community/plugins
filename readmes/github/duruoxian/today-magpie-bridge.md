# today-magpie-bridge

[English](#english) · **中文**

把 **Today 桌面客户端**（国内版 Today CN / 国际版 Today Global）复用成 OpenAI / Anthropic 兼容接口的
Magpie 插件。一个插件、两个供应商（`today`、`today-global`），各自登录、各自显示状态。
桥随 Magpie 启动和退出；令牌由 Magpie 保存并自动续期，**桌面客户端不需要一直开着**。

---

## 三步用上

### 1. 装 Node.js，登录 Today 桌面端

- 装 [Node.js](https://nodejs.org) 22 或更高，装完**重启 Magpie**（它要能找到 `node.exe`）。
- 装 **Today 桌面客户端**（国内版和/或国际版），并**登录一次**。插件要读它的会话令牌。

### 2. 在 Magpie 里安装本插件

1. Magpie → 顶部「**插件**」→「**发现**」
2. 滚到页面底部「**已有想装的？**」
3. 输入框填：`today-magpie-bridge`
4. 点「**安装**」，等提示「已安装」
5. 切到「已安装」，确认它是「**开启**」

> 也可以填 `github:duruoxian/today-magpie-bridge`。

### 3. 在供应商页点一次「登录」

打开「**供应商**」：

- **Today CN** → 点「登录」（读一次国内版桌面端的会话令牌）
- **Today Global** → 点「登录」（读一次国际版的）

两个版本用哪个就登哪个，不用都登。之后令牌由 Magpie 自动续期，桌面客户端可以关掉。

### 4. 给 agent 选模型

Magpie →「Agent」→ 选要用的 agent（ZCode / Claude Code / Codex / opencode 等）→
模型选 `today/<模型>` 或 `today-global/<模型>`。

命令行用户也可以在装完后跑一次 `magpie sync`，把 Magpie 的模型同步进各 agent 的配置。

> 全程不需要手敲 `magpie plugin add` / `magpie plugin login`——界面里都有。

## 验证

```bash
magpie providers                 # 应看到 Today CN / Today Global
magpie provider today            # 显示已登录和模型列表
magpie provider test today       # 真实发一条请求
```

## 功能

- **一个插件两个供应商**：

  | 供应商 id | 名称 | 客户端 | API |
  |---|---|---|---|
  | `today` | Today CN | `C:\Program Files\Today CN`，数据 `%APPDATA%\Today CN` | `api.todayai.cn` |
  | `today-global` | Today Global | `C:\Program Files\Today`，数据 `%APPDATA%\Today` | `api.today.ai` |

- **在 Magpie 里登录**：点「登录」时读一次桌面端会话令牌，换成 JWT 存进 `plugin-auth.json`，
  之后由 Magpie 自动续期（国内版 JWT 10 分钟，国际版约 1 小时）；令牌被撤销时会回退读一次
  桌面端凭据。
- **OpenAI + Anthropic 端点**：`POST /v1/chat/completions`、`POST /v1/messages`、`GET /v1/models`
  （流式是合成的）。
- **真实的账号级切模型**：用客户端自己的接口 `PUT /v1/model-services/selection`，免费账号也能在
  1× 模型之间切换。
- **桥里不存凭据**：每个请求带 Magpie 发来的 `Authorization: Bearer <JWT>`；只有不带令牌的
  curl 调试才回退读桌面凭据文件。
- **额度卡**：供应商行显示套餐（Pro / Free）、整体用量、重置时间，以及分项用量
  （Complex tasks / Scheduled Tasks / Daily Brief / Memory Updates / Cloud Computer），
  数据来自 `GET /v1/pricing/status`。

## 命令行安装（可选）

```bash
magpie plugin add today-magpie-bridge
magpie plugin login today          # 国内版
magpie plugin login today-global   # 国际版
magpie sync
```

> 更新插件后的顺序：重装 → 重启 Magpie → `magpie sync` → 实测。Magpie 有时会沿用旧的内存副本。

## 架构

```
Agent（ZCode / OpenCode / …）
   │
   ▼
Magpie 网关 127.0.0.1:3425
   │  provider = today | today-global
   │  baseURL = http://127.0.0.1:18542/v1，请求头 X-Today-Flavor: cn|global
   ▼
today-magpie-bridge  127.0.0.1:18542（插件启动并看护）
   │
   ▼
api.todayai.cn（国内）  /  api.today.ai（国际）
```

## 逆向结论

> Today 没有公开的模型 API。本项目通过分析 Electron 客户端（`app.asar`）并用 CDP 抓包得到真实接口。

| 用途 | 请求 |
|---|---|
| 会话令牌 → 短期 JWT（国内） | `GET https://auth.todayai.cn/api/auth/token`，`Authorization: Bearer <会话令牌>`，`Origin: http://today-desktop.localhost` → `{token}`（10 分钟） |
| 刷新令牌 → JWT（国际） | `POST https://auth.today.ai/api/auth/oauth2/token`（form：`grant_type=refresh_token`、`client_id`、`refresh_token`、`resource=https://api.today.ai`）→ `{access_token, refresh_token, expires_in}` |
| 模型目录 | `GET /v1/llm/models` → `{models:[{modelId}]}`（国内 42，国际 40） |
| 切换模型（账号级） | `PUT /v1/model-services/selection` `{"optionId":"model.<id>"}`；不可用的模型回 `404 model_selection.option_unavailable`。（`PUT /v1/pricing/model-option` 是 Pro/管理员接口，免费账号一律 403 `auth.forbidden`） |
| 发消息 | `POST /v1/messages` `{"message":"…","clientMessageId":"<uuid>"}` → `202 {threadId}` |
| 取回复 | `GET /v1/messages?threadId=<id>`，轮询到 `role == assistant && isFinal` |
| 套餐 / 用量 | `GET /v1/pricing/status` |
| 健康检查 | `GET /health`（公开）、`GET /v1/users/me`（需 Bearer） |

上游**没有** OpenAI 风格的 `/v1/chat/completions`（404），也**没有** function calling——
工具定义会被服务端忽略，这是纯聊天接口。

### 凭据存放（Electron safeStorage）

```
%APPDATA%\Today CN\Local State                 → os_crypt.encrypted_key（DPAPI 保护的 32 字节 AES key）
%APPDATA%\Today CN\account-credentials.head     （v10 = nonce|tag|AES-GCM）
%APPDATA%\Today CN\account-credentials.slot-a   → {generation, record:{accessToken, refreshCredential, user}}
%APPDATA%\Today CN\account-credentials.slot-b   → 同上，双槽轮换
```

解密：DPAPI 解 `os_crypt.encrypted_key`（去掉 `DPAPI` 前缀）→ AES-256-GCM 解槽位。
`record.refreshCredential` 是 32 字符的 better-auth 会话令牌（国内）或 OAuth2 刷新令牌（国际）。

### 可用模型（2026-12-05 实测）

- **国内版可选 11 个**：`deepseek-v4.1-flash`、`glm-5.4`、`glm-5.3`、`glm-5.3-flash`、
  `qwen3.8-max`、`qwen3.8-flash`、`hy4`、`hy4-flash`、`kimi-k3.1-pro`、`kimi-k3.1-pro-highspeed`、`minimax-m4`
- **国际版（free 套餐）可选 4 个**（都是 1× 免费）：`deepseek-v4.1-flash`、`glm-5.3-flash`、
  `qwen3.8-flash`、`gpt-6-luna`
- 其余模型返回 `model_selection.option_unavailable`。重新探测：
  `TODAY_PROBE_MODELS=1 node bridge.mjs`（每个模型 400 毫秒，结果缓存 24 小时）。

## 已知限制

- **没有工具调用**：Today 的消息接口不暴露工具，Magpie 里的模型只能纯聊天。
- **模型选择是账号级的**：在 Magpie 里切模型也会改变 Today 客户端里的选择。
- 回复靠**轮询**（约 1 秒一次），不是真流式；每次 4–7 秒。
- 历史消息会被压平成一条文本发送。
- 国际版 free 套餐用不了 Claude / GPT-6 Astra / Grok 等付费模型。

## 环境变量

| 变量 | 作用 |
|---|---|
| `TODAY_BRIDGE_PORT` | 端口，默认 `18542` |
| `TODAY_BRIDGE_HOST` | 监听地址，默认 `127.0.0.1` |
| `TODAY_FLAVOR` | 手动运行时选 `cn`（默认）或 `global` |
| `TODAY_API` / `TODAY_AUTH` | 覆盖 API / 登录地址 |
| `TODAY_PROBE_MODELS` | `1` = 探测可选模型并缓存结果 |
| `TODAY_BRIDGE_LOG` | 桥日志路径（插件会自动设置） |

## 卸载

```bash
magpie plugin rm today-magpie-bridge
```

## 声明

仅供个人学习研究，复用自己账号的登录态。请遵守 Today 的服务条款；上游接口随时可能变化，不保证可用性。

---

## English

*Optional. The Chinese section above is the primary documentation.*

### Three steps

1. Install **Node.js 22+** and the **Today desktop client** (CN and/or Global), and sign in to the client once. Restart Magpie after installing Node.
2. Magpie → **Plugins** → **Discover** → **Have one in mind?** → `today-magpie-bridge` → **Install**. (`github:duruoxian/today-magpie-bridge` works too.)
3. Open **Providers** and press **Sign in** on Today CN and/or Today Global — it reads the desktop session token once; Magpie renews it after that.
4. Magpie → **Agent** → pick `today/<model>` or `today-global/<model>`. `magpie sync` does the same for CLI users.

No `magpie plugin add` or `magpie plugin login` needed — the UI covers both.

A Magpie plugin that turns the **Today desktop client** (Today CN / Today Global) into
OpenAI- and Anthropic-compatible endpoints. One plugin, two providers (`today`, `today-global`),
each with its own sign-in state. The bridge starts and stops with Magpie; tokens are stored and
renewed by Magpie, so **the desktop client does not need to stay open**.

> Today ships no public model API. This project was built by analysing the Electron client
> (`app.asar`) and capturing its real traffic over CDP.

### Features

- **Two providers from one plugin** (same pattern as the WorkBuddy plugin):

  | Provider id | Name | Client | API |
  |---|---|---|---|
  | `today` | Today CN | `C:\Program Files\Today CN`, data `%APPDATA%\Today CN` | `api.todayai.cn` |
  | `today-global` | Today Global | `C:\Program Files\Today`, data `%APPDATA%\Today` | `api.today.ai` |

- **Sign in inside Magpie.** Clicking Sign in reads the desktop session token once, exchanges it for
  a JWT and stores it in `plugin-auth.json`. Magpie renews it automatically; a revoked token falls
  back to the desktop credentials once.
- **OpenAI + Anthropic endpoints** on the local bridge: `POST /v1/chat/completions`,
  `POST /v1/messages`, `GET /v1/models` (stream is synthesised).
- **Real per-account model switching** via the client's own endpoint
  `PUT /v1/model-services/selection` — free accounts can switch among their 1× models.
- **No credentials in the bridge.** Every request carries `Authorization: Bearer <JWT>` from Magpie.
- **Usage card.** The provider row shows the plan (Pro / Free), overall usage, its reset, and the
  breakdown (Complex tasks / Scheduled Tasks / Daily Brief / Memory Updates / Cloud Computer),
  read from `GET /v1/pricing/status`.

### Command line (optional)

```bash
magpie plugin add today-magpie-bridge
magpie plugin login today
magpie plugin login today-global
magpie sync
```

After updating the plugin: reinstall → restart Magpie → `magpie sync` → test.

### Architecture

```
Agent (ZCode / OpenCode / …)
   │
   ▼
Magpie gateway 127.0.0.1:3425
   │  provider = today | today-global
   │  baseURL = http://127.0.0.1:18542/v1, header X-Today-Flavor: cn|global
   ▼
today-magpie-bridge  127.0.0.1:18542   (started and watched by the plugin)
   │
   ▼
api.todayai.cn (CN)  /  api.today.ai (Global)
```

### Reverse-engineered API

| Purpose | Request |
|---|---|
| Session token → short-lived JWT (CN) | `GET https://auth.todayai.cn/api/auth/token`, `Authorization: Bearer <session token>`, `Origin: http://today-desktop.localhost` → `{token}` (10 min) |
| Refresh token → JWT (Global) | `POST https://auth.today.ai/api/auth/oauth2/token` (form: `grant_type=refresh_token`, `client_id`, `refresh_token`, `resource=https://api.today.ai`) → `{access_token, refresh_token, expires_in}` |
| Model catalogue | `GET /v1/llm/models` → `{models:[{modelId}]}` (CN 42, Global 40) |
| Switch model (account-wide) | `PUT /v1/model-services/selection` `{"optionId":"model.<id>"}`; unavailable models → `404 model_selection.option_unavailable`. (`PUT /v1/pricing/model-option` is Pro/admin only: 403 for free accounts.) |
| Send message | `POST /v1/messages` `{"message":"…","clientMessageId":"<uuid>"}` → `202 {threadId}` |
| Read reply | `GET /v1/messages?threadId=<id>` → poll until `role == assistant && isFinal` |
| Plan / usage | `GET /v1/pricing/status` |
| Health | `GET /health` (public), `GET /v1/users/me` (Bearer) |

There is **no** OpenAI-style `/v1/chat/completions` upstream (404) and **no** function calling.

### Credential storage (Electron safeStorage)

```
%APPDATA%\Today CN\Local State                 → os_crypt.encrypted_key (DPAPI, 32-byte AES key)
%APPDATA%\Today CN\account-credentials.head     (v10 = nonce|tag|AES-GCM)
%APPDATA%\Today CN\account-credentials.slot-a   → {generation, record:{accessToken, refreshCredential, user}}
%APPDATA%\Today CN\account-credentials.slot-b   → same, two-slot rotation
```

### Model availability (measured 2026-12-05)

- **CN — 11 selectable**: `deepseek-v4.1-flash`, `glm-5.4`, `glm-5.3`, `glm-5.3-flash`,
  `qwen3.8-max`, `qwen3.8-flash`, `hy4`, `hy4-flash`, `kimi-k3.1-pro`, `kimi-k3.1-pro-highspeed`, `minimax-m4`
- **Global (free plan) — 4 selectable** (all 1× free): `deepseek-v4.1-flash`, `glm-5.3-flash`,
  `qwen3.8-flash`, `gpt-6-luna`
- Everything else returns `model_selection.option_unavailable`.

### Limitations

- No tool calling; chat only.
- Model selection is account-wide (it also changes the model in the Today client).
- Replies are polled (~1 s), not truly streamed; 4–7 s per reply.
- Chat history is flattened into one text message per request.
- Global free plan cannot use Claude / GPT-6 Astra / Grok.

### Environment variables

| Variable | Meaning |
|---|---|
| `TODAY_BRIDGE_PORT` | Port (default `18542`) |
| `TODAY_BRIDGE_HOST` | Bind address (default `127.0.0.1`) |
| `TODAY_FLAVOR` | `cn` (default) or `global` |
| `TODAY_API` / `TODAY_AUTH` | Override API / auth base URLs |
| `TODAY_PROBE_MODELS` | `1` = probe selectable models and cache the result |
| `TODAY_BRIDGE_LOG` | Bridge log path (set automatically by the plugin) |

### Uninstall

```bash
magpie plugin rm today-magpie-bridge
```

### Disclaimer

For personal study and research only — it reuses the sign-in of your own account. Respect Today's
terms of service. The upstream API may change at any time.
