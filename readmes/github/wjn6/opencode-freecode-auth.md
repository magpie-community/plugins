# opencode-freecode-auth

Freecode 供应商插件，适用于 **magpie** / **Agent2API** / **OpenCode**。
把 freecode 账号的云端推理（`api.freecode.sh`）接成标准 provider，任何 Agent 都能用。

## 能力

| 项 | 说明 |
|---|---|
| 对话 | Anthropic Messages 协议，流式与非流式 |
| 模型目录 | 从 `funded-models` 实时拉取，带 5 分钟缓存 |
| 登录 | 浏览器设备码授权，或粘贴 access token |
| 续期 | `refresh_token` 自动换票，宿主后台钩子 + 请求内兜底 |
| 额度 | `workspace/usage` 的今日已用百分比（与官方卡片一致） |
| 多账号 | 每账号独立 DPoP 密钥与设备身份 |

## 安装

```sh
# magpie
magpie plugin add ./opencode-freecode-auth

# Agent2API：走脚本插件接口（不是 WASM 安装）
curl -X POST http://127.0.0.1:3065/api/plugins/scripts/install \
  -H 'content-type: application/json' \
  -H 'authorization: Bearer <网关Key>' \
  -d '{"source":"github:wjn6/opencode-freecode-auth","trusted":true}'
```

`trusted: true` 是必填项，缺了会报「必须确认信任来源」。

## 添加账号

面板里选 **浏览器授权（设备码）**：插件返回授权链接，你在浏览器确认后自动完成。
或用 **Freecode access token** 粘贴已有 token。

一次导入完整凭据（可避免首请求重新派生密钥）：

```json
{
  "provider": "freecode",
  "methodIndex": 0,
  "inputs": {
    "key": "<accessToken>",
    "refreshToken": "<refreshToken>",
    "dpopJwk": "{\"kty\":\"EC\",\"crv\":\"P-256\",\"x\":\"...\",\"y\":\"...\",\"d\":\"...\"}",
    "machineSeed": "{\"machineId\":\"...\",\"uuid\":\"...\"}",
    "installation": "<uuid>"
  }
}
```

## 协议要点

逆向自 freecode 桌面端 `local/runtime.mjs`，实现时以下几条缺一不可：

| 要求 | 不满足的后果 |
|---|---|
| DPoP proof 带 `ath = base64url(sha256(access_token))` | 一律 401 |
| 设备注册打 `GET https://api.freecode.sh/api/auth/get-session`（**apiOrigin**，不是 authOrigin） | 推理 403 `device_verification_required` |
| `x-freecode-machine-identity` 的 `quality` 为 `strong`，且注册与推理必须同一份 | 同上 |
| `baseURL` 自带 `/v1`（AI SDK 只追加 `/messages`） | 404 |
| authorize 的 callback 返回 `type: "success"` | 宿主报 `Sign-in was not completed` |
| oauth 凭据的 `expires` 必须是有限数、`access`/`refresh` 必须是字符串 | 宿主报 `invalid OAuth credentials` |

### 宿主 fetch 上下文

Agent2API 的 `fetch` 依赖 AsyncLocalStorage 里的 provider 上下文：

```js
const inherited = scope.getStore()
if (!inherited) throw new Error("Plugin network access requires a provider context")
```

Bun 不会把该上下文带过 `setTimeout` 边界，所以设备码轮询必须在 `authorize` 里
把 `fetch` 捕获下来传进去，否则每次轮询都会失败并最终报 `expired_token`。

## 端点

```
设备注册  GET  https://api.freecode.sh/api/auth/get-session
推理      POST https://api.freecode.sh/api/workspace/inference/v1/messages
模型目录  GET  https://api.freecode.sh/api/workspace/funded-models
额度占比  GET  https://api.freecode.sh/api/workspace/usage
并发槽位  GET  https://api.freecode.sh/api/workspace/account-slots/status
设备码    POST https://auth.freecode.sh/api/auth/device/code
续期      POST https://auth.freecode.sh/api/auth/oauth2/token
```

## 实测限制（2026-12-26）

目录里声明的是实测值，不是猜的：

| 项 | 值 | 测法 |
|---|---|---|
| 上下文 | `1,048,576` | 输入约 1.04M 正常，超出返回 413 `bigger than the model accepts` |
| 输出 | `32768` | 请求 32768/65536/131072，均只返回 32768 且 `finish=length` |
| 工具数量 | ≥1024 无上限 | 16/64/256/512/1024 个工具均能精确选中目标 |

测输出上限要用**无法跳号作弊**的任务（逐行递增数字、逐行 SQL），
并读 `finish_reason`：只有 `length` 证明触顶，`stop` 只是模型自己收尾。

工具调用返回结构：

```json
{"finish_reason":"tool_calls",
 "tool_calls":[{"id":"call_...","type":"function",
   "function":{"name":"get_weather","arguments":"{\"city\": \"北京\"}"}}]}
```

## 关于 429 与登录态

`quota_exceeded: 登录态 has no remaining quota` 表示配额挂在**当前 access token** 上，
不是账号或设备。重新授权拿到新 token 即可恢复；同一账号在官方客户端持有另一枚
token，互不影响。高强度长输出压测容易把这枚 token 打满，测完记得重新授权。

### 额度显示

官方客户端卡片上的百分比来自 `usage.today.usedRatio`：

```json
{"usage":{"today":{"usedRatio":0.0189,"resetsAt":"2026-12-26T14:34:46.224Z"},
          "activity":{"windowDays":30,"days":[{"day":"2026-12-26","active":true,"tokens":0}]}}}
```

`usage` 钩子同时报两项窗口：

| 窗口 | 含义 |
|---|---|
| 今日额度 | `usedRatio` 换算的剩余百分比，与官方一致 |
| 并发槽位 | `account-slots` 的并发上限与在线数，不是用量配额 |

`account-slots` 是「同时在跑的请求数」，不随用量减少；早前误用它当额度，
才会出现 `3/3 slots` 看着像余额却一直不变的情况。

## 设备身份

每个账号一份随机 seed（machineId / uuid / serial / hostname / MAC），
不读取本机真实硬件标识，账号之间互不牵连。seed 存在账号 secret 里，
同一账号始终是同一台「设备」。

## 目录

```
opencode-freecode-auth/
├─ package.json
├─ index.mjs            provider / auth.loader / usage / refresh / models
├─ lib/freecode.mjs     DPoP(ath) · 设备身份 · 端点 · 设备码 · 续期
└─ test/
   ├─ paths.mjs         端点连通性
   ├─ live.mjs          按宿主契约驱动插件
   ├─ oauth-shape.mjs   凭据结构校验
   ├─ out-ceiling.mjs   输出上限
   └─ ...
```

## 自测

```sh
node test/paths.mjs     # 直连验证 get-session / funded-models / inference
node test/live.mjs      # 按宿主契约驱动插件
```

## 已知边界

- `/usage` 需要浏览器会话 cookie，不接受 DPoP token（返回 401）；额度改走 `workspace/usage`
- 推理端点强制设备验证，纯 token 无法绕过；本插件通过固定设备身份满足它
- `account-slots` 是并发槽位，不是用量配额；额度百分比走 `workspace/usage`

## 许可

MIT
