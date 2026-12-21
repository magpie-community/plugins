# magpie-grok-pool

Magpie 社区供应商插件：把 **Grok Web** 与 **Grok Console** 的 SSO 账号池做成两个独立的 Magpie 供应商，并在侧边栏「Grok 号池」页面里管理两个号池：

- **SSO 号池**：`grok-web`（Grok Web SSO）与 `grok-console`（Grok Console SSO）账号。**同一邮箱/身份在页面里合并为一行**，同时显示可用通道（Web ✓ / Console ✓），不再出现两行重复账号；底层认证 key 仍按 Magpie 要求分开保存。支持批量导入、停用/启用、删除，并支持 **批量/逐个迁移到 Grok Build**。
- **Build 号池**：只读展示 Magpie 已有 `grok` / `grok#…` 账号（由 `@magpie-community/opencode-grok-auth` 管理）；本插件不会覆盖、删除或停用它们。

账号 key 完全分开：SSO 使用 `grok-web#…` / `grok-console#…`，Build 使用 `grok` / `grok#…`，不会冲突或重复。

## 安装

需要 Magpie 0.1.4600+（`magpie.page.service` 与插件页面支持）。

```sh
# 以运行 Magpie 的用户执行（Netcup 上是 magpie）
magpie plugin add github:Yeats33/magpie-grok-pool
magpie plugin list
```

升级：`magpie plugin update`（或重新 `plugin add`）。卸载：`magpie plugin rm github:Yeats33/magpie-grok-pool`。

本地开发安装：`magpie plugin add /path/to/magpie-grok-pool`。

### Console 通道的系统依赖

Grok Console（`console.x.ai`）前面有 Cloudflare，会拒绝 Node/Bun 等非浏览器 TLS 指纹；因此 `grok-console` 的请求由随插件附带的 `vendor/playwright-core` 驱动系统 Chromium，在 `xvfb-run` 下运行。

- Linux 服务器需要系统已安装 `chromium`（默认 `/usr/bin/chromium`，可用环境变量 `GROK_CONSOLE_CHROME` 指定）、`xvfb-run` 与基础 X11 库。
- 浏览器以运行 Magpie 的用户启动，不需要 root（Chromium 以 `--no-sandbox` 启动）。
- 首次使用某个 Console 账号时，插件会在该账号的 Console 团队里复用一个启用的 `apiKeyId`；若团队还没有 API Key，会自动创建一个名为 `xAI Chat Playground` 的 Key，并把 `apiKeyId` 存进该账号的 Magpie metadata（不保存 Key Secret）。
- 没有 Chromium/xvfb 的机器上，`grok-web` 仍然可用；`grok-console` 请求会返回明确的浏览器启动错误。

## 本地 x_search MCP

仓库提供一个隔离的只读 MCP stdio 服务，工具名为 `x_search`。它只读取 `plugin-auth.json` 中已启用的 `grok-console#...` 账号，沿用 Console 的 DPoP、Chromium 请求流程和本地内存轮换顺序，不改动 `bot.json`、Telegram、新闻配置或调度配置。

```sh
node /path/to/magpie-grok-pool/bin/x-search-mcp.mjs
```

MCP 工具参数包含 `query`、可选的 `from_date`、`to_date`、`account` 和 `limit`。返回值包含原始查询条件、实际使用的池账号摘要，以及 `url`、`author`、`time`、`text` 字段。只接受 `x.com` 或 `twitter.com` 的 `/status/` 帖子链接，不会为缺失链接生成 URL。

默认要求账号 metadata 已有可复用的 `apiKeyId`。这是为了保证只读服务不会自动创建 Console API Key。`createXSearchService({ provisionApiKey: false })` 保持这个安全默认值，只有明确传入 `true` 才允许服务补建 Key。可以通过 `X_SEARCH_MCP_AUTH_FILE` 指向隔离测试用的 `plugin-auth.json`，通过 `X_SEARCH_MCP_MODEL` 选择 Console 模型。

Console 供应商默认保留旧行为，会在没有可复用 Key 时自动创建 `xAI Chat Playground` Key。插件宿主可把 `autoCreateApiKey: false` 或 `provisionApiKey: false` 传给 `GrokConsolePlugin` 来禁止创建，也可以设置 `GROK_CONSOLE_AUTO_CREATE_API_KEY=0`。禁止创建时，缺少缓存 `apiKeyId` 的请求会返回 `api_key_missing`，不会调用 `CreateApiKey`。

