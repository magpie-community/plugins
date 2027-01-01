# magpie-newapi

插件 ID 为 `newapi-checkin`；每个已配置的 NewAPI 站点会在 Magpie 中注册一个**独立 provider**，独立登录、配置、模型目录、请求路由、额度和签到。没有聚合型 NewAPI 总 provider；同名模型只在各站自己的 provider 下出现，不合并为跨站列表。

包名为 `magpie-newapi`；插件 ID 保持 `newapi-checkin`，旧数据仍在 `<Magpie config>/newapi-checkin/`，无需原地重写旧 provider 配置。

## 登录与旧站接入

- **站点账号 + 密码**：按站点要求加密登录；密码只用于当次交换，不保存在 Magpie auth、插件配置、备份或日志中。
- **AT + 用户 ID**：在该站点 provider 中以已配置站点地址和用户 ID 登录；每个站点可以挂多个用户身份，用户 ID 不复用其它站点配置，也不会把已有账号改绑到别的站点。面板账号登录会核对身份，并从本站已有启用模型令牌中同步推理 key。
- **模型 API Key 直连**：直接填入站点签发的 NewAPI 模型 key（复用 `modelKey` 的 key 字母表与 `sk-` 归一化，不另造站点专属格式，也不允许使用站点管理 AT）；只读 `/v1/models` 验证可用目录，不调用面板余额、令牌列表、签到或刷新接口。直连账号没有余额/临时额度，原生签到返回非错误的 `inactive`（不参与）。
- 首次账号登录有多个启用令牌时，必须填已有令牌 ID；重新登录会优先沿用本站该账号上次已核验的 token ID，并再次确认它仍启用且归属相同用户。插件只读取现有令牌，不创建 token、不改令牌组、不改绑旧 provider key。
- 站点 provider 使用 `auth.single = false` 承载多个账号：同站可混合多个面板用户与多个直连 key。账号身份由站点+用户（面板）或站点+key（直连）决定，`auth.same` 据此保守判重：相同标签、不同 key 永不合并，同一 key/用户重复登录幂等；单个账号登出只影响该账号。同站额外面板账号只继承站点级签到策略（`checkinSite`、`checkinFormat`、`checkinTime`、`checkinTimeZone`），不继承主账号的 `checkinCookie`/`checkinUsername`/`checkinPassword`、管理 AT、token 选择或推理 key。
- 仅建直连站点时，`accounts.json` 只新增可选 `directSites: [{providerId, name, siteUrl, enabled?, routeEnabled?, proxy?}]`；不写 `providers.json`、不改已有供应商 ID 与 picks。站点 URL 与 effective provider ID（含 `newapi` 旧别名）仍唯一的约束覆盖 `accounts` 与 `directSites`：已有面板站点时只能从该 provider 行添加 key，不能重复注册同一站点。内部 hub 模块支持查看、改名、停用、配置站点级代理和删除直连站点，但插件未提供这些操作的独立管理界面或 RPC 入口；删除站点前需先在 Magpie 中登出绑定到该站点的宿主登录记录，仍有绑定登录时 hub 拒绝删除且不改写 `plugin-auth.json`。旧站点在 `accounts.json` 中的记录结构与 provider ID（含 `newapi` 唯一旧别名）保持不变，无需数据迁移；升级后新增的同站额外身份只保存在宿主 `plugin-auth.json` 中。
- 账号登录后由插件从本站已有启用模型令牌中确认推理 key，供该站点 provider 使用；普通用量读取和配置回读不展示完整 key 或 AT。
- 对已有 19 个站点，可从 Magpie 的 **Import accounts from a file** 挑选 manager 生成的无凭据站点清单。已登录的站点账号会被保留；其余站点只导入本地引用，不复制管理 AT 或模型 key，之后须在各站 provider 中单独登录。缺少唯一 key、身份冲突或旧绑定不明时 fail closed。
- 若旧 `newapi` provider 下**恰有一个**可与配置站点唯一匹配的登录，那个站点暂时保留 provider ID `newapi`（显示站点自己的名字），以保持旧路由组前缀仍指向同一站点；其他站点以自己的站点 ID 注册。旧聚合登录已落在多个站点或身份对不上时，插件拒绝自动分配，不猜测路由归属。

## 每账号用量与路由

站点显示名仅使用配置中的站点名称，不再拼接地址或身份哈希；未命名时才回退到地址。登录状态沿用 Magpie 原生的“已登录／未登录”，HTTPS 地址保留在 provider 详情的网站链接中。站点与插件使用同一内置 NewAPI 图标，插件显示名为 `NewAPI`。

所有界面调整只使用插件原生扩展契约，不修改或注入 Magpie 核心逻辑。插件列表中的“承载、工具、供应商”等元信息由 Magpie 根据真实注册内容生成，没有插件侧隐藏字段；本插件不注册智能体管理工具，站点管理通过原生登录入口完成，不会通过删除 provider 或登录方式来隐藏它们。精简名称不改变 provider ID、账号 UID、登录凭据、模型前缀或路由。

每个站点 provider 的账号卡单独展示本站余额、累计用量、临时额度/到期时间和模型目录；签到状态由独立的原生 `auth.checkin` 承载。模型返回裸 ID，由 Magpie 使用该站点 provider 前缀（例如 `newapi/deepseek` 或 `caroline/deepseek`），不同 provider 之间的相同裸 ID 互不合并。

