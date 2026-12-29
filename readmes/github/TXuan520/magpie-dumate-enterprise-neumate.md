# magpie-dumate-enterprise

把 **百度搭子企业版（DuMate Enterprise）** 的租户资源点接入 Magpie / OpenCode 的 provider 插件。

`0.2.0` 按 DuMate Desktop 1.0.105 的实际请求协议更新，支持当前企业租户模型目录中的 11 个模型，并保留桌面端登录态复用、余额查询和用量统计。

## 0.2.0 更新

- 网关路径从旧的 `/gateway/apis/ais-v2` 更新为当前客户端使用的 `/gateway/apis/v1`。
- 请求补齐企业版新模型依赖的账号、设备、租户和链路追踪上下文。
- 模型目录从旧的 6 个更新为以下 11 个：

  - `kimi-k3.2-flash` — Kimi K3.2 Flash
  - `minimax-m4` — MiniMax-M4
  - `ernie-v55-flash-preview` — ERNIE-5.5 Flash Preview
  - `glm-54` — GLM-5.4
  - `qwen4-max` — Qwen-4 Max
  - `kimi-k31` — Kimi-K3.1 Pro
  - `glm-53` — GLM-5.3
  - `glm-53-flash` — GLM-5.3 Flash
  - `deepseek-v4-pro` — DeepSeek-V4 Pro
  - `deepseek-v41-flash` — DeepSeek-V4.1 Flash
  - `qwen38-flash` — Qwen-3.8 Flash

`0.2.0` 已在 DuMate Desktop 1.0.105.704 上通过 Magpie 的 `/v1/chat/completions` 对 11 个模型逐一发起最小请求，11/11 返回 HTTP 200。模型是否可用仍以各企业租户的 `POST /v1/model/list-all` 为准。

旧版只内置 6 个模型，并继续向新模型发送 `ais-v2` 时期的精简请求。新版模型通常因此返回 `400 required headers invalid`；把模型 ID 改为 `glm-5.4` 一类的显示名则会返回 `404 invalid_model`。插件实际使用的 ID 是表中的短横线形式。

Magpie 会把「插件提供的模型目录」和「当前启用模型」分开保存。本插件提供上面 11 个候选模型；`/v1/models` 只显示你在 Magpie 里实际勾选的模型。找不到某个新模型时，先在 DuMate 企业版的模型选择里加入它；它没有出现在候选列表里才是插件目录过旧。

## 协议链路

```text
企业 Cookie (dumate_enterprise_sessionid)
  -> GET  https://<租户域名>/api/dumate-enterprise/app/v1/user
  -> GET  https://<租户域名>/api/dumate-enterprise/app/v1/user_token
  -> POST https://dumate-svc.baidu.com/gateway/apis/v1/chat/completions
       Authorization: Bearer <token>
       X-Dumate-Prd-Source: enterprise
       X-Dumate-Tenant-Id: <tenantId>
       X-Dumate-Account-Id: <userId>
       X-Appbuilder-Dumate-Account-Id: <accountId>
       X-Dumate-Device-Id: <deviceId>
       X-Dumate-Request-Id: <uuid>
       Traceparent: <W3C trace context>
```

JSON 请求还会补充桌面客户端使用的 `extra_parameters.request_source` 和 `extra_parameters.user_domain_id`。插件只补齐原请求中缺少或需要覆盖的上下文，保留 OpenAI 兼容调用的其余参数。

