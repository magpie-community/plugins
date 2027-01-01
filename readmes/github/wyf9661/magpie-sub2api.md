# magpie-sub2api

把每个 Sub2API 站点注册为 Magpie 的**独立供应商列表项**：每个站点拥有自己的 provider ID、多账号登录、模型目录、余额、签到和请求路由；首次兼容旧账号的站点继续使用 `sub2api`，其他站点使用由站点地址派生的 `sub2api-<站点 slug>`（冲突时带 8 位摘要后缀）。同一站点可同时保存多个普通面板用户账号和多个「API Key 直连」账号（也可混用），账号级登录支持访问令牌 AT、邮箱密码或仅 Key 直连，**只读同步账号下已有 API Key**（不会创建、删除或修改上游 Key）。

## 站点与 provider

- 入口通过具名 `site00`–`site99` 槽位读取 `plugin-auth.json` 中的站点，按站点 URL 分组并注册独立 provider；同一站点只注册一个 provider。额外保留一个 add 槽位（`sub2api-add`，无站点时沿用 `sub2api`）用于登录添加新站点。
- 已存在的首个站点保留 provider ID `sub2api`，便于兼容旧路由；其他站点按站点地址派生 `sub2api-<slug>`（已持久化或占用的 ID 保持不变）。
- 每个 provider 只接受绑定站点的登录输入；已绑定 provider 不允许通过登录表单改绑到另一个站点。
- 站点 provider 使用 `single: false`：同一 provider 下可保存多个账号，新的登录按 `auth.same` 去重（同一面板用户或同一把直连 Key 更新原账号；不同用户、不同 Key、同显示名不同 Key 都是独立账号）。通过 add 槽位再次登录已存在的站点时，账号会归入该站点已有的 provider ID，不会新建“竞争”provider。
- 当旧账号记录的前缀与站点 provider ID 不一致时，插件在宿主续期锁内核对原记录，复制到该站点下未占用的账号位置并回读，或确认已存在同一身份的副本。不会删除旧记录。仅此类迁移需要 `sub2api-migrations.jsonl`，正常的同站多账号登录不产生账本。身份按站点区分，面板账号优先比较用户 ID，否则比较规范化邮箱，直连账号按 Key 摘要匹配；令牌轮换不改变身份。
- 账本是私有用户数据，包含源和目标账号的存储标识、provider ID、站点地址、身份类型和 SHA-256 摘要，不把邮箱、用户 ID 明文写入身份字段，也不存储令牌、密码、Cookie 或推理密钥。摘要是可关联的假名标识，低熵身份可被猜测，不应公开。账本权限为 `0600`，每行一次追加并同步文件与目录。登录数据和账本不是同一笔原子事务。

### 迁移与回滚

1. 升级前只读核对每个站点、账号、provider 和路由引用。若涉及旧前缀转换，须先确认一对一映射、暂停并发登录和登出，经许可做受限的一致性快照。加载后核对副本身份、账号数量、路由引用、账本权限和每条映射，确认无误再恢复写入。写入中断或出现歧义时停止操作并人工核对。
2. 账本不是缓存，已登出账号的迁移标记不能从剩余源记录推断。空文件、残行或无效记录会阻止注册；文件缺失或整行丢失可能无法识别。不要删除、移走或清空账本后重载。停止相关写者，保留现场，用可信快照和后续登出记录逐项核对并恢复缺失标记；无法确认时保持受影响记录隔离，不从旧凭据自动恢复。
3. 数据回滚只逆转经核实的迁移字段，并保留最新的登录、登出、续期、签到和人工设置，不恢复旧 refresh token。旧插件不识别 JSONL，直接降级可能重新启用已登出账号。必须先在隔离环境确认目标版本不会复活源记录、覆盖新账号或丢失路由，再经宿主支持的操作完成数据还原及回读。若旧源无法安全隔离或目标版本不支持现有账号，不得原地降级，应先修复当前版本。

## 功能

- **账号级登录**：站点 + `accessToken`（+ 可选 `refreshToken`），也兼容上游的邮箱 + 密码登录，以及仅填 Key 的「API Key 直连」。
  AT 过期时使用 `refreshToken` 续期，并安全写回轮换后的 access/refresh token（在宿主 `auth.lock` 下重读并串行化，其他宿主已续期时直接采用新快照，不重复刷新）。续期结果在锁内立即写回，不等待后续 `/api/v1/keys` 完成，因此并发同账号的余额/签到/模型调用不会拿到已消费的旧 refresh token 并被误判为登录过期。
