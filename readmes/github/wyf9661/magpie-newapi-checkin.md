# magpie-newapi-checkin

插件 ID 为 `newapi-checkin`；每个已配置的 NewAPI 站点会在 Magpie 中注册一个**独立 provider**，独立登录、配置、模型目录、请求路由、额度和签到。没有聚合型 NewAPI 总 provider；同名模型只在各站自己的 provider 下出现，不合并为跨站列表。

插件 ID 保持 `newapi-checkin`。旧数据仍在 `<Magpie config>/newapi-checkin/`；无需换包名或原地重写旧 provider 配置。

## 登录与旧站接入

- **站点账号 + 密码**：按站点要求加密登录；密码只用于当次交换，不保存在 Magpie auth、插件配置、备份或日志中。
- **AT + 用户 ID**：在该站点 provider 中以已配置站点地址和用户 ID 登录，不能把它改绑到别的站点/用户。两种账号登录方式都会核对身份，并从本站已有启用模型令牌中同步推理 key。
- 首次账号登录有多个启用令牌时，必须填已有令牌 ID；重新登录会优先沿用本站该账号上次已核验的 token ID，并再次确认它仍启用且归属相同用户。插件只读取现有令牌，不创建 token、不改令牌组、不改绑旧 provider key。
- **独立 API key**：还可添加公益站另行提供的模型 key。先只读验证本站 `/v1/models`，然后作为单独的 Magpie key 账号保存；不会替换账号登录、绑定到管理 AT、创建/修改站点 token，也不会把管理用户 AT 或 user ID 附到 key 的请求上。独立 key 不获得账号签到或临时额度资格；本站未提供 key 余额时显示“未知”，不当作 0。
- 普通用量读取不回传完整 key。需要查看时，在 Magpie 用量卡片点击 **查看 API key** 并确认；界面短暂显示后会自动消失。不要在屏幕共享、日志或聊天中泄露。
- 对已有 19 个站点，可从 Magpie 的 **Import accounts from a file** 挑选 manager 生成的无凭据站点清单。已登录的站点账号会被保留；其余站点只导入本地引用，不复制管理 AT 或模型 key，之后须在各站 provider 中单独登录。缺少唯一 key、身份冲突或旧绑定不明时 fail closed。
- 若旧 `newapi` provider 下**恰有一个**可与配置站点唯一匹配的登录，那个站点暂时保留 provider ID `newapi`（显示站点自己的名字），以保持旧路由组前缀仍指向同一站点；其他站点以自己的站点 ID 注册。旧聚合登录已落在多个站点或身份对不上时，插件拒绝自动分配，不猜测路由归属。

## 每账号用量与路由

站点显示名保留站名和地址，不附加短身份哈希；Magpie 原生 provider 详情会把 HTTPS 网站地址显示为可点击链接。站点与插件使用同一内置 NewAPI 图标，插件显示名为 `NewAPI`。

每个站点 provider 的账号卡单独展示本站余额、累计用量、签到状态及奖励、临时额度/到期时间和模型目录。模型返回裸 ID，由 Magpie 使用该站点 provider 前缀（例如 `newapi/deepseek` 或 `caroline/deepseek`），不同 provider 之间的相同裸 ID 互不合并。

推理加载器会验证模型确实在当前站点成功目录内，重新确认站点、用户、key 和临时额度，拒绝跨站模型、跨站 URL、额外端点和未绑定 key；请求中的入站授权头、Cookie 和 user ID 不透传。目录缓存、登录、配置和请求均按站点 provider 隔离；目录获取失败时显式返回空目录。模型目录和推理请求沿用该 Magpie provider 的订阅代理；旧站配置中的站点 proxy 也按站点隔离。

签到读取沿用旧站点日历、全局/站点时区、claim 和调度锁；Magpie 原生签到与旧调度共享账本，防止重复 POST。签到状态未知、身份不符或站点需要浏览器验证时 fail-closed。明确关闭签到的账号、anyrouter 域名一律不自动签到，只显示手动签到状态。

## 兼容、安全与回退

- 保留插件 ID `newapi-checkin` 和 `<Magpie config>/newapi-checkin/` 数据目录、全部既有站点、签到历史、旧 provider 和路由组；插件注册不改写 `providers.json`。
- 主供应商列表的登录账号余额展示由 Magpie GUI 自身负责；插件 usage hook 已返回逐账号余额。要在主行显示插件账号余额，运行的 Magpie GUI 需包含按 `account.user` 精确匹配主账号 quota 的 UI 修复，不能把多个 API key 的余额误加到账号上。
- 旧自建 provider ID 与新插件 provider 冲突时由 Magpie 自身的订阅 ID 规则分离（常见显示为 `<site>-plugin`），旧 provider 不会被覆盖。只有聚合 `newapi` 登录身份唯一匹配时才保留原 provider ID 作为该站兼容别名。
- 更新前核对登录身份、key 所属模型令牌与旧 provider 的站点 URL、user ID、入口、授权 key。任一证据不匹配时不开路由，要求重新登录验证。
- 登录产生的凭据只由 Magpie 原生锁保存；旧管理凭据仍按原来的 `0600 accounts.json` 存储。插件状态和历史不保存任何密钥。
- 不复用管理 AT 作为推理 key，不自动新建、删除或更改绑任何 NewAPI token 或独立旧 provider；旧站 manager 的自建 provider 同步默认不启用新站，不直接编辑 Magpie 的 `providers.json`。
- 旧 custom provider 的后台 key 同步只有在 token 明确带有与站点用户一致的 `user_id`、且现存 key 能唯一对应本站 token 时才允许；现存 key 不同、token 归属缺失/不符或候选不唯一时 fail closed，绝不自动改绑。
- 网站 WAF/2FA 不会被脚本求解或绕过；需要时转为人工确认。
- 不发合成模型请求、做端点测活或执行自动路由写入。旧配置里的临时额度 provider/route-tuner 保持原样。

## 本地开发与验证

```sh
npm test
npm run test:bun
npm pack --dry-run
node test/host-integration.mjs /path/to/magpie/internal/plugin/host.js
```

隔离 RPC 测试使用模拟站点，仅验证 Magpie 插件宿主从单个包注册多个站点 provider、旧唯一站点 ID 保留、两种登录、分站用量/签到和按 provider dispatch；不访问真实站点。模块在插件启动时读取最多 100 个配置站点（有界 hook slots）；新增站点后需重新加载 Magpie 插件宿主，才能出现在“添加供应商”中。
