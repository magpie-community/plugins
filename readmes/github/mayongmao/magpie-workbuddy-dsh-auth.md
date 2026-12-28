# magpie-workbuddy-dsh-auth

独立包装插件：复用 `@magpie-community/opencode-workbuddy-auth` 的模型列表、积分、签到、语音、浏览器登录、桌面登录、API Key 和导入，只把 token 续期与 401/失效判定替换为 DSH 风格策略。

## 策略

- 续期窗口采用 DSH 的自适应公式：`min(5 天, access token 生命周期 × 25%)`。不知道签发时间时退回固定 5 天上限。
- 每次续期都在 Magpie 的 `client.auth.lock` 账户锁内进行，锁内重新读取最新凭据；其他进程/请求已经保存的新 token 直接采用，不重复消费 refresh token。
- 刷新请求使用 DSH 风格头：`X-Refresh-Token`、`X-Auth-Refresh-Source: workbuddy`、`Content-Type: application/json`、`X-Domain`，并保留企业账号的 `X-Enterprise-Id` / `X-Tenant-Id`。
- 只有刷新接口的业务 JSON 明确给出吊销语义（`code === 12153`，或 `invalid_grant` / `refresh token revoked` / `offline user session not found`）才判定 sign-in 被拒绝；网关的 OpenResty/APISIX HTML 401、裸 JSON 401/403、网络错误、超时、429、5xx 都不算账号吊销，继续保留现有 access token 并发散退避重试。即使确认吊销，只要当前 access token 仍有效，也保留账号到临近过期再要求重登。
- 刷新结果保存失败时保留在内存，下一次使用时先尝试补保存，避免刚拿到的新 token 因磁盘写入失败而丢失。
- 保留 community 的请求头、聊天改写、模型列表、积分、签到、语音和登录入口。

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

安装后，Magpie 应用侧栏的「插件」分组里会出现本插件自己的页面标签 **WorkBuddy 续期**（由 `package.json` 的 `magpie.page` 声明），页面会显示当前是否检测到 `workbuddy` 供应商以及接管状态。Magpie 的插件商店/发现列表只展示社区、npm 与 git 包，按本地路径添加的包装插件不会在那里单独成卡片；它作为本地路径插件记录在 `plugins.json` 中，并以 `servedBy` 关联显示在社区 WorkBuddy 插件条目下；命令行用 `magpie plugin list` 或 `magpie plugin list --json` 查看。

Magpie 的 `auths()` 规则会让用户路径插件优先接管 `workbuddy` 的认证钩子；同一 provider 的模型等钩子由包装插件转发给社区插件。只处理国内版 `workbuddy`，不改 `workbuddy-ai`。

回滚：禁用或移除包装插件，保留并重新启用社区插件即可；本插件不会改写社区的 `index.mjs`。

## 离线测试

```bash
node --test tests/*.test.mjs
```

测试使用模拟的 Magpie `client.auth`、模拟 fetch 和本地社区插件；不会调用真实 WorkBuddy 接口，也不会修改真实 `plugin-auth.json`。

集成测试默认从 `C:/Users/<user>/.config/magpie/plugins/node_modules/@magpie-community/opencode-workbuddy-auth` 加载社区插件；若路径不同，可设置环境变量 `MAGPIE_COMMUNITY_WORKBUDDY_AUTH` 指向真实安装目录。

## 致谢

本插件的 token 续期与失效判定策略借鉴自 [dingminhua/dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy)（作者 [@dingminhua](https://github.com/dingminhua)）。该项目的自适应续期窗口、账户锁内重读、刷新后补保存和 401 判错思路，是本文「策略」一节的基础。`dsh-connect-workbuddy` 以 MIT 许可开源，感谢作者的无私分享。

同时感谢社区插件 [@magpie-community/opencode-workbuddy-auth](https://github.com/magpie-community/plugins) 提供 WorkBuddy 登录、模型列表、积分、签到、语音等能力；本插件只是在其之上包装续期逻辑，并不修改社区源码。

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
