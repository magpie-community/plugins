# magpie-signin-alert

magpie 网关钩子插件：**动态监控所有需要登录的 magpie 插件账号**，一旦发现某个账号被标记为「需要重新登录」，就通过 [Server酱](https://sct.ftqq.com/) 推送到手机。

## 特性

- **动态发现供应商**：不写死名单。每轮扫描读取 magpie 的 `plugin-providers.json`，凡是当前已加载插件提供、声明了 `oauth` / `login` / `cookie` 登录方式的供应商自动纳入监控；新安装的登录类插件无需改代码即可生效，卸载后自动移出。
- **多来源检测**：综合签到记录、额度快照、账号列表、登录凭据和 magpie 的 `onSignIn` 事件判断登录是否失效。
- **去重与重复提醒**：同一账号首次失效立即推送；持续失效每隔 `repeatHours` 小时提醒一次；恢复登录后自动解除。
- **不误报未登录的新插件**：只有出现在 `logins.json` 里的已登录账号才会被判定，装了插件但还没登录不会触发告警。
- **中文消息**：标题和正文均为中文，供应商显示名取自插件声明。
- **零依赖**：单文件 hooks，无第三方包。

## 安装

### 从 magpie 插件页安装（推荐）

本仓库已打上 [`magpie-plugin`](https://github.com/topics/magpie-plugin) 话题，magpie 会把它列在 **插件 → 发现 → 非官方插件 · GitHub**（最多约 10 分钟刷新一次）。

在插件页搜索「登录失效告警」或 `magpie-signin-alert`，点「安装」即可。

### 命令行安装

```bash
# 从 GitHub 安装
magpie plugin add github:cv9k7hbkpb-pixel/magpie-signin-alert

# 或者从本地目录安装
magpie plugin add /opt/magpie-plugins/magpie-signin-alert
```

> 在 armv7 等没有官方 Bun 的设备上，`magpie plugin add github:...` 可能不可用，请下载源码后使用本地路径安装。

安装后 `magpie plugin` 应显示：

```
/opt/magpie-plugins/magpie-signin-alert  on
  async gateway hook  onRequest
```

## 配置

插件选项通过 `magpie plugin options` 设置：

```bash
magpie plugin options /opt/magpie-plugins/magpie-signin-alert '{
  "sendKey": "SCT你的Server酱SendKey",
  "channel": "",
  "intervalMin": 5,
  "repeatHours": 24
}'
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `sendKey` | 空 | Server酱 SendKey。`SCT` 开头走 `sctapi.ftqq.com`，`sctp` 开头自动走 `https://<uid>.push.ft07.com`。未配置时只记录状态、不推送。 |
| `channel` | 空 | 可选的 Server酱通道编号。 |
| `intervalMin` | `5` | 定时扫描间隔（分钟），最小 0.1。 |
| `repeatHours` | `24` | 账号持续失效时的重复提醒间隔（小时）。 |

## 工作原理

### 1. 动态供应商发现

每轮扫描调用 `discoverProviders()`：

1. 读取 `<magpie 配置目录>/plugin-providers.json`（magpie 加载插件后生成），取所有 `methods` 含 `oauth` / `login` / `cookie` 的供应商作为「需要登录」候选；
2. 读取 `logins.json` 中 `agent: "plugin:<id>"` 的账号，若该供应商在候选中则一并纳入（即使它没声明登录方式）；
3. 卸载后的插件不再出现在 `plugin-providers.json` 中，自动移出监控，其残留账号/凭据不再告警；
4. 如果 `plugin-providers.json` 不可用，则回退到 `plugin-loaded.json` 的 `provides` 加 `plugin-auth.json` / `plugin-checkin.json` / `quotas.json` 推断。

供应商显示名优先取 `plugin-providers.json` 中的 `name`，其次使用内置中文名兜底，最后回退为供应商 ID。

### 2. 检测来源

| 来源 | 文件 / 事件 | 判定条件 |
| --- | --- | --- |
| 签到记录 | `plugin-checkin.json` | 最近 4 天内 `signIn === "expired"`，或 `msg` 命中重新登录措辞 |
| 额度快照 | `quotas.json` | `signIn === "expired"`，或 `error` 命中重新登录措辞 |
| 账号列表 | `logins.json` | `lapsed` 非空、`signIn === "expired"`，或 `error` 命中重新登录措辞 |
| 登录凭据 | `plugin-auth.json` | oauth 凭据缺失、`refreshExpiresAt` 已过期、访问令牌过期且无 refresh 可续期；`source: "desktop"` 的桌面端登录凭据由供应商插件每次请求时读取，为空属正常，不判定失效 |
| 实时事件 | `onSignIn` | magpie 推送 `state: "signed-out"` 的账号；`ending`（即将过期）和 `renewed` 忽略 |

重新登录措辞匹配「重新登录 / 登录失效 / 授权过期 / 令牌过期 / Cookie 已失效 / signed-out / session expired / refresh token / invalid_grant / NEED_LOGIN」等明确失效描述，避免把网络错误、限流、额度耗尽误报成掉登录。

### 3. 状态与去重

状态保存在 `<magpie 配置目录>/signin-alert-state.json`：

- 新失效账号：立即推送；
- 已推送且未到 `repeatHours`：不重复推送；
- 持续失效到期：再次推送；
- 账号恢复（不再被任何来源判定为失效）：自动从状态中删除，不再提醒；
- 推送失败（如 Server酱 当日次数用尽）：记录 `lastFailedAt` 与 `lastError` 并落盘，按 `repeatHours` 退避后再试，不会在下一轮扫描立刻重发。

### 4. onSignIn 事件

magpie 网关会把「需要重新登录」的账号推给网关钩子：

```json
{ "provider": "dumate", "providerName": "百度搭子 DuMate", "account": "账号标签", "state": "signed-out" }
```

插件收到后立即执行一次扫描并推送。`state: "ending"`（登录即将到期）和续期事件不会触发告警。

## 测试

需要 Node.js 18+（用到内置 `fetch`、`AbortSignal.timeout`）：

```bash
node test-signin-alert.mjs
# 或
npm test
```

测试使用系统临时目录构造模拟的 magpie 配置，不依赖真实 magpie 环境，覆盖：

- 动态供应商发现与显示名；
- 新插件自动纳入监控；
- 已卸载插件残留账号/事件被过滤；
- 未登录供应商不误报；
- 未配置 `sendKey` 时不推送；
- 推送、去重、恢复解除、`onSignIn` 事件、卸载后移出。

## 目录结构

```
signin-alert/
├── package.json              # magpie 插件清单与默认选项
├── signin-alert.hooks.mjs    # 插件主体（gateway hooks）
├── test-signin-alert.mjs     # 离线测试
├── README.md
└── LICENSE
```

## 说明

- 本插件是**纯网关钩子插件（gateway hook）**：只导出 `onSignIn` 并自带定时扫描，不注册供应商，不导出 `onRequest`，不会拦截或修改任何模型请求。
- 监控范围是插件提供的供应商（`logins.json` 中 `agent` 为 `plugin:<id>` 的账号），不包含 magpie 内置供应商。
- Server酱免费版每天有发送次数限制，超限时推送会失败并在下一轮重试。

## License

[MIT](./LICENSE)
