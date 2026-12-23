# AI管理站

magpie **page 插件**（不是 provider）。一个本地管理页面，集中管理 AI Coding 福利站点的账号、签到、额度与执行记录。当前版本 `2.6.0`。

[English](README.en.md) · [中文](README.md)

## 架构
- `page/index.html` + `page/boot.js`：沙箱带路页，只通过 `window.magpie.service()` 跳到插件自托管服务，不直连网关、不含内联脚本。
- `lib/server.mjs`：唯一服务端执行点，仅监听回环（IPv4 `127.0.0.1` 主绑 + IPv6 `::1` best-effort）。闸序：Host → Origin 三态（缺失 / `null` / 本机）→ OPTIONS 预检 → `x-acb-key` 定时安全比较 → body 限额 → 业务。
- `lib/protocols/*`：按站点协议分派的纯函数适配器（`newapi` / `sub2api` 五变体 / `newapi-relogin` / `seanai-checkin` / `nbapi-checkin` / 通用 `bearer-claim` / 手动占位），依赖注入 `fetchImpl/now/sleep/claims`，可单测回放。
- `lib/state.mjs`、`lib/quota-ledger.mjs`、`lib/claims.mjs`、`lib/scheduler.mjs`：北京时间日切、额度证据账本、非幂等写持久化占位、每日/重试/额度复核调度。
- `ui/*`：站点网格与 7 日心跳、账号详情抽屉、凭据表单与登录验证反馈、命令面板、筛选/分组/标签/批量、到期提醒、自动签到设置、额度记录表、执行历史与事件。

## 管理界面
- **静白界面**：浅灰白底 + 纯白面板 + 发丝细线，黑色只用于主按钮、选中标记与关键数字，橙色仅保留语义状态；五项指标收为一条白色数据带，不再使用大块黑色卡片。页面标题只在顶栏出现一次，各视图只保留一行轻量工具条。侧栏在 901–1180px 收为图标轨，900px 以下改为抽屉；数据表在窄屏内横向滚动，不撑破页面。支持浅色/深色/跟随系统与标准/紧凑密度。
- **总览**：账号/今日完成/待办/到期/异常 5 项指标、近 7 天趋势（原生 meter）、最新余额、待办与异常列表；站点卡片带 Uptime Kuma 风格 7 日心跳。
- **账号**：全文搜索（名称/站点/分组/标签/备注）、站点/来源/状态筛选、6 种快捷筛选、分组与标签面筛选、可点击列头排序、标准/紧凑密度；详情抽屉展示资料、最近执行与额度快照，凭据永不回显。
- **批量**：启用、停用、删除（二次确认）、统一分组、追加标签、批量签到/查余额；分组标签通过逐账号 `PATCH` 落地。
- **到期提醒**：公开对象只带 `credentialExpiresAt` / `credentialUpdatedAt` 两个时间戳（不含凭据值），7 天内到期或已过期时在概览显示横幅并可一键筛到账号列表。
- **登录态导入中心**：magpie 宿主账号预览/引用导入；浏览器登录态默认直接读取本机 Chrome/Edge 的 Local Storage（不启动浏览器、不读密码库），复制 access token、refresh token 与过期时间，重复导入自动更新已有浏览器账号；调试浏览器 CDP 作为备用。预览只显示脱敏身份、来源配置与到期时间。
- **效率**：`Ctrl/⌘+K` 命令面板（跳面板、搜索账号、导出、运行调度）、`/` 聚焦搜索、`R` 刷新、`Esc` 关抽屉/命令面板；堆叠式带类型 toast；30 秒可见页自动刷新（编辑时自动跳过）。
- **记录**：额度账本合计行与 CSV 导出（无历史差值时自动隐藏空列）、任务历史结果筛选与扩展加载（服务端最多 200 条）、CSV 导出、调度运行态与手动触发；相邻 10 分钟内同站点、同结果、同文案的重复记录合并显示为 `×N`，原始条数仍保留在计数与导出中。