这个工具通过 Console Responses 官方 `web_search` 能力查询，并把 `filters.allowed_domains` 固定为 `x.com` 和 `twitter.com`。当前 `cli-chat-proxy` 不提供可用的 Responses 搜索通道时，号池内的 Grok Build OAuth 或 Web 通道没有等价的本地接口可以绕过它。没有有效 Console SSO、缓存 API Key、Chromium、Cloudflare 会话或上游搜索能力时，工具会返回错误，不会伪造搜索结果。

## 页面使用

### 1. SSO 号池

**导入**：粘贴 `账号|密码|sso`（支持 `|`、`----`、`---` 分隔，或直接粘贴 `sso` token；支持 TXT 文件/拖拽）。导入 **只会写入 SSO 号池**，不会在导入时执行 Build OAuth 转换。同一通道内已在 SSO 号池的同邮箱会跳过。

导入通道可选：

| 选项 | 行为 |
| --- | --- |
| Web 通道（默认） | 校验 grok.com session 后加入 `grok-web`；并按 `/rest/rate-limits` 识别 Basic / Super / Heavy 等级 |
| Console 通道 | 要求 grok.com session 的 `cursorMerged=true`，加入 `grok-console` |
| 自动：Web + 已关联 Console | 先加入 Web；若该账号已关联 Console，则同时加入 Console（两通道分别按邮箱去重） |

SSO 号池按账号身份（同邮箱）聚合展示，每个账号一行：

- 邮箱、合并后的通道标记（如 `Web ✓` / `Console ✓`；未添加的通道显示 `✗`）
- 底层分开的 provider key（`grok-web#…` / `grok-console#…`）在行的元信息里列出
- 启用状态（启用 / 部分停用 / 已停用）；行内按钮可对合并账号「全部停用/全部启用」或「删除」（删除该身份下所有通道凭据），也可以按通道单独「停用 Web / 停用 Console / 启用 …」
- 是否已迁移到 Build（同一身份共享迁移状态；已迁移时显示关联的 Build key 和迁移时间）
- 每行只有一个「迁移到 Build」按钮（逐个迁移）；勾选后批量迁移也按身份去重，不会重复迁移同邮箱

### 2. 迁移 SSO 账号到 Grok Build

迁移沿用原有的真实浏览器转换流程（Xvfb Chromium 完成 xAI 设备授权，支持 Clash 多出口轮换、连续浏览器确认自动暂停、手动确认链接 + 「我已完成」回退），把选中的 SSO 账号转换为 Grok Build OAuth，并通过 `client.auth.set` 注册到已有的 `grok` / `grok#…` 账号。

- **批量迁移**：在账号列表勾选多个合并后的账号（或「全选未迁移」）后点「迁移选中的 SSO 账号」；或直接点「迁移全部未迁移」。同一邮箱的多个通道凭据只作为一个迁移目标，迁移/跳过时会把关联状态写到该身份的全部通道 key 上。
- **逐个迁移**：点某个 SSO 账号行的「迁移到 Build」（每个合并账号只有一个按钮）。
- **跳过已存在**：迁移前与写入前都会检查 Build 号池；同邮箱已在 Build 号池时跳过转换并把关联（`migratedKey` / `migratedEmail` / `migratedAt`）记录到该身份的所有通道 key 上，不会创建重复 grok 条目，也不会覆盖已有 Build 凭据。
- **保留 SSO 账号**：迁移成功后 SSO 号池仍保留该账号（所有通道凭据都在），Web/Console 供应商继续可用；合并账号行会共享显示已迁移状态和关联的 Build key。
- **手动浏览器确认**：当 xAI 要求浏览器验证时，账号状态变为「待浏览器确认」，可点「打开浏览器确认」打开或复制确认链接，在浏览器登录对应账号并点 Allow 后回到页面点「我已完成」完成 Build 账号创建；多个连续验证会按设置阈值暂停，可点击「继续剩余」处理未执行账号。
- **Clash 轮换**：读取 `$XDG_CONFIG_HOME/magpie/grok-pool-clash.json`，Clash 模式下并发固定为 1，任务结束恢复原节点。

### 3. Build 号池（只读）

每个 `grok` / `grok#…` 账号一行，展示邮箱、key、状态（有效 / 已过期 / 已配置）与到期时间；迁移遇到同邮箱已存在时只做关联，不会再创建第二个 Build 账号。本页不提供创建/删除/修改入口；本插件不会写入或删除这些账号（仅在 SSO 迁移时通过既有 `registerAccount` 写入新的 Build 凭据或关联已有同邮箱账号）。

