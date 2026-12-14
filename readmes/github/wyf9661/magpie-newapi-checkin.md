# magpie-newapi-checkin

Magpie 的 NewAPI 多站点管理插件。它是一张站点管理中心，但**每个站点仍对应一个独立的 Magpie 原生 custom provider**，使用各自的 `providerId`、API key、模型列表和路由组成员，不把多个站点合并到同一个 provider。

## 能力

- **站点登记与 CRUD**：安全保存管理凭据、路由 API key、用户 ID、签到/路由开关、限时额度设置、代理和签到时段。改 URL、用户 ID 或 provider ID 必须用新站点登记，避免原地改绑。
- **每站独立路由 provider**：计划 / 手动 ensure / 自动 ensure；校验 `/api/user/self` 身份与配置的 `userId`，只通过 Magpie CLI 创建、关停和更新 provider。绝不直接重写 `providers.json`。
- **安全 key 同步**：优先使用显式配置的推理 `apiKey`；否则只读取已有 token 列表/reveal。当前 key 仍对应启用 token 时不动；没有明确唯一 key 时拒绝自动写入。`accessToken`（含 `nap_` 系统令牌）绝不会被当成推理 key。
- **签到与余额**：每日签到先 GET 状态，只有收到成功且明确“今日未签”状态才 POST；支持 Turnstile 求解服务。读取账号余额、签到奖励及结果历史。
- **临时额度**：每 5 分钟识别 `grants` 与 NewAPI `active_bonus/latest_bonus`。仅在 `routeEnabled: true` 且新鲜额度达到阈值时控制其专属 provider；不碰路由组、权重或顺序，不覆盖用户手动开启的豁免状态。
- **公告**：读取公开 `/api/notice`，建立初始基线并对变化去重保存。公告按不可信文本展示，绝不执行 HTML/脚本。
- **只读 MCP 工具**：脱敏列出站点及其 provider、签到、额度状态。

## 安全边界

- 不创建或删除 NewAPI 站点侧的 API token。
- 不发送聊天、completion 或“测活”请求。新增 provider 时，Magpie 会读取其 `/v1/models` 模型目录；这是显式 provider ensure 的目录刷新，不是合成模型请求。
- NewAPI 返回的阿里云/其他 JavaScript 风控页**不会被执行**。若管理接口要求浏览器验证，签到/查询会报告需要人工处理；不会尝试逃逸或模拟浏览器。
- 账号配置、API key、访问令牌及求解器密钥写入权限为 `0600` 的 `accounts.json`；工具结果、状态、公告和日志不回显凭据。
- `providerId` 绑定、站点 URL 或用户 ID 冲突时 fail closed。创建操作先写 pending journal，超时后必须先 reconcile；不会盲目重复创建或自动启用未确认 provider。
- 启用临时额度 provider 时只操作插件自身登记管理权的开关。站点 management `proxy` **只代理插件管理请求**；若模型流量也需代理，先在 Magpie 原生 provider 设置中配置，插件不会把带认证信息的代理 URL 透传到 CLI 参数。

## 配置

路径：`<magpie config>/newapi-checkin/accounts.json`。老版本配置继续原位使用，`state.json`、`history.json`、`claims/` 和站点 ID 不迁移。

```json
{
  "schedule": { "time": "00:05", "timeZone": "Asia/Shanghai" },
  "solver": { "enabled": true, "baseUrl": "https://solver.example", "apiKey": "…", "timeoutSeconds": 60 },
  "accounts": [
    {
      "name": "Example",
      "siteUrl": "https://api.example.com",
      "userId": "123",
      "accessToken": "…",
      "apiKey": "sk-…",
      "providerId": "example",
      "enabled": true,
      "checkinEnabled": true,
      "routeEnabled": true,
      "noticeEnabled": true,
      "tempQuota": false,
      "proxy": "http://user:***@proxy.example:8080"
    }
  ]
}
```

- `accessToken` 用于管理 API（签到、余额、token 列表、身份校验）。`apiKey` 是可选的**模型推理 key**；不提供时插件尝试从站点已有启用 token 中安全选取。
- `routeEnabled` 与 `checkinEnabled` 独立。通过 `newapi_site_add` 添加的站默认 `routeEnabled: true`。为兼容旧配置，原有账号没有 `routeEnabled` 时视为 **unmanaged**：升级不会静默新增 provider 或改变路由；用户可在工具中显式设为 `true`。
- `tokenId` 在站点有多个启用 token 时可指定一个已有 token。指定项无效或无法 reveal 时不修改 provider key。
- `proxy` 仅用于本插件直接访问站点 API；它不能自动成为 Magpie provider 的模型代理。
- `tempQuotaMinUsd` 默认 `$0.50`；`quotaPerUsd` 默认 `500000`。限时额度以站点批次到期时间为准。
- `checkinTime` 可按站点设置签到时刻，如 `"08:00"`；`checkinTimeZone` 可覆盖全局时区。
- `dryRun: true` 禁止签到、求解器、provider 写入与额度开关。

## MCP 管理工具

插件会通过 Magpie 的 plugin-tools MCP 暴露以下工具：

| 工具 | 作用 |
|---|---|
| `newapi_sites` | 脱敏站点与 provider 总览 |
| `newapi_site_add` | 添加站点并立即安全计划/ensure 独立 provider |
| `newapi_site_update` | 修改站点设置；重要凭据或路由开关变化时重新 ensure |
| `newapi_site_remove` | 需 `confirm=true`；只注销管理账号，不删 native provider、keys、路由或历史 |
| `newapi_provider` | `plan`、`ensure`、`reconcile`；reconcile 始终保持 off，后续需显式 ensure |
| `newapi_checkin` | 单站立即补签，已有确定结果不重复领取 |
| `newapi_refresh` | 只读刷新签到状态与余额 |
| `newapi_notices` / `newapi_notices_read` | 读取公告文本/变化并标记已读 |

新增 provider 需同时满足：管理身份匹配、provider ID 空闲、推理 key 明确、站点绑定无冲突。新 provider 先关闭，写入并回读 key，再启用模型目录刷新；刷新和配置成功后才按路由/临时额度策略开启。异常进入可审查的 pending 状态。

## 手动运维入口

在 Magpie 容器里运行：

```sh
magpie-bun manager.mjs status
magpie-bun manager.mjs checkin <providerId|--all>
magpie-bun manager.mjs refresh <providerId|--all>
magpie-bun manager.mjs history 20
```

补签不看签到时段、不耗自动重试预算、不改 provider 或临时额度开关。`run-now` 文件可触发一轮状态/签到同步。

## 安装与更新

保留已有插件 spec、状态目录与站点数据，不需要迁移包名：

```sh
magpie plugin add github:wyf9661/magpie-newapi-checkin
```

若已安装，Magpie 的插件更新机制按该插件的 `autoUpdate` 配置更新。管理 provider 仍使用原生 Magpie CLI 和写入锁；本插件只写自己的 `newapi-checkin/` 目录。

## 开发验证

```sh
node --test test/*.test.mjs
```

回归测试覆盖签到 fail-closed、bonus/grants 额度摘要、配置安全、provider 绑定与创建 journal、路由开关归属、pending reconcile、公告基线/去重和脱敏结果。