- **API Key 直连（方法 3 / `API Key 直连`）**：只保存该 Key（metadata 只记录摘要，不写明文 Key），模型发现只请求同源的 `/v1/models`（可用 `modelsPath` 配置同源路径，如 `/api/v1/models` 等）；不登录面板、不调用 `/api/v1/*` 面板接口，不创建余额记录。用量卡隐藏余额字段；若宿主本机 `usage.jsonl` 可读，则按该直连账号的 `providerAccount` 标签流式读取（初始 `stat` 限制 128 MiB、分块读取不保留整份文件、跳过格式错误的行，并在路径、mtime 与大小未变时复用聚合缓存），计算成功请求（`status === 200` 且未 `handed_on`）的「累计用量」和「今日消费」token/请求数（北京时间），并显示当前模型数量与样例，明确这是本机记录而非上游美元账单；日志不可用或超限时显示「本机用量记录不可用」。若当前站点存在多个共用同一标签的仅 Key 直连账号，本机记录无法归属到具体账号，累计与今日窗口显示「本机用量无法按账号区分」而不是把它们的用量合并。签到返回 inactive，不显示为异常或不支持状态。模型接口返回 401 时按 Key 错误原样返回，不会触发面板续期。面板账号的模型 Key 最终 401 会带 `X-Magpie-Sign-In: kept`，避免宿主误判为整个登录过期。
- **余额**：默认 `GET /api/v1/auth/me`，按钱包余额而不是单个 Key；站点可配置同源余额查询路径。
- **多 Key（只读）**：仅通过 `GET /api/v1/keys` 分页读取账号下已有 Key；每个 Key 的模型分别读取后合并。
  同一模型只暴露一个干净的模型 id（上游模型名，不带分组后缀）；请求按账号 metadata 的 `preferredGroups`
  （分组名或分组 ID 的列表，字符串或数字均可，如 `["公益","稳定"]`）顺序依次尝试各分组的 Key，遇到 429/5xx/401/403/404/408
  或网络错误自动切换到下一个候选 Key。只有不同分组使用不同协议（Anthropic/OpenAI 等）时才保留
  `@sub2api:g<组>` 命名空间，保证每个路由 id 唯一且协议匹配。代码中没有创建、删除或修改 Key 的调用路径。
- **模型**：`/v1/models`；按模型名和分组选择协议（Anthropic Messages / OpenAI Responses /
  Chat Completions / Gemini）。迁移 GPT 站点时默认固定为 OpenAI Responses。
- **上游计价（可选）**：模型刷新时，插件会用每一把实际模型 API Key 只读请求 `GET /v1/sub2api/billing?include=model_pricing&models=...`（每批最多 64 个模型），读取该 Key 的 `effective_rate_multiplier` 和 USD 模型单价，并将可表达的按 token/缓存/上下文档位价格传给 Magpie。API Key 直连与面板账号下同步的 Key 都按 Key 认证，不依赖面板登录令牌。若站点尚不支持 `model_pricing`、接口不可用，或同一模型在候选 Key 间报价不一致，插件不猜倍率/单价，继续使用 Magpie 现有价格目录；复杂的按次、时段、effort 或 service-tier 价格也不冒充成平价。
- **请求兼容**：Responses 请求会删除 `previous_response_id`、设置 `store:false`，并把 system/developer 输入提升为 `instructions`；Claude 模型补充所需的 CLI 身份。账号 metadata 可保存 `userAgent` 和安全的 `requestHeaders`，模型列表与推理请求都会使用。
- **旧账号**：只有 API key + `baseURL` 的账号仍可用于推理（site 回退 `baseURL`）。
- **每日签到**：默认使用 `GET /api/v1/redeem/checkin/status` 读取状态，`POST /api/v1/redeem/checkin` 领取；
  站点可配置状态/领取路径，也可配置独立的签到站点地址（`checkinSite`，默认与 API 站点同源）。状态未知、需要验证或上游响应歧义时 fail closed。

## 登录

```sh
magpie plugin login sub2api 1   # 邮箱 + 密码（上游方式，仅同步现有 Key）
magpie plugin login sub2api 2   # 访问令牌 AT + refresh token（本项目新增）
magpie plugin login sub2api 3   # API Key 直连（面板外 Key，仅同源模型发现）
```

方法 2 的提示：站点根地址 → 站点显示名称（可留空）→ `accessToken` → `refreshToken`（可选）→ 协议 →
余额查询路径（可留空）→ 签到站点地址（可留空）→ 签到状态路径（可留空）→ 签到领取路径（可留空）。
令牌可在站点登录后从浏览器 Local Storage 复制；`accessToken` 过期时插件用
`refreshToken` 续期（刷新会轮换 refresh token，插件会写回）。

方法 3（API Key 直连）的提示：站点根地址 → 站点显示名称（可留空）→ `apiKey` → 账号显示名称（可留空）→ 协议 →
模型发现路径 `modelsPath`（可留空使用默认 `/v1/models`；支持同源根相对路径或同源绝对 URL，按根相对语义解析，跨站 URL 会在本地拒绝）。该方法不要求面板账号，不调用任何
`/api/v1/*` 面板接口，也不会为它查询余额或签到。