UI 设计参照了 [whyour/qinglong](https://github.com/whyour/qinglong)（任务/环境变量/日志分层）、[louislam/uptime-kuma](https://github.com/louislam/uptime-kuma)（心跳条与状态色）、[dani-garcia/vaultwarden](https://github.com/dani-garcia/vaultwarden)（搜索、分组、凭据不回显），但实现完全本地、无外部资源依赖。

## 站点与自动化能力
- `supported-server`（按站点与凭据类型执行，进入每日调度）：AnyRouter / OpenAstra（New API，Bearer 或 Cookie）；NBAPI（Bearer Token，`/api/v1/user/daily-checkin` + `/claim`）；OmniAi / 星驰API / ChatflowsAI / 轻享AI / AI福利站 / 贾维斯（Sub2API 变体）；AgentRouter（账号密码重登触发签到；宿主/浏览器访问令牌可导入查余额，签到仍需账号密码；开启 Turnstile 时只能手动）；Sean AI（Cookie 会话或账号密码自动登录 `POST /api/auth/login`，`/api/auth/me` + `/api/user/signin`）。
- `balance-only`（只刷新额度，绝不发签到写请求，不进入每日调度）：API.CN.COM（`turnstile_check=true`，签到 POST 必须带真实 Turnstile token，纯 HTTP 无法自动，签到请在浏览器手动完成）；FreeGG（`checkin_enabled=false`）；淘淘AI（`checkin_enabled=false`）。
- `manual-only`：KEY RUO（Telegram Bot）；ChatAnywhere（**无每日签到接口，只有额度**：Bearer 可读取 `POST /api/console/overview` 的余额与免费额度——7 天点数 / 24 小时请求数；免费 Key 需在网页绑定 GitHub 领取；签到入口仅打开 `/console/overview` 由用户手动处理）。

站点注册表当前有 16 个站点：`supported-server` 11 个、`balance-only` 3 个、`manual-only` 2 个；其中 14 个网页站点支持浏览器登录态扫描（含 OpenAstra / API.CN.COM / FreeGG / 淘淘AI，NBAPI 的 `auth_token`，以及 ChatAnywhere 的 `chatanywhere-session` 嵌套 accessToken）。New API / NBAPI 站点只接受实际非空的访问令牌（含 `user` / `auth_user` 对象内）；只有网页用户资料不会伪造导入候选。Local Storage 没有可用令牌时，调试浏览器 CDP 路径可回退读取 HttpOnly Cookie（New API 五站 `new_api_refresh` / `session` 等；ChatAnywhere 仅 `ca_console_rt`），作为 `cookie` 凭据导入。Sean AI 支持在站点详情直接粘贴 Cookie，或在「添加账号」选择「账号密码（重登型）」保存账号密码后自动登录签到。KEY RUO 保持 Telegram 手动操作，ChatAnywhere 保持浏览器手动操作。

站点 origin、重置时刻按各站点实测表为准；ChatflowsAI 每日 12:00（北京时间）重置，其余每日 00:00 重置。

### 六站协议矩阵（逆向结论 → 实现）

以下六站的逆向结论以 `lib/sites.mjs` 注册表为唯一事实源，由 `lib/checkin.mjs` 统一编排、`lib/protocols/newapi.mjs`（New API 族）与 `lib/protocols/bearer.mjs`（`manual-only` 占位与余额读取）执行。五站 New API 共用同一适配器：鉴权 → `GET /api/user/self` → `GET /api/user/checkin?month=YYYY-MM` 只读确认 → `POST /api/user/checkin`（404 回退 `POST /api/user/sign_in`）→ 最多 3 次回读额度复核。任何站点在 `checkin_enabled=false`、`data.enabled=false` 或返回 disabled 文案时都判 `disabled`，不占位、不发 POST。

| 站点 | origin | 登录方式 | 会话存储 | 签到接口 | 签到开关 | Turnstile | 余额接口 | 自动签到能力 |
|---|---|---|---|---|---|---|---|---|
| AnyRouter | `https://anyrouter.top` | New API 账号；`bearer` 访问令牌或 `cookie` 会话 | HttpOnly Cookie `new_api_refresh` / `session`（Local Storage 仅 legacy 残留）；全站阿里云 ESA WAF，自动请求需导入含 `acw_sc__v2`（及 `acw_tc` / `cdn_sec_tc`）的整段浏览器 Cookie | 读 `GET /api/user/checkin?month=YYYY-MM`；写 `POST /api/user/checkin`（404 回退 `POST /api/user/sign_in`）；Cookie 先 `POST /api/user/auth/refresh` 换 access_token（旧版回退 `New-Api-User`） | 开启（`/api/user/self` 的 `checkin_enabled` 非 `false`，签到状态 `enabled` 非 `false`） | 未标注 Turnstile；受阿里云 ESA WAF 挑战，被挑战时改为浏览器手动签到 | `GET /api/user/self` → `quota` / `used_quota` | 可自动（`supported-server`，进入每日调度；WAF 挑战时降级手动） |
| OpenAstra | `https://www.openastra.cloud` | New API 账号；`bearer` 或 `cookie` | HttpOnly Cookie `new_api_refresh` / `session`；Local Storage 仅 legacy 残留 | 同 New API 族（读 `GET /api/user/checkin?month=`，写 `POST /api/user/checkin`，404 回退 `/api/user/sign_in`） | 开启（New API 签到接口已确认启用） | 未标注（无） | `GET /api/user/self` → `quota` / `used_quota` | 可自动（`supported-server`） |
| API.CN.COM | `https://api.cn.com` | New API 账号；`bearer` 或 `cookie` | HttpOnly Cookie `new_api_refresh` / `session` | New API 同族端点，但站点 `turnstile_check=true`：签到 POST 必须带真实 Turnstile token，纯 HTTP 无法完成 | 开启但受 Turnstile 限制（`balance-only` 不尝试签到） | 是（`turnstile_check=true`） | `GET /api/user/self` → `quota` / `used_quota` | 不可自动（`balance-only`：只刷新额度；签到请在浏览器手动完成） |
| FreeGG | `https://freegg.app` | New API 账号；`bearer` 或 `cookie` | HttpOnly Cookie `new_api_refresh` / `session` | New API 同族端点；站点当前 `checkin_enabled=false`，签到会返回 disabled，不占位、不发 POST | 关（`checkin_enabled=false`） | 未标注（无） | `GET /api/user/self` → `quota` / `used_quota` | 不可自动（`balance-only`：只刷新额度；站点开启签到并实测成功后再改回自动） |
| 淘淘AI | `https://aittbb.com` | New API 账号；`bearer` 或 `cookie` | HttpOnly Cookie `new_api_refresh` / `session` | New API 同族端点；站点当前 `checkin_enabled=false`，签到会返回 disabled，不占位、不发 POST | 关（`checkin_enabled=false`） | 未标注（无） | `GET /api/user/self` → `quota` / `used_quota` | 不可自动（`balance-only`：只刷新额度；站点开启签到并实测成功后再改回自动） |
| ChatAnywhere | `https://chatanywhere.tech` | 浏览器登录（`browserOnly`）或 `bearer` 访问令牌 | Local Storage `chatanywhere-session`（JSON，嵌套 `accessToken` / `expiresAt` / `user`）；新版前端登录态在 HttpOnly Cookie `ca_console_rt` | **无每日签到接口**；`manual-only` 适配器直接返回 `manual_required`（`openPath=/console/overview`），不发起任何上游请求 | 不适用（无签到开关） | 不适用（未标注） | `POST /api/console/overview`（Bearer；`{code:0,data}` 信封，取 `data.balance`；`code` 40100/40101/40102 判 `login_required`） | 不可自动签到；仅额度读取（`manual-only`）。免费额度为 7 天点数 / 24 小时请求数，免费 Key 需在网页绑定 GitHub 领取 |

能力落点：
- `lib/checkin.mjs`：`operation !== "probe"` 且 `capability === "balance-only"` 时直接返回 `inactive`（`detail: "balance_only"`），绝不发签到写请求；`probe`（刷新额度）不受影响。
- `lib/scheduler.mjs`：`AUTOMATABLE = {"supported-server", "experimental"}`，`balance-only` / `manual-only` 不进入每日自动签到与重试；只做手动触发或单账号查额度。
- `lib/protocols/newapi.mjs`：`probe` 在 claim 之前返回，只读 `GET /api/user/self`；`user.checkin_enabled === false` 或签到状态 `enabled === false` 时返回 `disabled`；`already` 只按服务端确认日匹配签到记录；签到成功后最多 3 次回读 `quota` / `used_quota` 计算 `creditChange`。
- `lib/protocols/bearer.mjs`：`manual-only` 的 `checkin` 返回 `manual_required`（不请求上游）；`readBalance` 按 `balanceMethod`（ChatAnywhere 为 `POST`）与 `quotaFields: ["balance"]` 解析 `{code,data}` 信封。

### 浏览器登录态导入路径

浏览器导入只读登录态，不读取密码库、不导航、不登录、不发任何上游请求；预览只显示脱敏身份、来源与到期时间，凭据永不回显。四条路径如下：

| 路径 | 适用场景 | 实现与边界 |
|---|---|---|
| 调试浏览器 CDP | 备用/兜底：需要读取 HttpOnly Cookie 或 Local Storage 无可用令牌时 | `lib/browser-accounts.mjs` 只连本机 loopback 调试地址（默认 `http://127.0.0.1:9222`，发现端口 9222 / 9333）：`GET /json/list` → 仅精确匹配已注册 origin 的标签页 → WebSocket `Runtime.evaluate` 读取固定白名单键（`auth_token` / `access_token` / `accessToken` / `token` / `auth_user` / `user` / `expires_at` 等，ChatAnywhere 另读 `chatanywhere-session`），再用 `Network.getCookies` 读取 HttpOnly Cookie。不读 password / refresh / 整库；连接 5s、求值 8s 超时，最多 40 页。`lib/browser-launch.mjs` 的「启动调试浏览器」以 `--remote-debugging-port=9222 --user-data-dir=<独立配置目录>` 启动本机 Chrome/Edge（端口已有可用 CDP 实例则复用），可「接管现有 Chrome 登录态」（复制为 best effort，随后立即扫描预览），并生成桌面快捷方式。 |
| Local Storage 直读 | 默认路径：普通 Chrome/Edge 已登录目标站点 | `lib/local-browser-accounts.mjs` 在 worker 线程直接只读本机 Chrome/Edge 配置目录下 `Local Storage/leveldb` 的 `*.log` / `*.ldb`（`Default` / `Profile N` / `Guest Profile` 及任何含 `Local Storage/leveldb` 的目录），按精确 origin 解析 `_<origin>\0…` 键，只取白名单键；不启动浏览器、不读密码库、不访问站点。本机结果优先，CDP 只补本地未覆盖的 origin。 |
| HttpOnly Cookie | New API 五站与 ChatAnywhere：网页登录态在 HttpOnly Cookie，本地磁盘直读读不到 | 仅当 Local Storage 令牌缺失、过短或已过期（`localUsable=false`）时回退：从调试浏览器 `Network.getCookies` 取 Cookie 拼成 `Cookie` 头，作为 `kind: "cookie"` 凭据导入，到期时间取所选用途 Cookie 的最早 `expires`。New API 五站允许 `new_api_refresh` / `session` / `token` / `auth_token` / `access_token` / `acw_sc__v2` / `acw_sc__v3` / `acw_tc` / `cdn_sec_tc` / `cf_clearance` / `__jsluid_s` / `__jsl_clearance_s` / `ca_console_rt`（AnyRouter 必须带 `acw_sc__v2` 等 WAF Cookie）；ChatAnywhere 只允许 `ca_console_rt`。普通 Chrome 的后台扫描读不到 HttpOnly Cookie，会明确提示改用站点详情粘贴或调试浏览器。 |
| 粘贴 API / Cookie | 任意时刻的手动兜底：站点详情「粘贴 API 密钥导入」/「粘贴 Cookie 导入」 | 支持 Bearer 的站点显示「粘贴 API 密钥导入」（New API 五站、ChatAnywhere 等）；仅支持 Cookie 的站点（如 Sean AI）显示「粘贴 Cookie 导入」。保存后立即调用额度接口验证；遇到 `login_required` / `verification_required` / `interface_changed` 会撤销刚新增的无效账号。密钥/Cookie 只保存在本机凭据文件，不显示在页面、日志或历史中。 |

扫描结果：v2.5.1 起「读取并导入登录态」在扫描后自动导入全部可读候选；空结果会列出「未读到可导入的 Local Storage 令牌」的站点并区分「未登录」与「HttpOnly Cookie / 网页内存会话不可后台读取」。站点卡片无账号时徽标显示「待导入」，不再显示「可自动」。

## 凭据与安全
- 状态与凭据分离：`aicoding-console-state.json` 不含任何凭据；`aicoding-console-credentials.json` 独立保存，权限 `0600`（Windows 上 `0600` 不保证生效，请自行收紧目录权限）。旧版明文 `aicoding-console.json` 会在首次启动时自动迁移并清洗。
- API / UI / 日志 / 历史 / 事件永不返回凭据；消息经脱敏（Bearer / sk- / JWT / 密码等）。到期提醒只公开凭据时间戳，不公开凭据内容。
- 凭据类型：`bearer`（Access Token / API Key）、`refresh`（Sub2API Refresh Token，自动换取并写回轮换后的 token）、`cookie`（NewAPI 会话 Cookie）、`userPassword`（重登型邮箱/密码）。
- 上游端点必须精确等于注册表 origin；拒绝 localhost / 私有 / link-local / 云元数据地址。
- 非幂等写先落持久化占位（pending/success/unknown），同站点+账号+周期不重复提交；只有能证明未执行的确定性失败才释放。

## 调度
- 每日按设置时间（默认 `00:10`，北京时间）自动签到；非零点重置站点在重置后执行。
- 失败重试退避 10 / 30 / 120 分钟；签到成功但额度未增加时，按 5 / 30 / 120 分钟只读复核额度，最多 3 次，绝不虚构签到前余额。
- 额度证据四态：`increased` / `confirmed` / `pending` / `unknown` / `unconfirmed`；`creditChange = (after-before) + (usedAfter-usedBefore)`。

## 主要接口
`GET /api/ping`、`GET /api/health`（公开）；`GET /`（注入 page key）；`GET /ui/*`（静态）。
需 `x-acb-key`：`GET /api/state`、`GET /api/sites`、`POST /api/sites/:id/select`、`PATCH /api/settings`、`POST /api/accounts`、`PATCH /api/accounts/:id`、`DELETE /api/accounts/:id`、`POST /api/accounts/bulk`、`GET /api/export`、`GET /api/host-accounts`(+`/import`)、`GET /api/browser-accounts`(+`/import`)、`POST /api/checkin`、`POST /api/balance`、`POST /api/open`、`GET /api/history?limit=200`、`GET /api/quota-ledger`、`GET /api/scheduler`、`POST /api/scheduler/run`。

## 安装
```text
magpie plugin add github:nircikt/magpie-aicoding-console#<commit-sha>
```
page 插件无需 provider 登录；首次使用需在页面中手动录入各站点凭据。默认服务端口 `3527`，可通过插件 `port` 选项修改。

## 开发
```powershell
node --test tests/*.test.mjs
node scripts/check.mjs
node scripts/smoke-ui.mjs          # 起真实服务，验证响应头/鉴权/账号 CRUD/导入预览/脱敏导出（24 项）
node scripts/dev-ui.mjs 3527       # 本地页面验收实例；端口占用会自动换到空闲端口并打印真实 URL
python -X utf8 scripts/test-ui-buttons.py  # 真实 Chromium，受限 iframe 下逐按钮回归（52 组）
```

`tests/ui-form.test.mjs` 覆盖表单保存与登录反馈；`tests/ui-structure.test.mjs` 检查 id/CSP/无障碍名称及受限 iframe 的 click 提交；`tests/ui-render.test.mjs` 用冻结时钟验证站点重置周期、北京时间格式化、到期提醒与心跳渲染；`tests/agentrouter-browser-accounts.test.mjs` 覆盖八站导入与 AgentRouter 只读令牌路径。浏览器按钮回归需 Python Playwright 与 Chromium，使用隔离内存 fixture，不读取真实凭据、不触发真实签到。完整验收运行上述单测、检查、冒烟和按钮回归。

## 高级调度、异常中心与月报（2.6.0）
- **多时间点/星期/补签**：`/api/settings` 支持 `times`（最多 6 个北京时间 `HH:MM`）、`days`（`0=日…6=六`）与 `catchUp: { enabled, maxDelayMinutes }`；只补签**当前周期**内漏检的时间点，不跨日重复领旧奖励。单时间点默认配置与旧版完全兼容。
- **按账号计划与重试**：账号编辑可设置 `schedule: { mode: "inherit"|"custom"|"off", times, days }` 与 `retryDelaysMin`（分钟数组，覆盖站点级失败重试间隔）；`state.sites[siteId].autoSlots` / `accountRetry` 持久化每个时间点与每个账号的重试进度，崩溃/重启后按补签策略恢复。
- **异常中心**（`/api/issues`）：从最近签到结果与凭据有效期派生高/中优先级异常（登录态失效、会话过期/7 天内到期、验证码、接口变化、重试耗尽），脱敏输出并给出「重新登录」/「打开站点」动作；`/api/accounts/relogin` 打开已注册站点并尝试读取调试浏览器登录态。恢复成功后对应异常自动消失。
- **月报**（`/api/report?month=YYYY-MM[&format=csv]`）：按北京时间自然月汇总按日、按站点、按账号数据。只把额度账本中「流水确认增长且上游确认签到成功」的额度计入 `confirmedQuota`；站点回报但无流水证据的奖励单列 `reportedQuota`，不混入确认收益。页面「月报」面板可切换月份并导出 CSV。

## 数据位置与迁移
- 状态与凭据固定保存在 `~/.config/magpie/aicoding-console/`（Windows 为 `%USERPROFILE%\.config\magpie\aicoding-console\`），不随宿主进程的 `XDG_CONFIG_HOME` 或 cwd 变化。
- 启动时若固定目录还没有任何账号/事件/凭据，而旧 XDG 目录（`<XDG_CONFIG_HOME>/magpie/aicoding-console`，或旧宿主直接把 XDG 当配置根的 `<XDG_CONFIG_HOME>/aicoding-console`）有数据，会自动迁移一次：固定目录为空则整体复制状态、凭据与控制台密钥（覆盖前把已有空文件备份为 `.before-migrate-*.bak`）；两边都有数据时按账号 id 并集合并，已有账号、设置与凭据以固定目录为准，只补缺失项。
- 显式传入 `configDir`（测试、独立进程）始终原样使用，不触发迁移；固定目录已有数据时不会反复合并，避免已删除账号复活。
- 测试进程（`node --test` 会注入 `NODE_TEST_CONTEXT`）默认禁用真实浏览器副作用：不复制本机 Chrome 配置、不启动调试浏览器、不访问 9222。`startService` 支持注入 `openImpl` / `openInCdpImpl` / `launchBrowserImpl` / `takeoverImpl` / `persistCookiesImpl` 替身。

## 空白页排查
1. 确认服务在跑：`curl http://127.0.0.1:3527/api/ping` 应返回 `version`/`instance`/`storeIdentity`。
2. 带路页会显示目标地址；若 5 秒后仍空白，按提示在本机浏览器打开该地址或点“重试”。
3. 端口被旧实例占用时，`/api/ping` 的 `version`/`instance` 应与装机包一致；必要时 `magpie plugin off/on`（不要重启 magpie）。
4. 页面壳出现但内容空白，多为 CSP/资源加载问题；本版本 CSP 用 `script-src 'self'` 并补 `frame-ancestors`，Origin 三态与 OPTIONS 预检均已处理。
5. 端口被旧实例占用时，旧进程可能仍提供旧路由/新页面：以 `/api/ping` 的 `instance` 与当前启动实例比对，不要只看页面能打开。`scripts/dev-ui.mjs` 会先探测空闲端口并回显 `instance`。
