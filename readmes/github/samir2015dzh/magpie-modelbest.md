# magpie-modelbest

[English](#english) · [中文](#中文)

---

## 中文

ModelBest（面壁智能 MiniCPM）的 [magpie](https://usemagpie.ai) / OpenCode 供应商插件。

**服务端纯 HTTP 完成登录，不需要浏览器，Docker 容器里直接可用。** 支持账号密码登录、免密手机/邮箱验证码登录、**已登录账号免账密仅填 6 位验证码重验**、**控制台 7 天会话过期时不中断永久 API Key 推理**、**原生 Anthropic Messages / OpenAI Responses 多协议直通**，以及 **API Key 401 自动自愈**。

```
user_xxxxxx                    积分
1250 / 1500 积分 · 剩余 83.3%
  ● 今日已签到                 自动签到
```

### 安装

```bash
magpie plugin add samir2015dzh/magpie-modelbest
magpie plugin login modelbest            # 首次登录选「ModelBest 账号登录（密码）」或「手机 / 邮箱验证码登录（不存密码）」
magpie provider test modelbest
magpie quota
```

应用里：插件 → 添加插件 → 在 `ModelBest 面壁智能` 那一行登录 → 给这个供应商打开「自动签到」。

### 四种登录 / 续期方式

| 方式 | 适用场景 | 是否存密码 | 积分 / 自动签到 | 到期续期体验 |
| --- | --- | --- | --- | --- |
| **ModelBest 账号登录（密码）** | 首次登录，且账号未强制二验时可全静默续期 | 是 | 支持 | 提前 6 小时后台静默续期；开了二验可点下方「已登录账号重验」 |
| **已登录账号重验（仅填验证码）** | **每周 7 天到期后的日常续期（推荐）** | 沿用已有 | 支持 | **单账号直接弹 6 位验证码框（免输账密）**；多账号点一下选账号再填码 |
| **手机 / 邮箱验证码登录（不存密码）** | 本身就每次要二验、不想在本地存密码的账号 | **否** | 支持 | 走原生 `/auth/sms-code` / `/auth/email-code`，到期同样一键走「已登录账号重验」 |
| **直接填 API key（不存密码）** | 只需要推理、不关心积分与签到 | **否** | 仅填控制台 token 时支持 | API key 长期有效；控制台 token 需每 7 天手动更新 |

### 长效保活与推理不断线机制

ModelBest 的推理凭证（`sk-live-…` API Key）长期有效，而查积分与每日签到依赖控制台 7 天 JWT（`map_token`）。控制台常规 `/auth/*` 没有 refresh 接口（后端虽有 `/api/oauth/device/code` 与 `/api/oauth/token`，但目前仅面向官方桌面端白名单 `client_id` 开放，第三方请求返回 `20020 unauthorized_client`）。

插件为此做了四层保活与自愈设计：

1. **推理与控制台会话解耦（默认开启 `keep_inference_on_console_expiry`）**：7 天控制台会话过期时，**不会**把整个账号标成已退出而中断对话推理——`sk-live-…` 仍照常承接所有请求，仅在用量卡片提示「控制台会话已过期，积分与签到已暂停」，有空时点「已登录账号重验（仅填验证码）」填 6 位码即可恢复。若希望过期时立刻把账号标红提醒重登，可在供应商选项里关闭该开关。
2. **提前 6 小时静默续期（`refreshLead: 6h`）**：未强制二验（或可信环境直接回 `data.code`）的账号在到期前 6 小时就开始后台续期，配合 magpie 指数退避重试，避免短暂网络抖动导致掉线；同一份到期 JWT 触发过一次二验后会自动短路去重，不会在退避周期里反复发短信。
3. **API Key 401 无感自愈 + 卡片一键同步**：如果 API Key 在控制台被轮换或删除导致推理返回 `401`，且控制台会话仍有效，`loader.fetch` 会自动调控制台接口拉取/重建新 Key、回写配置并重试当前请求；用量卡片也提供 **「同步 API Key」** 和 **「打开控制台」** 快捷按钮。
4. **单轮 WAF Cookie 亲和与固定 `User-Agent`**：滑块取图、核验与登录在同一轮内沿用 `User-Agent` 与 WAF Cookie，提升稳定性并降低偶发风控抖动。

### 二次验证与每周快速续期

开启了二次验证（或登录来源变化触发 `step_up_required`）的账号无法在后台无人值守填码，控制台会话每 7 天需要人工输一次 6 位验证码：

1. **免输账号密码**：点「重新登录」→ 选 **「已登录账号重验（仅填验证码）」**，插件自动从 `plugin-auth.json` 读取已登录账号（多账号先点一下选账号），自动过滑块发码（沿 `tile_y` 与拼图轮廓求解，单次通过率 95%+），**直接弹出 6 位验证码输入框**。
2. **复用刚发出的验证码，不发冲突短信**：如果后台到期前试登刚触发过一次验证码（3 分钟内），此时点重验直接沿用该 `challenge_token`，不再发第二条冲突短信；输错数字点「重试」也不乱发重发请求。
3. **支持输入 `resend` / `重发`**：确实没收到码时，在验证码框里输入 `resend`（或 `重发`）提交，插件立即补发并缓存，再点「重试」直接填入新码即可。
4. **可信环境免弹框**：服务端判定当前环境可信并在响应里返回 `data.code` 时，插件自动验掉，连验证码框都不会弹。
5. **临期提醒与防打扰开关**：
   - 控制台会话剩余不足 48 小时时，用量卡片多显示一行「控制台会话」到期倒计时。
   - 不希望二验账号到期前由后台主动触发短信，可在 magpie 供应商设置里打开 **「二验账号不后台自动试登」**（`skip_stepup_bg_refresh`；免密验证码登录账号默认不后台发码）。

### 凭据存在哪

`~/.config/magpie/plugin-auth.json`（权限 600），和 magpie 存其它供应商登录信息是同一个文件。

- 选「ModelBest 账号登录（密码）」会在本地保存账号密码以支持静默续期或免账密重验。
- 不想在本地存密码，可以改用 **「手机 / 邮箱验证码登录（不存密码）」**（完整支持积分、签到与免账密重验），或 **「直接填 API key（不存密码）」**（仅推理，补控制台 token 后可查积分/签到）。

### 模型与多协议原生直通

插件会并行融合公开目录 `GET /api/models` 与账号 `GET /v1/models`，自动同步上下文窗口、免费标记、单价、多模态/工具调用/思考能力以及**原生支持协议（`also`）**，后端新上线的 chat 模型也会自动纳入：

| 模型 | 上下文 | 思考档位 | 原生直通协议（`also`） | 说明 |
| --- | --- | --- | --- | --- |
| `MiniCPM-V-4.7-35B-A3B` | 256k | 低/中/高 | Chat Completions + Anthropic Messages | 免费，视觉、视频、工具调用，思考最稳 |
| `MiniCPM-V-4.7-1B` | 256k | 低/中/高 | Chat Completions + Anthropic Messages | 免费，视觉、视频、工具调用 |
| `MiniCPM-V-4.6` | 256k | 低/中/高 | Chat Completions | 视觉、视频、工具调用 |
| `MiniCPM-V-4.5` | 40k | 低/中/高 | Chat Completions | 视觉、视频、工具调用 |
| `MiniCPM5-2B` | 128k | 低/中/高 | Chat Completions + Anthropic Messages + Responses | 文本，默认就思考 |
| `MiniCPM5-1B` | 128k | 低/中/高 | Chat Completions + Anthropic Messages + Responses | 文本、工具调用，默认就思考 |
| `MiniCPM-OCR-Jev` | 32k | 无 | Chat Completions | 视觉、文件输入，不认 reasoning 参数 |

声明 `also` 后，Claude Code 发往 `/v1/messages`、Codex 发往 `/v1/responses` 的请求会由 magpie 原生透传给 ModelBest，不再降级翻译成 `/v1/chat/completions`。

默认过滤：`MiniCPM-OCR-1.0`（`document_parse`）、`VoxCPM2`（语音合成）、`MiniCPM-o-4.5-Realtime`（实时通道），都不走 chat completions。

最大输出：后端除 `MiniCPM-o-4.5-Realtime`（4096）外一律报 `max_output_tokens: 0`，插件填 8192 是保守默认，不是真实上限，可以在 magpie 的模型设置页直接改。

### 思考（reasoning）实测

后端把 `reasoning_effort` 当**开关**用，不是档位：

| 请求里加什么 | 结果 |
| --- | --- |
| 什么都不加 | 看模型默认：`MiniCPM5-*` 默认就思考，`V-4.6` / `V-4.5` 默认不思考 |
| `reasoning_effort: "none"` | 关 |
| `reasoning_effort: "minimal" / "low" / "medium" / "high"` | 开，**四个档位推理量完全一样**（都跑满预算） |
| `chat_template_kwargs: {enable_thinking: true}` | 开，同上 |
| `enable_thinking: true` / `thinking: {type:"enabled"}` | 无效，被忽略 |
| `MiniCPM-OCR-Jev` 上的任何 effort | 无效，这个模型完全不认 |

所以 magpie 里的低/中/高三档选哪个都一样：选任一档 = 开思考，不选 = 用模型默认。

**难题下小模型可能停不下来**：思考会把 `max_tokens` 全吃光，`finish_reason: length`、正文为空（`V-4.7-1B`、`V-4.6`、`V-4.5` 在奥数题下复现过；`V-4.7-35B-A3B` 正常收尾）。这是模型本身的行为，遇到空回复把思考档位取消或换 35B 即可。

### 限制

- 开启二次验证（`step_up_required`）或使用免密验证码登录的账号无法在后台无人值守填 6 位码，控制台积分与签到每 7 天需要点一次「已登录账号重验（仅填验证码）」并填 6 位码（默认不影响 API Key 推理在线）；未开二验的账密账号可提前 6 小时全静默续期。
- ModelBest 后端虽存在 `/api/oauth/device/code` 与 `/api/oauth/token`（带 `refresh_token`），但目前仅向官方客户端白名单开放，待官方开放第三方 OAuth 客户端注册后再适配。
- 控制台改版可能让滑块求解失效，表现是「滑块没解出来」或「人机验证未通过」。
- 积分总量只统计当前有效的额度包，已过期的不计入分母。

### 自测

```bash
node --test index.test.mjs                       # 离线单测（14 项，覆盖保活解耦、免账密重验、401 自愈、多协议、滑块等）
node verify.mjs                                  # 静态检查 + 在线融合 /api/models 与登录/验证码接口探活
node _login_sim.mjs                              # 在线测试滑块求解命中率
MB_ACCOUNT=... MB_PASSWORD=... node verify.mjs   # 真账号跑完整钩子（可选）
```

### 依赖

`vendor/jpeg-js`（0.4.4）和 `vendor/pngjs`（7.0.0），纯 JS、无构建、MIT，已提交进仓库，从 git 安装不需要 `npm install`。只用来解验证码图片。全流程只有 HTTP，没有浏览器、没有外部二进制。

---

## English

ModelBest (面壁智能 / MiniCPM) provider plugin for [magpie](https://usemagpie.ai) and OpenCode.

**Pure server-side HTTP — no browser required, works in Docker.** Features code-only re-verification for saved accounts, passwordless SMS/email OTP login, uninterrupted API-key inference when the 7-day console session expires, native Anthropic Messages / OpenAI Responses passthrough (`also`), and automatic 401 API key self-healing.

### Install

```bash
magpie plugin add samir2015dzh/magpie-modelbest
magpie plugin login modelbest
magpie provider test modelbest
magpie quota
```

### Highlights (v0.7.0)

- **Code-only re-verification**: Reads saved accounts from `plugin-auth.json`, skips username/password prompts (0 prompts for 1 account, 1-click picker for multiple), solves the slider via `tile_y` + puzzle alpha-mask, and jumps straight to the 6-digit code box. Reuses fresh pending challenges within 3 minutes and supports typing `resend`.
- **Passwordless OTP login**: Native `/auth/sms-code` + `/auth/phone-login` and `/auth/email-code` + `/auth/email-login` without storing passwords on disk.
- **Uninterrupted API inference (`keep_inference_on_console_expiry`, default on)**: When the 7-day console JWT expires (credits/check-in only), the permanent `sk-live-…` API key keeps serving chat/agent traffic without marking the account signed out. Non-2FA password accounts silently renew with a 6-hour `refreshLead`.
- **401 API key self-healing & Usage card actions**: If an API key is rotated on the console, `loader.fetch` silently retrieves the active key using a valid console session, saves it back, and retries the request; Usage cards also provide quick **Sync API Key** and **Open Console** actions.
- **Native multi-protocol passthrough (`also`) + live `/api/models` fusion**: Automatically enables native `@ai-sdk/anthropic` (`/v1/messages`) and `@ai-sdk/openai` (`/v1/responses`) passthrough for models that support them, syncing free flags, pricing, and capabilities directly from `/api/models`.

### Tests

```bash
node --test index.test.mjs
node verify.mjs
```

## License

MIT