## 站点共享策略与账号私有数据

同一站点新增第二个及后续账号时，会从该站点已有账号继承非敏感站点策略（本次显式填写或传入的值优先）：`usagePath` / `usageUrl`、`usageStatsPath` / `usageStatsUrl`、`usageUnit`、`checkinSite`、`checkinStatusPath` / `checkinStatusUrl`、`checkinClaimPath` / `checkinClaimUrl`、`checkinFormat`、`checkinStatusQuery`、`checkinClaimBody`、`preferredGroups`、`userAgent`、`requestHeaders`（仅保留安全的非认证头，过滤 `authorization`、`cookie`、`x-api-key`、`api-key`、`x-goog-api-key` 等）和 `modelsPath`。面板登录、邮箱密码登录和 API Key 直连都会应用同一套继承与覆盖规则。存在规范记录（`metadata.providerId` 或 key 前缀属于当前 provider）时只从规范记录继承，排在前面的旧 rival 源记录不会覆盖规范副本更新后的策略。

以下字段属于单个账号，绝不会复制给同站其他账号：`accessToken`、`refreshToken`、`expiresAt`、登录密码、`email` / `loginEmail` / `username` / `userId`、`apiKeys` / `apiKeyId` / `apiPlatform` / `key`、`modelRoutes`、`authMode` / `directKeyDigest` / `accountName`、`checkinCookie`（必须为每个账号单独填写）以及 `protocol`、`legacyGptMigration` 等账号级选择或标记。迁移旧前缀记录时源记录保留；只有目标 provider 下存在身份和站点一致的规范副本（面板账号按 `userId` 或安全规范化后的 `loginEmail`，直连账号按 Key 摘要）时，才把冲突的源记录当作别名接受，否则授权会拒绝并提示重新加载；目标 key 已被其他账号占用时使用确定性的 `#<8位摘要>`（必要时 `-2`…）别名目标，不会覆盖原账号或留下永久死记录。

## 自定义端点路径

可在登录时或已有账号 metadata 中配置：

- `usagePath` / `usageUrl`：余额查询路径，默认 `/api/v1/auth/me`。
- `checkinSite`：可选的独立签到站点根地址（如 `https://checkin.example.com`），与 API 站点同校验（HTTPS、无 userinfo/query/hash）；设置后签到状态、领取及它们的 `checkinStatusPath`/`checkinClaimPath` 只走该地址，留空默认与 API 站点同源。
- `checkinCookie`：可选的签到站点会话 Cookie；去掉首尾空白后作为 `Cookie:` 头发送（≤4096 字符、仅可打印 ASCII；控制字符或非 ASCII 直接判无效、不发请求）；只随签到请求（状态/领取/复核）发送，不会出现在余额、密钥或模型请求上。独立签到站用自己的会话（如 LinuxDo 登录）时需要它；Cookie 失效时签到返回「check-in site sign-in expired」。
- `checkinClaimBody`：可选的签到领取 POST 的 JSON 请求体（浅层对象，1–16 个键，键 `^[A-Za-z][A-Za-z0-9_]{0,63}$`，值为字符串（≤200 字符、无控制字符）/有限数字/布尔）；默认不发送请求体。
- `checkinStatusPath` / `checkinStatusUrl`：签到状态路径，默认 `/api/v1/redeem/checkin/status`。
- `checkinClaimPath` / `checkinClaimUrl`：签到领取路径，默认 `/api/v1/redeem/checkin`。
- `usageStatsPath` / `usageStatsUrl`：可选的累计/今日用量统计路径；读取 `total_actual_cost`、`today_actual_cost`、`today_requests`、`today_tokens`。
- `modelsPath`：可选的模型发现路径；填同源根相对路径（如 `/service/v1/models`）或同源绝对 URL（如 `https://host/service/v1/models`）都按根相对语义解析，不会重复站点的基础路径；跨站 URL 在本地拒绝。该能力复用通用的同源路径校验，不包含站点专用分支；带 base path 的站点、根路径站点与同源绝对 URL 都有独立回归覆盖。
- `checkinFormat`：迁移站点可设为 `panel`、`redeem`、`signin`、`custom`、`claim`、`perks` 或 `history`，分别解析对应站点的状态/领取响应；`history` 解析 `{ok, records:[{date, amount}]}` 台账（今日有记录即已签，按 UTC+8 日期判断），领取读 `{ok, amount}`；`none` 表示站点没有签到。
- `preferredGroups`：可选，分组名或分组 ID 的数组（字符串或数字均可，如 `["公益", "稳定"]`、`[14, 8]`）；同名模型在多个分组都可用时按此顺序优先选 Key，未列出的分组排在后面。

