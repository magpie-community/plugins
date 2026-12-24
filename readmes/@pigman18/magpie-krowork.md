# KroWork

> npm 包名：`@pigman18/magpie-krowork`

[OpenCode](https://opencode.ai) / [magpie](https://usemagpie.ai) provider 插件：把 **Krow（KroWork）** 账号变成 Magpie 上可用的模型。

插件直接对接 Krow 的 Keycloak 登录与云端模型网关，**不需要本地安装或运行 krow-app / krow-server**。

> 非官方插件。请只使用你自己的 Krow 账号，并遵守 Krow 的服务条款与风控规则。

## 安装

```sh
magpie plugin add @pigman18/magpie-krowork
# 或从 GitHub 安装：magpie plugin add github:pigman18/magpie-krowork
magpie plugin login krowork
```

登录时选择：

- **邮箱密码登录（Email & password）**：输入 Krow 账号邮箱与密码。
- **手机验证码登录（SMS code）**：输入 11 位中国大陆手机号，插件发送短信验证码，填入收到的 6 位验证码完成登录。

再次执行 `magpie plugin login krowork` 可以添加更多账号；同一账号（相同 `accountId + uid`）会由 Magpie 合并，不会产生重复条目。

## 能力

- **两种登录方式**：邮箱密码 + 手机短信验证码；纯 Node `fetch` + Keycloak PKCE（S256），无需浏览器自动化。
- **多账号**：登录结果写入 Magpie 账号存储，由宿主按账号路由/故障转移；插件每次都从 `getAuth()` 读取当前账号，不把某个账号的 token 缓存在模块全局。
- **Token 续期**：`auth.refresh` 使用 Keycloak `refresh_token` 续期，refresh token 轮换并做单飞去重，避免并发消耗同一个 refresh token。`id_token` 有效期 30 分钟，refresh token 有效期 7 天。
- **模型**：使用 Krow model-map 的槽位（默认 `cn` 区）：`krow-model-1`、`krow-model-n`、`krow-model-i`、`krow-model-j`、`krow-model-k`、`krow-model-l`、`krow-model-m`。登录后按 `GET https://llm.krowork.com/config/model-map` 动态刷新名称、上下文窗口与工具/多模态能力。
- **图片输入**：Krow model-map v19 把 `DeepSeek V4.1 Flash` 标为不支持图片，但实测该模型能直接理解 OpenAI `image_url` 内容（2026-12-15 实测红色 PNG 正确回答 Red）；插件对该模型覆盖了图片能力，避免 Magpie 网关先把图片转成文字。
- **聊天转发**：`POST https://llm.krowork.com{proxy_path}/chat/completions`，请求体里的 `model` 与 `X-MODEL` 都写实际 `model_id`；`Authorization: Bearer <id_token>`；`X-Device-Id = sha256(MachineGuid)`（与官方 krow-server 一致）；SSE 原样透传。
- **额度（usage）**：`GET https://api.krowork.com/krow/commerce/credit/balance`，展示「积分合计」和每个积分项（每日签到 / 免费试用等）的余额、已用比例与过期时间。
- **每日签到（checkin）**：`GET /krow/commerce/checkin/status` 查询，`POST /krow/commerce/checkin/claim` 领取（默认每天 200 积分）。重复领取时接口返回 HTTP 200 + `status: 40901`（已领取），插件报成 `done`。Magpie 会在开启签到后每天为每个账号调用一次。

## 模型与路由

Krow 的 model-map 把槽位映射到实际模型与代理路径，例如：

| 槽位 | 模型 | 代理路径 |
|---|---|---|
| `krow-model-n` | DeepSeek V4.1 Flash | `/deepseek/v2` |
| `krow-model-1` | DeepSeek V4 Pro | `/deepseek/v2` |
| `krow-model-i` | Qwen 3.8 Max | `/ks/v1` |
| `krow-model-j` | Qwen 3.8 Flash | `/ks/v1` |
| `krow-model-k` | GLM 5.3 | `/ks/v1` |
| `krow-model-l` | GLM 5.3 Flash | `/ks/v1` |
| `krow-model-m` | Kimi K3 | `/ks/v1` |

当前仅接入 `provider_type: "openai-chat"` 的模型；`anthropic` / `dashscope` / `openai`（Responses）与图像/特效模型暂未接入。

### 图片能力实测（cn 槽位，2026-12-15）

点击「重新获取模型」时，插件会按官方 model-map 的 `model_id` 取能力；只有实测与官方不符的模型才走覆盖表（目前只有 DeepSeek V4.1 Flash）。

| 槽位 | 模型 | 官方 model-map | 上游实测（红/蓝图） | 插件声明 |
|---|---|---|---|---|
| `krow-model-n` | DeepSeek V4.1 Flash | 不支持图片 | **Red / Blue 均正确** | 图片（覆盖） |
| `krow-model-i` | Qwen 3.8 Max | 支持图片 | Red 正确 | 图片（官方） |
| `krow-model-j` | Qwen 3.8 Flash | 支持图片 | Red / Blue 均正确 | 图片（官方） |
| `krow-model-l` | GLM 5.3 Flash | 支持图片 | Red / Blue 均正确 | 图片（官方） |
| `krow-model-m` | Kimi K3 | 支持图片 | Red / Blue 均正确 | 图片（官方） |
| `krow-model-1` | DeepSeek V4 Pro | 不支持图片 | HTTP 500 upstream request failed | 纯文本（官方） |
| `krow-model-k` | GLM 5.3 | 不支持图片 | HTTP 500 upstream request failed | 纯文本（官方） |

静态模型表（未登录或 model-map 拉取失败时）只是兜底；登录后每次刷新都会优先按官方 model-map 的实际模型与能力生成。

## 账号与设备标识

- 账号名（`accountId`）优先使用 OIDC `email`；`uid` 使用 OIDC `sub`。邮箱登录与短信登录同一账号时 `accountId + uid` 相同，Magpie 会合并。
- `X-Device-Id` 使用整机 `sha256(MachineGuid)`，与官方 krow-server 的 `device.id` 一致；不随机生成、不伪造。
- 多账号共享同一台机器的设备标识和出口 IP；服务端的多账号/风控策略未验证，请自行控制并发与请求量。

## 环境变量（可选）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `KROW_AUTH_BASE_URL` | `https://auth.krowork.com` | Keycloak 地址 |
| `KROW_OIDC_REALM` | `krow` | realm |
| `KROW_OIDC_CLIENT_ID` | `krow-website` | public client id |
| `KROW_REDIRECT_URI` | `https://krowork.com/zh/index` | OIDC redirect_uri（只作为协议参数，不会真的跳转） |
| `KROW_LLM_BASE_URL` | `https://llm.krowork.com` | 模型网关 |
| `KROW_API_BASE_URL` | `https://api.krowork.com` | 积分接口 |
| `KROW_DEVICE_ID` | — | 仅测试/排障时覆盖设备 ID |
| `KROW_USER_AGENT` | `AsyncOpenAI/Python 2.30.0` | 上游 User-Agent |

插件选项 `region` 可设为 `cn`（默认）或 `global`；账号 metadata 中的 `region` 优先。

## 安全说明

- 插件不读取本地 krow-app 的 `credentials.bin`，也不要求本机已登录；账号凭据只存在 Magpie 自己的账号存储中。
- 插件不会把 `x-magpie-*`、`authorization`、`x-api-key`、`cookie` 等宿主内部头转发给 Krow。
- 请勿提交 `secrets.local.json`、`*.local.json`、`research/raw/` 等本地测试文件；本仓库的 `.gitignore` 已排除它们。

## 测试

```sh
node --test test/plugin.test.mjs
```

测试使用本地假 Keycloak / 假模型网关 / 假积分接口，覆盖：

- 邮箱密码登录、短信验证码登录与错误输入
- refresh token 轮换与并发单飞
- 槽位 → 实际 `model_id` / `proxy_path` 路由
- 请求头覆盖与内部头清理、SSE 流透传
- 模型目录刷新与 fallback 标记
- usage 积分窗口与北京时区换算
- `sha256(MachineGuid)` 设备 ID

## 每日签到

官网 Dashboard 的 **Earn Credits** 页面（`https://krowork.com/dashboard/#/credits/member/earn`）实现了每日签到；接口来自其前端 bundle：

- `GET https://api.krowork.com/krow/commerce/checkin/status`，头 `X-User-Timezone: <系统时区>`，返回 `canClaim`、`claimedToday`、`credits`、`consecutiveDays` 等。
- `POST https://api.krowork.com/krow/commerce/checkin/claim`，同样带时区头，成功返回 `credits`、`totalCredits`、`expireTime`、`consecutiveDays`；重复领取返回 `status: 40901`（已领取）。

插件通过 Magpie 的 `auth.checkin` 钩子接入：未领取时领取并报 `claimed`，已领取报 `done`，没有活动报 `inactive`。在 Magpie 的 设置 → 用量 → 插件 中开启该账号的签到后，Magpie 会每天调用一次。

## 已知限制

- 仅支持 `provider_type: "openai-chat"` 的模型。
- Keycloak 若出现滑块/图形验证码或二次验证，纯 HTTP 流程可能需要改成浏览器登录或手动粘贴 token。
- OpenCode 2.x 的 `opencode2.mjs` 适配壳不注册 refresh，`id_token` 过期后可能需要重新登录；Magpie 1.x 宿主会按 `expires` 自动调用 `auth.refresh`。
- model-map 缓存 10 分钟；上游版本/`proxy_path` 变更后最多 10 分钟内仍可能使用旧槽位映射。
- 多账号共享整机 `sha256(MachineGuid)` 设备标识，服务端风控策略未验证。

## License

MIT
