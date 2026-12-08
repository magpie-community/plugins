# HowToFix for magpie — 实现说明

## Hooks

| hook | 作用 |
|---|---|
| `config` | 声明 provider `howtofix`、默认模型 |
| `auth.methods` | `api`（粘贴 `sk-` key） |
| `auth.loader` | 每请求 `Authorization: Bearer <key>`，OpenAI 兼容 |
| `auth.usage` | 信用池（`/api/cli/auth/check`）+ 套餐（`/v1/dashboard/billing/*`），10 分钟缓存 |
| `auth.checkin` | 调 `howtocode checkin [--status]`，每账号独立 agent 目录隔离 device id |
| `auth.action` | Usage 卡「刷新额度」按钮（清缓存） |
| `provider.models` | `GET /v1/models`，per-key 白名单 |

## 后端接口（HowToFix）

| 用途 | 接口 | 鉴权 |
|---|---|---|
| 模型 | `GET https://api.howtofix.id/v1/models` | Bearer |
| 信用池 | `GET https://api.howtofix.id/api/cli/auth/check` | Bearer |
| 套餐上限 | `GET https://api.howtofix.id/v1/dashboard/billing/subscription` | Bearer |
| 已用 | `GET https://api.howtofix.id/v1/dashboard/billing/usage` | Bearer |
| 签到状态 | `GET https://api.howtofix.id/v1/cli/checkin` | Bearer + HMAC 签名 |
| 签到领取 | `POST https://api.howtofix.id/v1/cli/checkin` | Bearer + HMAC 签名 |

> 签到端点带 HMAC 签名与 device id，**不能自研直连**，统一走官方 `howtocode`。

## 防风控

- 每账号稳定独立 agent 目录 → 独立 device id，避免「同设备多账号领取」封号。
- 签到幂等（先 `--status`）、账号间抖动、额度 10 分钟缓存。

## 已知待实测

- `auth.usage` 的 `windows` 目前留空，仅给 `balance`/`plan`（字段语义以实机为准，后续可补进度条）。
- `howtocode` 在插件宿主（Bun）内的子进程解析：Windows 依赖 `howtocode.cmd` 在 PATH；如缺失可设 `HOWTOCODE_BIN`（后续支持）。