除 `checkinSite` 外，所有自定义路径都必须解析为与对应站点（默认 API 站点，签到路径为 `checkinSite`）同源、根相对的路径；拒绝跨域 URL、userinfo、query、fragment、
点段、反斜杠、控制字符、空字节和双斜杠等不安全形式。校验在本地完成，失败时不发请求、不回显凭据。

## 从 GPT 插件迁移

仓库提供迁移脚本。默认只读 dry-run，只有显式加 `--apply` 才会修改 Magpie 的
`plugin-auth.json`、`providers.json` 和 `settings.json`：

```sh
node scripts/migrate-gpt-auth.mjs --config-dir /data/magpie/config
node scripts/migrate-gpt-auth.mjs --config-dir /data/magpie/config --apply
```

脚本会把已完成兼容性核对的 GPT 站点的分组 Key、AT/RT、Responses 协议、User-Agent、余额统计路径和签到格式转换到独立的 `sub2api-*` provider，并同步活动路由组。它只复制已有 Key，不创建、删除或修改上游 Key；应用前应先确认 dry-run 的站点、Key 数量和 `skippedRecords`。

迁移白名单是保守的：当前 `omniai` 因模型、余额和签到接口的只读请求均返回 403，会明确列在 `skippedRecords` 中并继续留在 GPT 插件；脚本不会把它误迁移。

## 安装

```sh
magpie plugin add github:wyf9661/magpie-sub2api
# 或本地目录
magpie plugin add ./plugins-local/sub2api-account
```

provider id 首站仍是 `sub2api`，其他站点为 `sub2api-<站点 slug>`；模型名分别是
`sub2api/<model>` 或 `<site-provider-id>/<model>`。

## 已知限制：新增站点后的 provider 枚举

Magpie 插件宿主在进程启动加载插件时（`host.js` 的 `init` → `loadPlugins`）枚举一次具名导出槽位，之后整个宿主进程生命周期内 `auths()`/`providers` 都使用这份固定的槽位表。插件新登录一个站点后，账号会按新的派生 provider ID 正确保存，但正在运行的宿主进程无法自行重新枚举槽位；**新增 provider 槽位只会在 Magpie daemon/宿主重载后出现**：

- 旧宿主进程随后被 `auth` 事件触发的 `providers` 刷新仍只列出旧的槽位（例如仅有 add 槽位，甚至带着运行时改过的显示名）；`plugin-providers.json` 因此仍是旧的 provider 集合，直到宿主换新。
- 钉住的宿主 `host.js` 的 `reload` RPC 只清账号缓存（`forgetAccount`），**不会**重新加载插件或重新枚举槽位；插件可用的 `client` 只有 `auth.set/remove/lock`、`tui.showToast`、`app.log`、`config.get`，没有可请求宿主重启/重载的受权入口。
- Magpie 侧唯一会重新枚举槽位的路径是 `plugin.Restart()`（让下一次调用启动新宿主进程并重新 `init`）：由同一进程内的插件列表/开关/选项/更新等操作触发，或直接重启 Magpie 守护进程。GUI 的普通模型刷新或 `getProviders` 列表不会重建宿主。

因此新增站点后如列表里暂时看不到该站点 provider：重启 Magpie 守护进程（或在同一 Magpie 内重新保存该插件开关/选项以触发宿主重建）即可让它在下次加载时按已保存的账号出现；账号记录不会丢失。长期修复需要宿主提供一个范围受限的生命周期 API（例如登录结果指向当前宿主未注册的 provider ID 时重建宿主），而不是让插件保存 Web 主密钥或执行 shell 命令。

## 已知限制：迁移源记录清理

钉住的宿主只提供无条件的 `auth.remove`，没有条件删除/改名或 compare-and-swap；在无法与并发登录/续期原子比较的情况下删除源记录可能丢失新凭据，因此插件不删除迁移源，而是用私有账本 `sub2api-migrations.jsonl` 记录迁移并隐藏已登出规范副本对应的源记录。副作用是：`plugin-auth.json` 中仍会残留源记录的旧 access/refresh token 等字段；若源 key 的前缀恰好属于宿主可见的 provider（例如旧版 `sub2api#second`），宿主账号列表仍可能显示一个 site 不匹配的失效条目。这些残留的安全清理需要宿主提供条件迁移/删除 API；不要手动删除 journal 来“清理”，否则已登出账号可能在下次加载被重新迁移。

## 与上游的关系

本项目基于 [gufeng0/sub2api-magpie-plugin](https://github.com/gufeng0/sub2api-magpie-plugin)
（MIT，基准提交 `c16b0d7`）。已扩展 AT/RT 登录与轮换、只读 Key 同步、自定义余额/签到端点路径
以及本地路径安全校验。详见 [ATTRIBUTION.md](./ATTRIBUTION.md)。

## 许可

MIT。上游版权声明保留在 `LICENSE` 和 `ATTRIBUTION.md`。
