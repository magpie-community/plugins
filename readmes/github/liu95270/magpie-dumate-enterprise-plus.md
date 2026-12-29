# magpie-dumate-enterprise-plus（百度搭子企业版增强版）

把**百度搭子企业版（DuMate Enterprise）**的租户资源点接入 Magpie / OpenCode 的 provider 插件。
协议于 2026-11-03 对某企业租户实测打通（HTTP 200，含流式 SSE），适用于任意企业租户成员账号。


> 本仓库基于开源插件 [niyoh120/magpie-dumate-enterprise](https://github.com/niyoh120/magpie-dumate-enterprise)（MIT）修改维护。
> 与原版的区别：模型列表按租户动态拉取（不再写死 6 个）、自动按 Chat / Anthropic Messages / Responses 分流、修复 BC-*（Bedrock）推理参数报错、每个安装自生成独立设备 ID。原版请勿与本增强版同时开启。

## 已验证协议

```
企业 Cookie (dumate_enterprise_sessionid, 域 <租户域名>)
  → GET  https://<租户域名>/api/dumate-enterprise/app/v1/user       身份探测（tenantId / userId）
  → GET  https://<租户域名>/api/dumate-enterprise/app/v1/user_token  换 Bearer token（约 6h 有效）
  → POST https://dumate-svc.baidu.com/gateway/apis/ais-v2/chat/completions
       Header: Authorization: Bearer <token>
       Header: X-Dumate-Prd-Source: enterprise
       Header: X-Dumate-Tenant-Id: <tenantId>   （从 /v1/user 的 tenantId 字段获取）
       Body:   OpenAI 兼容 chat.completions
```

企业网关 `ais-v2` 按**模型协议**分流到不同引擎与路径，插件据此为每个模型声明对应的 AI SDK 包
（见 [magpie 文档·模型使用的 API](https://usemagpie.ai/docs/zh/plugins)）：

| apiProtocol | AI SDK 包 | 网关路径 | 说明 |
|---|---|---|---|
| `openai` | `@ai-sdk/openai-compatible` | `/chat/completions` | DeepSeek、Kimi、GLM、Qwen 等 |
| `anthropic` | `@ai-sdk/anthropic` | `/messages` | BC-* 系列 |
| `openai_responses` | `@ai-sdk/openai` | `/responses` | BG-* 系列 |

网关强制校验客户端协议与模型引擎是否匹配：用 chat 协议打 BC-*（Anthropic 引擎）或 BG-*
（OpenAIResponses 引擎）会返回 400 `client protocol "openai" cannot hit "Anthropic" engine`。
因此插件 `provider.models` 从租户 `POST /v1/model/list-all` **动态拉取**模型，按各自
`apiProtocol` 映射到正确 SDK 包，而不是写死清单。

> 网关对 `/messages`、`/responses` 两类模型强制要求 `X-Dumate-Device-Id` 请求头
> （缺失报 `required headers invalid`）。插件为**每个安装**自动生成一个稳定的设备 ID
> （`1|magpie.<uuid>`，存于 `~/.config/magpie/plugin-data/magpie-dumate-enterprise/device-id.json`），
> **不复用、也不读取**百度搭子桌面客户端的本机设备 ID——插件要分发给他人使用，每台机器、
> 每个安装各自持有一个独立身份。可用环境变量 `DUMATE_PLUGIN_DEVICE_ID` 覆盖，
> 用 `DUMATE_PLUGIN_DATA_DIR` 改存放目录。

> 推理参数约束（2026-12-29 实测）：BC-* 上游（Bedrock）不支持
> `thinking.type = "enabled"`（报 `"thinking.type.enabled" is not supported for this model`），
> 只接受 `thinking: { type: "adaptive" }` 配合 `output_config.effort`（取值 `low/medium/high/xhigh/max`）；
> BG-* 的 `reasoning.effort` 同样只接受 `low/medium/high/xhigh/max`。插件在 loader 的 `fetch` 里统一改写
> 请求体（`rewriteRequestBody`），把 `enabled`/预算令牌改写为 `adaptive`，并把 `none`/`minimal`
> 等非法档位去掉（交回模型默认），保证客户端任何推理档位设置都能正常对话。

与个人版（[magpie-dumate](https://github.com/R227BOUT/magpie-dumate)）的差异：

| | 个人版 | 企业版 |
|---|---|---|
| Cookie | 多条百度账号 Cookie（bce-sessionid 等） | 单条 `dumate_enterprise_sessionid` |
| 租户 API | `console.bce.baidu.com/api/dumate/...` | `<租户域名>/api/dumate-enterprise/app/...`（租户域名即客户端登录时连接的 `enterpriseApiBaseUrl`） |
| token 端点 | `/api/dumate/app/token/get` | `/api/dumate-enterprise/app/v1/user_token` |
| 对话网关 | `dumate-svc.baidu.com/gateway/apis/v1/chat/completions` | `dumate-svc.baidu.com/gateway/apis/ais-v2/chat/completions`（同域名，路径 ais-v2） |
| 租户头 | 无 | `X-Dumate-Prd-Source: enterprise` + `X-Dumate-Tenant-Id` |
| 额度 | `points/quota_overview`（订阅积分） | `users/{bceUserId}/info`（userCredits 个人限额 + consume 今日/本月调用） |
| 签到 | `points/loginBonus`（+500/日） | 无此机制，资源点由组织购买进共享池 |

> 计费说明：企业版实际扣的是**企业共享资源池**，`userCredits` 是管理员给成员设的个人消耗限额；
> 个人限额未用完但池子耗尽时同样无法调用。企业版后台有按成员的用量统计与审计，请合理使用。

## 租户可用模型（动态拉取）

插件登录后调用 `POST {tenantApi}/v1/model/list-all`（Cookie 鉴权，body `{}`）拉取该租户的
全部模型，结果缓存 10 分钟。实测某企业租户返回 **33 个**模型：11 个 `openai`、
10 个 `anthropic`（BC-*）、12 个 `openai_responses`（BG-*），均 `enabled` 且 `Running`。

接口不可达时回退到 6 个已验证的 OpenAI chat 模型（kimi-k31、glm-53、glm-53-flash、
deepseek-v4-pro、deepseek-v41-flash、qwen38-flash），并在 magpie 界面标注「回退」原因。
实际清单以你的租户 `model/list-all` 返回为准（管理员可在企业平台调整模型接入）。

## 安装

```powershell
magpie plugin add github:liu95270/magpie-dumate-enterprise-plus
magpie plugin login dumate-enterprise
```

> 安装后在供应商「百度搭子企业版增强版」里登录（推荐直接复用本机百度搭子企业版桌面客户端登录态），
> 模型列表会自动从租户拉取。修改本插件代码后，在插件页把它「关闭 → 打开」即可让 Magpie 重新加载。

## 登录方式

1. **桌面端登录态复用**（推荐）：解密本机 `qianfan-desktop-app/auth.json`（企业登录后
   `activeProviderType: "enterprise"`），自动读取 `enterpriseApiBaseUrl`、解密 `cookies`
   （AES-256-GCM，密钥在 `.cookie-key`），并调用 `/v1/user` 探测 `tenantId`——只读，不写任何文件。
   客户端重新登录后，插件 refresh 会自动跟随新 Cookie。
2. **粘贴 auth.json 内容**（跨机/免装客户端场景）：把 `auth.json` 的完整 JSON 粘贴到登录框，
   插件自动从 `enterpriseApiBaseUrl` 计算租户 API 基址、从 `bceUserId` 计算 userId、解密 cookies、
   探测 `tenantId` 并完成登录。`.cookie-key` 的提供方式三选一：
   a. 在粘贴的 JSON 顶层加一行 `"_cookieKeyBase64": "<.cookie-key 内容转 base64>"`
   b. 环境变量 `DUMATE_COOKIE_KEY_BASE64`
   c. 与 `auth.json` 在同一台机器时插件自动从同目录读取

   也支持直接给路径：`file:C:\Users\me\AppData\Roaming\qianfan-desktop-app\auth.json`
   （省去粘贴长 JSON，插件从该文件同目录读 `.cookie-key`）。

   > 输入框在 magpie 界面里被统一标为「验证码」、标题写「请在浏览器中完成登录」——这是 magpie
   > 对 code 类登录方式的固定文案（同类插件如 magpie-codebuddy-import 也一样），无需浏览器、
> 直接粘贴 JSON 或 `file:` 路径后点「完成登录」即可。

自定义数据目录：环境变量 `DUMATE_USER_DATA_DIR`。
其他租户手动登录时用 `tenantApi=` 内联参数或环境变量 `DUMATE_ENTERPRISE_API` 指定基址。

## 已知边界

- 推理模型的思维链与正文共用同一个 `max_tokens` 配额，预算给太小会空正文 + finish_reason=length（上游特性）。
- 企业版无每日签到，插件故意不实现 checkin hook。
- Cookie 失效（约几周）需重开客户端重登（desktop 来源自动跟随）或重新粘贴（manual 来源）。
- 本插件未经官方授权，仅供学习研究；调用消耗的是企业资源池并有审计记录，请遵守公司使用规范。

## License

MIT