推理加载器会验证模型确实在当前站点成功目录内，重新确认站点、用户、key 和临时额度，拒绝跨站模型、跨站 URL、额外端点和未绑定 key；请求中的入站授权头、Cookie 和 user ID 不透传。目录缓存、登录、配置和请求均按站点 provider 隔离；首次目录获取失败时显式返回空目录，已验证目录遇临时网络错误或 5xx/408/425/429 时可在原缓存有效期后最多复用 30 秒，绝不跨登录绑定恢复或滚动延长截止时间。401/403、显式业务错误、权威空目录及目录内容无效时不会复用旧目录。模型目录和推理请求沿用该 Magpie provider 的订阅代理；旧站配置中的站点 proxy 也按站点隔离。

签到读取沿用旧站点日历、全局/站点时区、claim 和调度锁；Magpie 原生签到与旧调度共享账本，防止重复 POST。签到状态未知、身份不符或站点需要浏览器验证时 fail-closed。明确关闭签到的账号、anyrouter 域名一律不自动签到，只显示手动签到状态。

站点可在 `accounts.json` 配置可选的 `checkinSite`（如 `https://checkin.example.com`；校验规则与 `siteUrl` 相同：HTTPS、无 userinfo/query/hash）：签到状态、签到领取、Turnstile sitekey 与签到临时额度改走该地址；留空时与 API 站点同源。添加站点时也会询问该字段（可留空）。

签到搬进同源网页表单的站点（例如 Birdman 的 `/quest/`）可设 `checkinFormat: "quest"` 并配 `checkinCookie`（登录后的 Cookie 头，可打印 ASCII、≤4096 字符），或改配 `checkinUsername` + `checkinPassword`（两者必须同时给）——两者至少有一样；写回的新 cookie 固定带 `new_api_has_session=1` 提示位。该格式不调 `/api/user/checkin`：GET `{checkinSite 或 siteUrl}/quest/`，页面出现「已签 … 明天零点」即今日已签；否则从服务端渲染的 `form#checkin` 取 action 与隐藏字段，用 `solver` 解页面 `data-sitekey` 的 Turnstile，把 token 填进 `cf-turnstile-response` 后按 `application/x-www-form-urlencoded` POST，只跟随同源跳转并读回已签文案才算成功。`checkinCookie` 只发给签到站同源请求；`checkinFormat` 缺省为 NewAPI 标准流程。Cookie 仅保存在 `accounts.json`/hub.update 配置中，列表只回显 `checkinCookieConfigured`，不返回明文。若签到 POST 已发出但无法确认结果，状态记为 `pending/verify-pending`，15 分钟内不再发第二次 POST；之后重试先 GET `/quest/` 核对，已签就结案，仍未签才允许重提。`manager.mjs status` 将该状态计入 waiting。会话过期（401/跳转/登录墙）时，如配了 `checkinUsername` + `checkinPassword`（两者同时给，仅 quest 格式；列表只回显 `checkinLoginConfigured`），插件会用 `solver` 解 `/api/user/login` 的 Turnstile 重新登录，再用面板 access_token 调 `/quest/site-login` 换新的 `quest` cookie，写回 `accounts.json` 后重试一次签到；没配凭据时仍报 login 让用户更新 cookie。

## 兼容、安全与回退

- 保留插件 ID `newapi-checkin` 和 `<Magpie config>/newapi-checkin/` 数据目录、全部既有站点、签到历史、旧 provider 和路由组；插件注册不改写 `providers.json`。
- 保留逐账号用量卡的余额展示；不额外实现供应商主行余额，也不为此修改 Magpie GUI。
- 旧自建 provider ID 与新插件 provider 冲突时由 Magpie 自身的订阅 ID 规则分离（常见显示为 `<site>-plugin`），旧 provider 不会被覆盖。只有聚合 `newapi` 登录身份唯一匹配时才保留原 provider ID 作为该站兼容别名。
- 更新前核对登录身份、key 所属模型令牌与旧 provider 的站点 URL、user ID、入口、授权 key。任一证据不匹配时不开路由，要求重新登录验证。
- 登录产生的凭据只由 Magpie 原生锁保存；旧管理凭据仍按原来的 `0600 accounts.json` 存储。插件状态和历史不保存任何密钥。
- 不复用管理 AT 作为推理 key，不自动新建、删除或更改绑任何 NewAPI token 或独立旧 provider；旧站 manager 的自建 provider 同步默认不启用新站，不直接编辑 Magpie 的 `providers.json`。
- 旧 custom provider 的后台 key 同步只有在 token 明确带有与站点用户一致的 `user_id`、且现存 key 能唯一对应本站 token 时才允许；现存 key 不同、token 归属缺失/不符或候选不唯一时 fail closed，绝不自动改绑。
- 网站 WAF/2FA 不会由插件内部执行远端脚本或绕过；需要时转为人工确认。**例外**：`accounts.json` 里配置 `solver` 且站点明确要求 NewAPI Turnstile 时，插件可通过 `/solve`、`createTask/getTaskResult` 或 `GET /turnstile`+`/result` 取一次 token 后重试。失败结果按配置、网络、超时、HTTP 状态、空 token、求解器拒绝和站点拒绝分别分类，历史只保存固定阶段/HTTP 状态和本地提示，不保存原始响应、API key、sitekey 或 token；求解失败仍停在人工验证，不重复提交领取请求。
- 不发合成模型请求、做端点测活或执行自动路由写入。旧配置里的临时额度 provider/route-tuner 保持原样。

## 本地开发与验证

```sh
npm test
npm run test:bun
npm pack --dry-run
node test/host-integration.mjs /path/to/magpie/internal/plugin/host.js
```

隔离 RPC 测试使用模拟站点，仅验证 Magpie 插件宿主从单个包注册多个站点 provider、旧唯一站点 ID 保留、两种登录、分站用量/签到和按 provider dispatch；不访问真实站点。模块在插件启动时读取最多 100 个配置站点（有界 hook slots）；新增站点后需重新加载 Magpie 插件宿主，才能出现在“添加供应商”中。
