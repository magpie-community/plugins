# magpie-plugin-omni

针对 Omni（`https://sub.omniai.cc`）的 Magpie 插件：支持账号登录、多账号每日签到、余额与签到状态展示，并保留 Responses 历史轮次中间件。供应商 ID 为 `omni`。

## 安装

在 Magpie 所在电脑运行：

```powershell
magpie plugin add D:\Projects\magpie-plugin-omni
magpie plugin options D:\Projects\magpie-plugin-omni '{"provider":"omni","origin":"https://sub.omniai.cc","maxUserTurns":100,"maxModelTurns":100}'
magpie plugin list
```

已有安装在 Magpie 插件页关闭再开启以加载新版。账号入口由 Magpie 的 Bun 插件宿主执行；历史中间件仍由网关自身加载。模型 ID 仍为 `omni/gpt-6.1-sol` 等。

## 账号登录与每日签到

```powershell
magpie plugin login omni
magpie quota omni
```

选择「Omni 浏览器登录（可自动签到）」，在新开的 Chrome / Edge 窗口正常登录。插件从该窗口读取面板会话，验证账号并选择一把现成、有效且已绑定分组的 API key。每次登录使用新的临时 profile；完成或取消时关闭并清理该窗口，不复用其他账号的浏览器状态。没有合适的 key 时，请先在 Omni 面板创建，不会自动创建或改绑 key。

也可选择「Omni 网页令牌（可自动签到）」，填写该站点 localStorage 中的 `auth_token` 和可选 `refresh_token`；可指定该账号的 API key，留空自动选取。纯「Omni API key」登录只能请求模型，不能签到。

登录后，打开 Magpie「供应商 → Omni」，展开「高级」，在「Omni · 每日签到」中选择开启；也可在「用量」页的 Omni 账号卡片点击「自动签到」。开关由 Magpie 管理，不在插件的 JSON 选项里。与星驰相同，由 Magpie 按北京时间每天对每个账号调度，结果显示在账号用量卡片；插件不另设定时器。需要多个账号时，再运行一次登录并使用另一个账号。

- 签到页面：<https://sub.omniai.cc/custom/daily-checkin>。
- 实际接口：`GET /api/checkin/status`、`POST /api/checkin`，使用面板 JWT，与模型 API key 分开。
- 支持今日已签、活动暂停、不可参与、验证码和失败状态；失败不会报领取成功。
- 会话失效时，使用 Magpie 的账号续期锁刷新并保存；旧宿主没有锁时提示更新或重新登录。网页登录的会话和 key 由 Magpie 保存，插件不记录凭据或历史文件。
- 用量查询仅读取余额和签到状态，不会领取奖励。签到状态窗口不参与余额路由。

现有自定义供应商的 key 本身没有网页登录信息；要自动签到，需要通过上述登录方式添加面板账号。安装到在用 Magpie 后请检查实际供应商和账号选择。

可用环境变量 `OMNI_BROWSER` 指定 Chrome / Edge 路径，`OMNI_PROFILE` 指定临时 profile 的父目录。

## 处理方式

- 默认用户消息和模型输出条目预算各为 **100**，来自用户报告，可配置。没有超过预算时原样放行。
- 超过预算时，把较早的已完成历史封装成一条 user 消息中的原文 JSON，保留近期原生消息，留出 5 条余量。不生成摘要，不删减历史文字。
- 模型输出保守统计 assistant 消息、reasoning、工具调用和 item_reference，不重复计算工具结果。可在单个用户任务内封装已完成的工具步骤。
- 系统和 developer 指令仍为原生角色；工具调用和结果、reasoning 与并行调用的依赖不拆开；原生图片、文件和音频仍以附件发送。再次封装时展开自己的旧归档，避免层层转义。
- 无法安全降低计数时不改写，让上游错误正常返回，不丢掉未完成的工具调用。
- 历史中间件不改回复内容或流式事件，不重试模型请求，不更换模型，不保存 key 或历史文件。

这只改变历史的传输表示。模型读取 JSON 历史的效果可能不同于原生角色消息；不能保证所有历史指令都被同样理解，也不减少上下文 token 用量或解除服务端额度限制。

## 范围