与个人版 [magpie-dumate](https://github.com/R227BOUT/magpie-dumate) 的主要差异：

| 项目 | 个人版 | 企业版 |
|---|---|---|
| Cookie | 多条百度账号 Cookie | 单条 `dumate_enterprise_sessionid` |
| 租户 API | `console.bce.baidu.com` | `<租户域名>/api/dumate-enterprise/app` |
| Token | `/api/dumate/app/token/get` | `/api/dumate-enterprise/app/v1/user_token` |
| 对话网关 | `/gateway/apis/v1` | `/gateway/apis/v1`，另带企业账号与设备上下文 |
| 额度 | 订阅积分 | `users/{bceUserId}/info` 中的企业个人限额与调用统计 |
| 签到 | `points/loginBonus` | 无；资源点由企业共享池提供 |

企业版消耗的是企业共享资源池。`userCredits` 是管理员给成员设置的个人消耗限额；个人限额尚有余量时，共享池耗尽也会导致调用失败。企业后台保留成员用量与审计记录。

## 安装

发布到 npm 后，可以直接安装：

```powershell
magpie plugin add magpie-dumate-enterprise
magpie plugin login dumate-enterprise
```

仓库给 `magpie-plugin` 主题后，也可以在 Magpie 的 **Plugins → Discover** 中搜索“DuMate”或“百度搭子”。仓库根目录的 `package.json`、`index.mjs` 和 `icon.png` 就是 Magpie 插件所需的完整源码。发布页同时提供 `magpie-dumate-enterprise-0.2.0.tgz`，用于离线安装或其他支持 npm 包的安装流程。

也可以直接从 GitHub 安装当前维护仓库：

```powershell
magpie plugin add github:TXuan520/magpie-dumate-enterprise-neumate
```

## 登录

### 1. 复用桌面端登录态（推荐）

安装并登录 DuMate 企业版桌面客户端。Magpie 会自动读取本机 `auth.json`，使用同目录的 `.cookie-key` 解密 Cookie，再调用 `/v1/user` 验证租户身份。

插件只读客户端文件，不会修改它们。客户端重新登录后，插件会跟随新的登录态。默认数据目录是：

```text
%APPDATA%\qianfan-desktop-app
```

可以用 `DUMATE_USER_DATA_DIR` 指定其他数据目录。

### 2. 粘贴 `auth.json` 或文件路径

在 Magpie 的企业版登录框里填写 `file:` 路径：

```text
file:C:\Users\<用户名>\AppData\Roaming\qianfan-desktop-app\auth.json
```

也可以粘贴 `auth.json` 的完整 JSON。Cookie 使用 `.cookie-key` 中的 32 字节 AES-256-GCM 密钥解密，密钥按以下顺序读取：

1. 粘贴 JSON 中的 `_cookieKeyBase64`
2. 环境变量 `DUMATE_COOKIE_KEY_BASE64`
3. `auth.json` 同目录的 `.cookie-key`

Magpie 会把这类登录输入框标为“验证码”，并显示“请在浏览器中完成登录”。这是 Magpie 对 code 登录方式的固定界面文案；本插件不需要浏览器，也不会索取验证码。

## 设备上下文

DuMate 1.0.105 的新模型要求发送桌面客户端的设备 ID。插件默认只读以下文件：

```text
%APPDATA%\qianfan-desktop-app\qianfan_desk_xdg\data\sts\device_id.json
```

跨机粘贴登录时，可通过环境变量提供同一个字段：

```powershell
$env:DUMATE_DEVICE_ID = "1|windows.<设备 ID>"
```

设备 ID、Cookie 和 token 仅用于向 DuMate 的租户接口及网关发起请求，不会被写进仓库或插件日志。发布包和源码中不包含任何账号凭据。

## 额度与用量

`/v1/user` 用于探测 `tenantId`、`userId` 和显示名；随后：

```text
GET {TENANT_API}/users/{bceUserId}/info
```

返回个人资源点限额及今日、本月调用统计。企业版没有个人版每日签到入口，因此插件不实现 `checkin` hook。

## 已知边界

- 当前设备 ID 读取和请求头适配按 Windows 版 DuMate Desktop 1.0.105 实测；其他平台或新客户端版本若改变请求协议，需要重新验证。
- 缺少设备上下文时，新模型可能被服务端拒绝并返回 `required headers invalid`。
- 模型目录来自当前企业租户。管理员调整模型授权后，租户实际列表可能变化。
- 企业版 Cookie 会在过期或重新登录后变化。桌面端来源会自动跟随；手工来源需要重新粘贴。
- 推理模型的思维链和正文共用 `max_tokens`。预算太小时可能只有推理内容、正文为空并返回 `finish_reason=length`。
- 本插件不是百度官方产品，仅供接入自己有权使用的企业资源点。使用时应遵守所属企业的账号、数据与审计规范。

## 开发与验证

需要 Node.js 18 或更高版本：

```powershell
npm run check
npm test
```

测试只覆盖离线逻辑，不读取真实 Cookie，也不会调用模型。真实连通性验证需要在本机有有效企业登录态：

1. 启动 Magpie。
2. 调用 `/v1/models`，确认能看到 11 个 `dumate-enterprise/...` 模型。
3. 对每个新模型发送一条最小文本请求，确认返回 HTTP 200。

## License

MIT
