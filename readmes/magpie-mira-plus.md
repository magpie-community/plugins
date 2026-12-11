# Mira Plus（magpie-mira-plus）

在 `opencode-mirasim-auth` 0.9.1（Fim98，MIT）基础上扩展，**保留原有签名 / 封包 / roster / 额度逻辑**，只加防风控与客户端对齐。

> 已按用户要求移除「读取本机 Mira 桌面登录态」方式：实测该令牌是 `mrs1:` 加密的桌面会话（AES-256-GCM，主密钥在系统钥匙串），与 relay 的 OAuth 凭据不同源，无法直接换 relay 令牌。登录请用浏览器或邮箱验证码。

## 防风控 / 客户端对齐

| 能力 | 默认 | 可调 |
|---|---|---|
| 每账号请求节流（最小间隔） | 250ms | `MIRASIM_MIN_INTERVAL_MS` |
| 429 退避重试 | 2 次，优先 `Retry-After`，否则指数退避 + 抖动 | `MIRASIM_MAX_RATE_RETRIES` |
| 非客户端头清理 | 删除 `origin` / `referer` / `cookie` / `x-real-ip` / `x-forwarded-*` / `sec-ch-ua*` | — |
| 客户端 UA | `mirasim-host/<版本> (Windows; x64)` | `MIRASIM_CLIENT_VERSION`、`MIRASIM_UA_TEMPLATE`（`{v}` 占位） |

节流与退避是纯增量：请求体、签名头、封包规则一律不动。

## 实测（2026-12-10，本机真实账号）

| 项 | 结果 |
|---|---|
| 安装后账号是否保留 | ✅ `signedIn: true`，25 个模型 |
| 登录方式 | ✅ 浏览器 / 邮箱验证码（两项） |
| `gpt-6.1-sol`（Responses） | ✅ `✓ responses 2203 ms` |
| `claude-opus-5-5`（Messages） | ❌ `403 this client is not supported; use the mirasim client or Claude Code` |

**已知限制**：relay 对 Claude 家族（Anthropic Messages）做客户端身份校验，只放行真实 Mirasim 桌面端或 Claude Code；换 `claude-cli` UA 后变 `400 请求格式不正确`。非 Claude 模型（GPT / GLM / DeepSeek / Gemini / Kimi 等，走 Responses）正常。这是上游服务端策略。

## 安装

```powershell
magpie plugin add "D:\项目\反代\magpie-mira-plus"
magpie plugin use "D:\项目\反代\magpie-mira-plus" mirasim
```

`provider id` 与上游相同（`mirasim`），原账号与模型配置直接沿用。

## 测试

```powershell
node --test tests/fork.test.mjs
node --test test.mjs
```