本版只处理客户端发来的 `/v1/responses` 全量回放请求。Chat Completions、Anthropic Messages、Gemini 和携带 `previous_response_id` 的响应链原样放行，即使 Magpie 最终会把它们翻译成 Responses。

本版**不**动态探测上限、不缓存上游反馈、不捕获错误后自动重试；如果通道上限改变，需要调整预算。服务器按连接、账号或其他不可见状态限制轮次时，这种历史封装不一定有效。

## 选项

```powershell
magpie plugin options D:\Projects\magpie-plugin-omni '{"provider":"omni","maxUserTurns":100,"maxModelTurns":100}'
```

| 选项 | 默认值 | 含义 |
| --- | --- | --- |
| `provider` | `omni` | 只处理这个实际路由到的供应商 ID，不按请求中的模型名字猜测 |
| `origin` | `https://sub.omniai.cc` | 实际供应商的 origin 校验；改用镜像域名时可指定 |
| `panelBaseUrl` | 与 `origin` 相同 | 登录、签到和账号资料的面板 origin |
| `baseUrl` | 面板 origin + `/v1` | 插件账号的模型 API base URL |
| `maxUserTurns` | `100` | 用户消息预算，正整数 |
| `maxModelTurns` | `100` | 模型输出条目预算，正整数 |
| `enabled` | `true` | `false` 时不改写任何请求 |

无效预算配置原样放行。不要把预算设得高于实际服务端限制。

停用整个插件会同时停用账号入口与历史中间件；仅关闭历史封装可设置 `enabled:false`。停用命令：

```powershell
magpie plugin off D:\Projects\magpie-plugin-omni
```

## 验证

```powershell
npm test
npm run verify:gateway
npm run verify:checkin
npm run verify:live   # 可选：用 Magpie 已保存的 Omni key 直连线上，原始与封装各发一次
```

第二条命令需要 PATH 上的 `magpie`，也可通过 `MAGPIE_BIN` 指定可执行文件。它创建独立配置、临时端口及本地模拟上游，验证实际 Magpie / moejs 加载、普通请求、SSE、多工具历史及其他供应商不受影响；不读取或使用真实 key，不改正在使用的 Magpie。

`verify:checkin` 使用实际 Magpie / Bun 插件宿主和本地模拟面板，验证两个账号分别登录、读取模型 key、领取、重复签到和用量卡片。隔离脚本均不访问真实账号；需要可用 Bun，可设置 `MAGPIE_BUN` 为已有 Bun 可执行文件，避免空白沙箱下载运行时。

设置 `OMNI_VERIFY_BROWSER=1` 再运行 `verify:checkin`，还会打开真实 Chrome / Edge，仅登录本地模拟账号，验证浏览器回调和临时 profile 清理。

2026-12-10：新增16项签到测试、两个账号的宿主集成测试和真实 Edge 的本地模拟登录通过；已只读核对线上页面脚本和未登录接口。当前工具浏览器未登录 Omni，**未执行真实账号登录、领取或到账验收**。

2026-12-09 的真实通道检查：现有 Magpie 入口的 100 / 101 轮请求分别在 90 秒超时；`magpie provider test omni gpt-6.1-sol` 先报 HTTP 200 但 20 秒内无回答，之后一次通过（6.7 秒）。

同日用已保存的 key 直连 Omni，做修前修后对照（`npm run verify:live`）：

| 请求 | 结果 |
| --- | --- |
| 原始 100 轮 | HTTP 503 `Service temporarily unavailable` |
| 原始 101 轮 | HTTP 502，Cloudflare `Bad gateway` 页面 |
| 封装后的 101 轮（96 条 user） | 120 秒超时 |
| 原始单任务 105 次工具调用 | 120 秒超时 |
| 封装后的 105 次工具调用（95 个模型条目） | HTTP 502，Cloudflare `Bad gateway` 页面 |

上游当时整体不稳定，修前修后都失败，没有一次返回明确的轮次错误。因此**未复现 100 轮限制，也未完成线上修后验收**。本地测试和隔离网关测试通过不能替代线上验证。

历史封装与浏览器登录逻辑改编自 [magpie-plugin-xingchi](https://github.com/postdare/magpie-plugin-xingchi) 的 MIT 授权实现，保留其版权声明。
