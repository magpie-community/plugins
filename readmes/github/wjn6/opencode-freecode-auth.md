# opencode-freecode-auth

Freecode 供应商插件，适用于 **magpie** / **Agent2API** / **OpenCode**。
把 freecode 账号的云端推理（`api.freecode.sh`）接成标准 provider，任何 Agent 都能用。

## 能力

| 项 | 说明 |
|---|---|
| 对话 | Anthropic Messages 协议，流式与非流式 |
| 模型目录 | 从 `funded-models` 实时拉取，带 5 分钟缓存 |
| 额度 | `account-slots/status`，显示免费槽位剩余 |
| 续期 | `refresh_token` 自动换票，宿主后台钩子 + 请求内兜底 |
| 多账号 | 每账号独立 DPoP 密钥与设备身份 |

## 安装

```sh
# magpie
magpie plugin add ./opencode-freecode-auth

# Agent2API：走脚本插件接口（不是 WASM 安装）
curl -X POST http://127.0.0.1:3065/api/plugins/scripts/install \
  -H 'content-type: application/json' \
  -H 'authorization: Bearer <你的网关 Key>' \
  -d '{"source":"file:/绝对路径/opencode-freecode-auth","trusted":true}'
```

## 添加账号

在「账号 → 添加」里选 Freecode，粘贴 access token。

多字段一次导入（推荐，可避免首请求生成新密钥）：

```json
{
  "provider": "freecode",
  "methodIndex": 0,
  "inputs": {
    "key": "<accessToken>",
    "refreshToken": "<refreshToken>",
    "dpopJwk": "{\"kty\":\"EC\",\"crv\":\"P-256\",\"x\":\"...\",\"y\":\"...\",\"d\":\"...\"}",
    "machineSeed": "{\"machineId\":\"...\",\"uuid\":\"...\",...}",
    "installation": "<uuid>"
  }
}
```

只给 `key` 也能用：插件会自动派生密钥与设备身份并回写。

## 协议要点

逆向自 freecode 桌面端 `local/runtime.mjs`，实现时以下四条缺一不可：

| 要求 | 不满足的后果 |
|---|---|
| DPoP proof 带 `ath = base64url(sha256(access_token))` | 一律 401 |
| 设备注册打 `GET https://api.freecode.sh/api/auth/get-session`（**apiOrigin**，不是 authOrigin） | 推理 403 `device_verification_required` |
| `x-freecode-machine-identity` 的 `quality` 为 `strong`，且注册与推理必须同一份 | 同上 |
| `baseURL` 自带 `/v1`（AI SDK 只追加 `/messages`） | 404 |

## 端点

```
设备注册  GET  https://api.freecode.sh/api/auth/get-session
推理      POST https://api.freecode.sh/api/workspace/inference/v1/messages
模型目录  GET  https://api.freecode.sh/api/workspace/funded-models
额度槽位  GET  https://api.freecode.sh/api/workspace/account-slots/status
续期      POST https://auth.freecode.sh/api/auth/oauth2/token
```

## 设备身份

每个账号一份随机 seed（machineId / uuid / serial / hostname / MAC），
不读取本机真实硬件标识，账号之间互不牵连。
seed 存在账号 secret 里，同一账号始终是同一台「设备」。

## 目录

```
opencode-freecode-auth/
├─ package.json
├─ index.mjs            provider / auth.loader / usage / refresh / models
├─ lib/freecode.mjs     DPoP(ath) · 设备身份 · 端点 · 续期
└─ test/
   ├─ live.mjs          本地驱动全链路
   └─ paths.mjs         端点连通性
```

## 自测

```sh
node test/paths.mjs    # 直连验证 get-session / funded-models / inference
node test/live.mjs     # 按宿主契约驱动插件
```

## 已知边界

- `/usage` 需要浏览器会话 cookie，不接受 DPoP token（返回 401），额度改走 `account-slots`
- 推理端点强制设备验证，纯 token 无法绕过；本插件通过固定设备身份满足它

## 许可

MIT