## 供应商与模型

安装并使用 SSO 账号后，Magpie 的 Providers / 模型选择中会出现：

| 供应商 | 模型 |
| --- | --- |
| `grok-web` Basic | `grok-chat-fast` |
| `grok-web` Super | + `grok-chat-auto`, `grok-chat-expert` |
| `grok-web` Heavy | + `grok-chat-heavy` |
| `grok-console` | `grok-4.3`, `grok-4.20-0309-reasoning`, `grok-4.20-0309-non-reasoning`, `grok-4.20-multi-agent-0309`, `grok-4.5`, `grok-4.7`, `grok-build-0.1` |

模型目录与能力镜像自 [chenyme/grok2api](https://github.com/chenyme/grok2api) 的 `backend/internal/infra/provider/web` 与 `console`（当前只暴露可用的文本对话模型；媒体/图片/视频/语音暂未实现）。

## 协议说明

### Grok Web (`grok-web`)

- 身份：`GET https://grok.com/api/auth/session`（Cookie `sso` + `sso-rw`）。
- 额度/等级：`POST https://grok.com/rest/rate-limits`（`fast` / `auto`），按返回的 `totalQueries` 识别 Basic/Super/Heavy（7/30、50/140、150/400），并显示在 Magpie 用量卡片中。
- 对话：按 grok2api 的 mgw WebSocket 协议连接 `wss://grok.com/ws/mgw/?uid=<userId>`，发送 `session.create` → `conversation.item.create` → `response.create`，解析 `response.chunk` 的 `CHANNEL_ASSISTANT_RESPONSE` / reasoning 通道，并翻译成 Magpie 的 OpenAI Chat Completions（普通与 SSE 流式），因此 Magpie 的 Chat / Responses / Anthropic 入口都能经网关转换后使用。
- 账号等级对应的模型在 `provider.models` 里过滤；`usage` 刷新时会更新 metadata 里的 tier。

### Grok Console (`grok-console`)

- 校验：grok.com session 必须 `cursorMerged=true`。
- 请求（在真实 Chromium 页面上下文中执行，Cloudflare 通过后再 fetch，避免暴露 SSO）：
  1. `POST https://console.x.ai/v1/dpop/token`：生成 P-256 DPoP 密钥，提交公钥 JWK，换取 `token_type=DPoP` 的 access token（验证 `cnf.jkt` 与本地 JWK thumbprint 一致，并校正服务器时钟偏差）。
  2. 读取 `GET https://console.x.ai/` 的 SSR payload 复用已启用的 `apiKeyId`；没有时用 Connect protobuf 调用 `/auth_mgmt.AuthManagement/CreateApiKey` 创建一个（`xAI Chat Playground`，ACL `api-key:endpoint:*` / `api-key:model:*`），再回读 `apiKeyId` 缓存到账号 metadata。
  3. `POST https://console.x.ai/v1/responses`：带 `Authorization: DPoP <token>`、`DPoP` proof（`jti/htm/htu/iat/ath`）、`x-apikey`、`x-cluster: https://us-east-1.api.x.ai`、SSO cookies，按 grok2api `console/normalize.go` 规范化请求（`store=false`、清理有状态字段、`response_format`→`text.format`、input content 类型、reasoning effort、tools/tool_choice、grok-4.5 去除 search tools、强制 `include: reasoning.encrypted_content`），SSE/JSON 原样转发给 Magpie。
- Magpie 侧配置为 `@ai-sdk/openai` / Responses API，因此 OpenAI Responses、Chat Completions、Anthropic Messages 入口都由 Magpie 网关转换后到达本插件。


## v0.2.2 correctness fixes

- SSO upserts are serialized per provider and duplicate imports return the existing key without replacing a later token.
- Build OAuth allocation is serialized globally, rechecks existing Build email under the lock, and never overwrites an existing `grok` / `grok#…` credential.
- Identity aggregation accepts only normalized email addresses or stable user IDs; missing/invalid email accounts remain separate.
- Console Chromium contexts recover after eviction/helper restart; expired Console SSO is checked by the usage hook.
- Active page jobs are recorded in a 0600 state file; after a host restart they return an explicit interrupted error instead of pretending the task is absent.

## 安全与存储

- SSO 存在 Magpie 的 `plugin-auth.json`（文件 0600，Magpie 自己的安全存储）对应账号的 `metadata.sso` 中；页面 API 只返回邮箱、key、channel、tier、状态、Build 关联等，不返回 token。
- 页面服务只监听 `127.0.0.1:37987`（可通过插件选项 `port` 修改），只接受 `Origin: null` / 本机同源请求，并强制 `X-GB-Session` 页面能力令牌（持久化在 `$XDG_CONFIG_HOME/magpie/grok-pool-service.json`，0600，24 小时轮换）；资产全部使用相对路径，兼容 Magpie web 反向代理。
- 页面无外部 CDN，CSP 仅允许自身资产与本地服务连接。
- 所有日志与错误经过 token 脱敏；页面与日志不打印 SSO。
- Console 的 Chromium 以临时 context 运行（每个 Console 账号独立 Cookie context，最多保留 3 个，最近最少使用的会被关闭），不读取用户本机浏览器配置；辅助进程随插件宿主 stdin 关闭退出。
- 删除/停用/迁移接口在执行前都会校验账号 key 必须属于 SSO 号池（`grok-web` / `grok-console`），拒绝任何 `grok` / `grok#…` key；Build 号池只有只读列表接口。

## 已知限制与风险

- **模型能力**：只实现文本对话（含 reasoning 文本输出）。Web 通道暂不支持工具调用（`tool_call=false`）与图片/视频生成；Console 通道转发 function/web_search 等 Responses tools，但本插件不单独代理图片/视频/语音资源接口。
- **Web 通道**每次请求新建一个 mgw WebSocket（`is_temporary=true`, `disable_memory=true`），不保留上游会话；多轮对话由 Magpie 把历史消息拼进 prompt。
- **SSO 过期**：SSO Cookie 过期或失效时，请求/用量返回 401 并标记账号需要重新登录；插件不会自动刷新 SSO，需要在 SSO 号池重新导入有效 SSO。
- **Console Cloudflare**：`console.x.ai` 对出口 IP/浏览器验证敏感。遇到 Cloudflare 拒绝时会在页面导入或 Console 请求中报错，需要更换出口或稍后重试。首次请求某个账号会启动 Chromium（约数秒），之后复用该账号的浏览器 context（最多保留 3 个）。
- **资源占用**：Console 每个活跃账号会占用一个 Chromium context（共享一个 Chromium 进程）；只导入需要用的 Console 账号，或在 SSO 号池停用不用的账号。Web 通道只占用 Bun 插件宿主里的 WebSocket，无浏览器。
- **迁移**：批量迁移转换期间每个账号会启动一次 Xvfb Chromium；若 Castle 要求浏览器人工确认，会进入「待浏览器确认」并提供手动链接/「我已完成」流程；已暂停任务中未完成的待确认项可从 SSO 号池重新逐个迁移。迁移后的 Grok Build OAuth refresh token 会轮换，请避免在多个客户端同时使用同一账号的 Grok Build 凭据。
- **旧版插件**：v0.1.0 的独立 Web/Console 页已合并为 SSO 号池；v0.2.1 起同一邮箱的 Web/Console 凭据在页面上聚合为一行（底层 key 仍独立）。升级后旧接口 `/api/pool/*`、`/api/import` 等不再提供。若之前安装过只做 Build 迁移的 `/opt/magpie-grok-pool`，请移除/停用它避免重复页面。

## 开发与测试

```sh
npm run check   # 语法检查
npm test        # 纯单元测试（不访问网络、不写真实 Magpie 配置）
```

目录说明：

- `index.mjs` — 导出 `GrokWebPlugin`、`GrokConsolePlugin`。
- `lib/web-client.mjs` — Grok Web session/quota/mgw WebSocket/OpenAI Chat 翻译。
- `lib/console-client.mjs` + `lib/console-helper.mjs` — Console DPoP、apiKey、Responses 转发与 Chromium helper。
- `lib/pool.mjs` — SSO 账号存取、迁移关联状态（`plugin-auth.json`，0600）。
- `lib/gui-service.mjs` + `gui/` — 「Grok 号池」页面服务：SSO 号池导入/删除/停用、Build 只读列表、SSO→Build 批量/逐个迁移任务。
- `lib/build/convert.mjs` / `approve-browser.mjs` / `clash.mjs` / `store.mjs` — 原有 Grok Build 转换、Clash 轮换、浏览器确认与 Build 账号写入。
- `vendor/playwright-core` — 随插件分发的浏览器自动化库。

## License

MIT
