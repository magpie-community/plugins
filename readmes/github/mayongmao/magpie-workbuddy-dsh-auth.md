# magpie-workbuddy-dsh-auth

> ### ✅ 已解决 Magpie WorkBuddy 插件掉线问题
>
> 通过接入本机 WorkBuddy 桌面端的 TuringShield SDK 真实 `X-Device-Token`，解决了国内版 `workbuddy` 因缺少设备头导致的 `401 / 12153 refresh token revoked` 掉线问题。详见下方 [真实设备 token](#真实设备-token-turingshield-sdkcn-站可选) 一节与 issue [#3068](https://github.com/magpie-community/plugins/issues/3068)。

独立包装插件：复用 `@magpie-community/opencode-workbuddy-auth` 的模型列表、积分、签到、语音、浏览器登录、桌面登录、API Key 和导入，只把 token 续期与 401/失效判定替换为 DSH 风格策略。

## 策略

- 续期窗口采用 DSH 的自适应公式：`min(5 天, access token 生命周期 × 25%)`。不知道签发时间时退回固定 5 天上限。
- 每次续期都在 Magpie 的 `client.auth.lock` 账户锁内进行，锁内重新读取最新凭据；其他进程/请求已经保存的新 token 直接采用，不重复消费 refresh token。
- 刷新请求使用 DSH 风格头：`X-Refresh-Token`、`X-Auth-Refresh-Source: workbuddy`、`Content-Type: application/json`、`X-Domain`，并保留企业账号的 `X-Enterprise-Id` / `X-Tenant-Id`。
- 只有刷新接口的业务 JSON 明确给出吊销语义（`code === 12153`，或 `invalid_grant` / `refresh token revoked` / `offline user session not found`）才判定 sign-in 被拒绝；网关的 OpenResty/APISIX HTML 401、裸 JSON 401/403、网络错误、超时、429、5xx 都不算账号吊销，继续保留现有 access token 并发散退避重试。即使确认吊销，只要当前 access token 仍有效，也保留账号到临近过期再要求重登。
- 刷新结果保存失败时保留在内存，下一次使用时先尝试补保存，避免刚拿到的新 token 因磁盘写入失败而丢失。
- 保留 community 的请求头、聊天改写、模型列表、积分、签到、语音和登录入口。
- 对虚拟 OAuth 账号请求注入稳定的 `X-Machine-ID` 与 `X-Session-ID`：设备盐首次生成后保存为 `$DSH_HOME/.workbuddy-device.json`（未设置 `DSH_HOME` 时为 `~/.dsh/.workbuddy-device.json`；也可用 `MAGPIE_WORKBUDDY_DEVICE_SALT_DIR` 指定目录）。标识按账号 `uid` 隔离，和 `dsh-connect-workbuddy` 使用同一派生方式，使同机两个客户端对同一账号呈现同一虚拟设备。

## 虚拟设备头

`device.mjs` 负责设备盐和标识派生，`core.mjs` 只在外层 `auth.loader.fetch` 中注入，不修改社区插件文件。API Key、桌面凭据和没有 `uid` 的账号不加虚拟设备头；请求已经带有真实 `X-Device-Token` 时不会叠加虚拟头，调用方原本的 `RequestInit` 也不会被修改。号池切换账号后，下一条请求会按当前账号的 `uid` 重新派生。盐文件损坏、版本不识别或读写失败时，不会静默替换盐，也不会阻断聊天：请求继续但不带虚拟设备头，并记录一次警告以便排查。

## 真实设备 token（TuringShield SDK，CN 站可选）

按 issue [#3068](https://github.com/magpie-community/plugins/issues/3068) 的实验方向，国内版 `workbuddy` 可以尝试让请求携带本机 WorkBuddy 桌面端自带腾讯 TuringShield SDK 签发的 `X-Device-Token`，并补齐桌面端的四个静态头：`X-Client-Version`（对齐已安装桌面端版本，默认 `5.13.2`）、`X-Client-Platform: windows`、`X-Client-Product: workbuddy-desktop`、`X-Custom-Channel-Id: unknown`。

- **只作用于 CN 站点**：仅 `workbuddy` 的 CN 端点会注入；国际版 `workbuddy-ai`、API Key、桌面导入凭据不会收到这些头。
- **生效范围**：`core.mjs` 在包装的 `auth.loader.fetch`、刷新请求（`DshRefresher`）、`usage`、`checkin`、`provider.models` 路径上都注入；为解决社区插件内部直接 `fetch` 的问题，还在插件进程内安装了一个常驻的限作用域 `fetch` 包装（用 `AsyncLocalStorage` 隔离：只在包装插件调用上述社区函数期间、且仅对 CN WorkBuddy 主机生效，其他调用与其他供应商直接透传，不修改请求）。
- **互斥**：拿到真实 `X-Device-Token` 时不再发送虚拟派生的 `X-Machine-ID`/`X-Session-ID`；SDK 缺失或失败时按 issue 建议省略该头，保留请求和已有虚拟设备头逻辑，不伪造 token。
- **缓存与隐私**：token 只缓存在内存，有效期 60 秒（约等于桌面端 5 分钟轮换的一部分），并发的查询会合并成一次 SDK 调用；**不写盘、不打印 token 内容**，失败只记一条不含 token 的提示日志。
- **发现 SDK**：环境变量 `WORKBUDDY_TURING_SDK_DIR` 显式指定优先（指向 `native/turing-sdk` 目录）；否则在 Windows 上按 `WORKBUDDY_DESKTOP_DIR`、常见安装目录（`%LOCALAPPDATA%\Programs\WorkBuddy`、`%ProgramFiles%\WorkBuddy`、`D:\Program Files\WorkBuddy` 等）自动查找 `versions\<版本>\resources\app.asar.unpacked\native\turing-sdk` 或 `resources\...`。
- **平台范围**：当前只在 Windows 上启用。issue 已验证 Windows 可直接加载 SDK；macOS 需要真正的 Electron 主循环才能取到 token，本插件包装运行在 Magpie 的 Bun 宿主里，不提供 macOS 路径。
- **如何关闭**：设置环境变量 `MAGPIE_WORKBUDDY_TURING=off`（或 `0`/`false`、`WORKBUDDY_TURING_DISABLE=1`），或向插件选项传入 `{ turing: false }`；关闭后完全退回虚拟设备头与原有请求形状。
- **注意**：设备 token 绑定本机设备指纹，**不要跨机器复制或复用**；测试与故障排查时可用 `turingTokenProvider` 选项注入模拟实现。

## 包装边界

插件加载时动态导入社区包并调用 `WorkBuddyAuthPlugin` 工厂，不修改社区包文件。社区包更新后，重启 Magpie 就会加载新版本。

为了让社区内部不再消费 refresh token，传给社区 `loader/models/usage/checkin` 的凭据会去掉 `refresh` 字段（`refresh: ""`）。这样社区内部的 `fresh()`、`ahead()`、`reissued()`、`refusedSignIn()` 都走“没有 refresh token”的路径。真正续期只发生在本插件中。

聊天请求收到 401 时，先读取响应正文：只有正文明确是凭证吊销语义时才强制刷新并重发一次；HTML 网关拒绝、裸 401 或其它非结论性拒绝直接返回 `X-Magpie-Sign-In: kept`，不触发刷新。重发仍为 401 时同样保留账号。`usage` / `checkin` 的 401 不触发强制刷新，只把 `signIn: expired` 降级为 `kept`，避免后台探活把号池刷成掉线。

## 兼容性与失败方式

- 当前按社区 `0.2.91` 的钩子形状校验；低于 `0.2.91` 会拒绝加载。
- 启动时会检查 `config`、`chat.headers`、`provider.models`、`auth.loader`、`auth.refresh`、`auth.usage`、`auth.checkin`、`auth.methods` 以及 `_internal.SITES.workbuddy` / `_internal.endpointOf`。缺失时抛出明确错误，不会静默回退到两套刷新逻辑同时运行。
- 社区更新到新版本后如果钩子形状变了，需要更新本包装插件；如果形状保持兼容，直接重启即可。
- 社区 `auth.import` 是用户明确触发的导入流程，仍由社区路径执行（导入本来就会向 WorkBuddy 换取新 token 并让来源退出）。

## 安装 / 验证

通过 GitHub 安装：

```bash
magpie plugin add github:mayongmao/magpie-workbuddy-dsh-auth
```

也可以克隆本仓库后，在 Magpie 的插件界面添加本目录，或使用 Magpie CLI 添加本地路径。仓库：https://github.com/mayongmao/magpie-workbuddy-dsh-auth 。两个插件都会保留：

- 社区插件：`@magpie-community/opencode-workbuddy-auth`
- 包装插件：`magpie-workbuddy-dsh-auth`

安装后，Magpie 应用侧栏的「插件」分组里会出现本插件自己的页面标签 **WorkBuddy 外挂**（由 `package.json` 的 `magpie.page` 声明），页面会显示当前是否检测到 `workbuddy` 供应商以及接管状态。Magpie 的插件商店/发现列表只展示社区、npm 与 git 包，按本地路径添加的包装插件不会在那里单独成卡片；它作为本地路径插件记录在 `plugins.json` 中，并以 `servedBy` 关联显示在社区 WorkBuddy 插件条目下；命令行用 `magpie plugin list` 或 `magpie plugin list --json` 查看。

Magpie 的 `auths()` 规则会让用户路径插件优先接管 `workbuddy` 的认证钩子；同一 provider 的模型等钩子由包装插件转发给社区插件。只处理国内版 `workbuddy`，不改 `workbuddy-ai`。

回滚：禁用或移除包装插件，保留并重新启用社区插件即可；本插件不会改写社区的 `index.mjs`。

## 离线测试

```bash
node --test tests/*.test.mjs
```

测试使用模拟的 Magpie `client.auth`、模拟 fetch 和本地社区插件；不会调用真实 WorkBuddy 接口，也不会修改真实 `plugin-auth.json`。

`tests/device.test.mjs` 覆盖盐文件首次创建、并发、损坏保护与账号隔离；`tests/turing.test.mjs` 覆盖 Turing SDK 的配置、60 秒缓存、并发去重、失败降级、静态头和“不写盘”；`tests/integration.test.mjs` 覆盖 loader/刷新请求头注入、号池切换、真实设备 token 与虚拟头互斥、SDK 失败降级、CN 主机判定和 scoped fetch 隔离。

集成测试默认从 `C:/Users/<user>/.config/magpie/plugins/node_modules/@magpie-community/opencode-workbuddy-auth` 加载社区插件；若路径不同，可设置环境变量 `MAGPIE_COMMUNITY_WORKBUDDY_AUTH` 指向真实安装目录。

## 账号管理页与统计页（移植自 dsh-connect-workbuddy）

本插件的页面（「WorkBuddy 外挂」）移植了 [dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy) 的账号管理页与积分统计页，并通过 Magpie 的 `magpie.page.service` 机制在插件宿主中运行本地 HTTP 服务（默认 `127.0.0.1:3477`）。Magpie 桌面窗口的插件页被 CSP 限制为 `connect-src 'none'`（不能 `fetch`），且此时 `magpie.service` 为空；所以 `page/index.html` 是一个载入页，加载 bridge 后**自行跳转**到本地服务提供的页面（`http://127.0.0.1:3477/`）；在 `magpie web`（浏览器访问）下则跳转到 `magpie.service` 的代理地址。本地服务自己提供 UI 文件（`page/ui.html`、`app.js`、`style.css`）并带 CORS 头。

- **账号管理**：账号池（启用、成员勾选、目标测试模型、限流时暂停换号、自动等待冷却结束再重试、保存/放弃修改）、账号列表（账号、积分概览、状态、签到状态、最近一次测试结果）、批量签到勾选账号、批量测试勾选账号（经本地 Magpie 网关发一次真实的最小请求，结果记入 `probes.json`）、账号别名（1–32 个可见字符，仅保存在本机）、重新检测账号。
- **会话账号**：新会话默认与子任务默认（跟随全局 / 指定账号），保存在 `prefs.session`。
- **成长中心**：自动兑换成长奖励、自动点亮「今日活跃」、自动推进猫猫旅行三个开关（默认关闭），保存在 `prefs.growth`；Magpie 侧只保存偏好，实际执行仍由 Magpie／WorkBuddy 决定。
- **模型**：列出 workbuddy 的模型（名称、上下文、倍率、是否支持推理/图片），来自 `plugin-providers.json`。
- **导出 / 导入账号**：导出所选账号为 JSON 文件（记录含 `key`，导入时按 key 覆盖对应账号），导入前先预览、勾选要导入的项。
- **宿主托管（只读）**：OAuth 登录方式、设备档位、模型管理这三项由宿主插件（Magpie 与社区 WorkBuddy 插件）管理，本插件**只映射显示**其状态（来源：`plugin-providers.json`、设备盐与 TuringShield SDK 探测），不提供任何操作入口、不写入宿主配置。数据由 `GET /host-map` 提供。
- **积分统计**：累计获取 / 累计消耗 / 累计作废 / 当前余额 / 统计天数、临期积分、近 30 天日表格（日期、获取、消耗、到期作废、余额、变化、连登），以及使用概况（按日、按账号）。
- **数据来源**：账号、签到状态、积分/用量来自 Magpie 已保存的 `plugin-auth.json`、`plugin-checkin.json`、`quotas.json`、`usage.jsonl`、`plugin-providers.json`；账号池、别名等偏好保存在 `$XDG_CONFIG_HOME/magpie/magpie-workbuddy-dsh-auth/prefs.json`；积分账本保存在同目录 `ledger.json`；测试结果保存在同目录 `probes.json`。**列表与统计接口不返回任何 token / refresh token / 密钥内容**；只有用户显式点击「导出账号」时才通过 `/transfer/export` 返回所选账号的凭据记录。
- **端口**：`package.json` 的 `magpie.page.service` 声明了 `{"port":3477,"option":"accountServicePort"}`，可用插件选项 `accountServicePort` 改端口。
- **映射说明**：DSH 与 Magpie 都有对应概念的能力（账号池、签到、账号别名、积分统计等）直接映射到 Magpie 的数据与本地服务；Magpie 侧没有执行器的能力（成长中心的兑换/活跃/旅行、OAuth 扫码登录、设备档位等）在页面上以开关/偏好形式保留，具体执行以 Magpie／WorkBuddy 自身能力为准。

源码：`account-store.mjs`（数据读写）、`account-service.mjs`（本地 HTTP 服务）、`page/index.html`、`page/app.js`、`page/style.css`。测试见 `tests/account-store.test.mjs`。

## 致谢

本插件的 token 续期与失效判定策略借鉴自 [dingminhua/dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy)（作者 [@dingminhua](https://github.com/dingminhua)）。该项目的自适应续期窗口、账户锁内重读、刷新后补保存和 401 判错思路，是本文「策略」一节的基础。`dsh-connect-workbuddy` 以 MIT 许可开源，感谢作者的无私分享。

同时感谢社区插件 [@magpie-community/opencode-workbuddy-auth](https://github.com/magpie-community/plugins) 提供 WorkBuddy 登录、模型列表、积分、签到、语音等能力；本插件只是在其之上包装续期逻辑，并不修改社区源码。

感谢 [@Bluesea80](https://github.com/Bluesea80) 在 issue [#3068](https://github.com/magpie-community/plugins/issues/3068) 中定位了 CN 站 `X-Device-Token` 的根因并给出可验证的解决方案：本插件的真实设备 token（TuringShield SDK）接入正是按该思路实现的。

## 免责声明

- 本插件为第三方非官方项目，与 WorkBuddy / CodeBuddy 官方及其关联公司无关，也未获得其认可或授权。
- 本插件仅修改本地 Magpie 中的 token 续期与失效判定逻辑，不修改、不破解 WorkBuddy 服务端，也不提供任何绕过风控或账号限制的能力。
- 使用非官方插件、多账号池或第三方客户端接入 WorkBuddy 服务，可能违反其用户协议并导致账号被限制或封禁。是否使用及使用后果由使用者自行承担。
- 本插件按「现状」提供，不保证可用性、准确性或不会触发账号风控；作者不对因使用本插件造成的账号异常、数据丢失或其他损失负责。
- 使用前请自行确认你拥有所管理账号的合法授权，并自行备份 `plugin-auth.json` 等凭据文件。

## 开源许可

本项目以 [MIT License](./LICENSE) 开源，Copyright (c) 2026 mayongmao。

- 本仓库代码：MIT。
- 社区插件 `@magpie-community/opencode-workbuddy-auth`：遵循其自身许可。
- 借鉴来源 `dsh-connect-workbuddy`：MIT，Copyright 归其作者所有。

使用、复制、修改或分发本项目时，请保留 LICENSE 中的版权与许可声明，并遵守上述第三方项目的许可条款。
