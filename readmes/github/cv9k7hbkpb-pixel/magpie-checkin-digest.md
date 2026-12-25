# magpie-checkin-digest

magpie 网关钩子插件：**每天北京时间 09:10 汇总已安装插件的签到结果**，通过 [Server酱](https://sct.ftqq.com/) 推送到手机。

## 特性

- **每日定时汇总**：按设定时间（默认北京时间 09:10）读取 magpie 的 `plugin-checkin.json`，生成中文签到日报并推送。
- **只汇总已安装插件**：以 `plugin-loaded.json` 与 `logins.json` 为准，已卸载插件的残留记录不会出现在日报里。
- **多账号分组**：同一供应商的多个账号分组显示，账号名优先取额度快照里的昵称，其次取登录账号。
- **状态分类**：✅ 成功 / ⚠️ 需处理（验证码、待领取等）/ ❌ 失败 / ⚪ 未参与 / ⏳ 今日无记录，标题带成功数统计。
- **离线补发与重试**：到点未发送（例如当时宿主机不在线）会在加载后补发；推送失败每 10 分钟重试，最多 6 次。
- **状态持久化**：发送记录保存在 `<magpie 配置目录>/checkin-digest-state.json`，宿主重载后不会重复发送。
- **零依赖**：单文件 hooks，无第三方包。

## 安装

### 从 magpie 插件页安装（推荐）

本仓库已打上 [`magpie-plugin`](https://github.com/topics/magpie-plugin) 话题，magpie 会把它列在 **插件 → 发现 → 非官方插件 · GitHub**（最多约 10 分钟刷新一次）。

在插件页搜索「签到汇总推送」或 `magpie-checkin-digest`，点「安装」即可。

### 命令行安装

```bash
# 从 GitHub 安装
magpie plugin add github:cv9k7hbkpb-pixel/magpie-checkin-digest

# 或者从本地目录安装
magpie plugin add /opt/magpie-plugins/magpie-checkin-digest
```

> 在 armv7 等没有官方 Bun 的设备上，`magpie plugin add github:...` 可能不可用，请下载源码后使用本地路径安装。

安装后 `magpie plugin` 应显示：

```
/opt/magpie-plugins/magpie-checkin-digest  on
  async gateway hook  onRequest
```

## 配置

插件选项通过 `magpie plugin options` 设置：

```bash
magpie plugin options /opt/magpie-plugins/magpie-checkin-digest '{
  "sendKey": "SCT你的Server酱SendKey",
  "time": "09:10",
  "channel": ""
}'
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `sendKey` | 空 | Server酱 SendKey。`SCT` 开头走 `sctapi.ftqq.com`，`sctp` 开头自动走 `https://<uid>.push.ft07.com`。未配置时只记录当天状态、跳过推送，并在日志中提示。 |
| `time` | `09:10` | 每日发送时间（北京时间，`HH:MM`）。 |
| `channel` | 空 | 可选的 Server酱通道编号。 |

## 工作原理

### 1. 汇总范围

每次生成日报时读取：

| 文件 | 用途 |
| --- | --- |
| `plugin-checkin.json` | 各账号当天的签到结果（`outcome`、`msg`、`credit` 等） |
| `logins.json` | 插件账号列表与登录用户，用于过滤未安装插件和显示账号名 |
| `quotas.json` | 额度快照里的账号昵称 |
| `plugin-loaded.json` | 当前已加载插件声明的 `provides`，用于过滤已卸载插件 |

- 只保留当前已安装供应商（或 `logins.json` 中存在账号的供应商）的记录；
- 当天没有记录、但账号仍登录的供应商显示「⏳ 今日无记录」；
- 常见供应商有内置中文显示名（WorkBuddy、百度搭子 DuMate、Meoo、商汤小浣熊等），其余直接显示供应商 ID。

### 2. 定时与状态

- 模块加载时读取 `checkin-digest-state.json`（`lastSentDay`、`lastSentAt`）；
- 到达当天发送时间且尚未发送：生成日报并推送；已过发送时间且当天未发送（例如当时不在线）：加载后 5 秒补发；
- 推送失败：每 10 分钟重试一次，最多 6 次（计数写入 `checkin-digest-state.json`，宿主重启不会清零），之后当天不再尝试；
- 发送成功（或未配置 `sendKey` 跳过）后记录当天日期，安排到次日同一时间。

### 3. 推送内容

Server酱消息由标题和 Markdown 正文组成：

- 标题：`【magpie】签到日报 MM-DD · 成功 X/Y`
- 正文：按供应商分组的账号列表，每行带状态图标和结果说明，末尾汇总各状态数量。

## 说明

- 本插件是**纯网关钩子插件（gateway hook）**：模块加载时启动定时器，只导出 `onSignIn` 以满足钩子加载器要求，不注册供应商，不导出 `onRequest`，不会拦截或修改任何模型请求。
- 汇总范围是插件提供的供应商（`plugin-checkin.json` 中的插件签到记录），不包含 magpie 内置供应商。
- Server酱免费版每天有发送次数限制，超限时推送会失败并在下一轮重试。

## License

[MIT](./LICENSE)
