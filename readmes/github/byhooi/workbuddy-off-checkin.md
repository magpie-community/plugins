# workbuddy-off-checkin

Magpie 插件：为 **WorkBuddy** 和 **WorkBuddy AI** 中**未启用（`on !== true`）**的账号执行每日自动签到。

## 为什么需要它

Magpie（`0.1.7733`）的原生自动签到与「用量 → 全部签到」会跳过单个未启用的账号，只有把账号切回启用或把整个供应商关掉时才会出现在签到逻辑里。这个插件以独立的只读凭证方式补齐未启用账号的自动签到，**不会修改账号启用状态、不会干扰模型路由、也不修改 Magpie 主程序和官方 WorkBuddy 插件**。

## 安装

从 GitHub 安装（推荐）：

```powershell
magpie plugin add github:byhooi/workbuddy-off-checkin
```

或克隆后从本地目录安装：

```powershell
git clone https://github.com/byhooi/workbuddy-off-checkin.git
magpie plugin add .\workbuddy-off-checkin
```

如果 Magpie 的插件安全检查提示该插件读取本地文件并发起网络请求，按提示确认，或使用 `--yes`。

查看状态与日志：

- 签到状态记录：`~/.config/magpie/workbuddy-off-checkin.json`
- 运行日志：`%LOCALAPPDATA%\magpie\logs\app.log`（Windows）或 `~/.config/magpie/` 对应的日志（搜索 `workbuddy-off-checkin`）

卸载：

```powershell
magpie plugin rm workbuddy-off-checkin
```

## 工作方式

1. 只读读取 `~/.config/magpie/`（Windows 为 `%USERPROFILE%\.config\magpie\`）下的：
   - `logins.json`：筛选 `plugin:workbuddy` / `plugin:workbuddy-ai` 且 `on !== true` 的账号；
   - `plugin-auth.json`：读取对应 `home` 的 `access`、`uid`、`domain`、`enterpriseId`（**绝对不写回、不主动 refresh token**，避免与 Magpie 后台自动续期竞争 rotating refresh token）；
   - `providers.json`：沿用供应商自己的 `proxy` 配置（如果该供应商设置了代理）；
   - `settings.json`：尊重 Magpie 原生的 `workbuddyCheckin` / `pluginCheckins["workbuddy-ai"]` 开关；
   - `plugin-checkin.json`：防止账号刚从启用切到停用时当天重复签到。
2. 按照 `@magpie-community/opencode-workbuddy-auth` `0.2.91` 的接口与请求头请求：
   - `POST /v2/billing/meter/checkin-activity-status`
   - `POST /v2/billing/meter/daily-checkin`
3. 独立保存签到记录到 `~/.config/magpie/workbuddy-off-checkin.json`（原子写入，`0600`），避免与 Magpie 并发写 `plugin-checkin.json`。
4. 调度策略：
   - 插件加载后延迟 `15s` 检查一次当天是否漏签（避免短期 CLI 宿主误触发）；
   - 精确定时到下一个北京时间 `00:05` 执行；
   - 每 `30` 分钟轻量唤醒检查一次（兜底休眠唤醒、失败退避重试、新增/停用账号补签）。

## 可选配置

通过 `magpie plugin options workbuddy-off-checkin '<json>'` 设置：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关 |
| `checkinAt` | `"00:05"` | 每日签到时间（北京时间 `HH:MM`） |
| `providers` | `["workbuddy", "workbuddy-ai"]` | 覆盖的供应商 |
| `respectNativeSwitch` | `true` | 是否跟随 Magpie 原生 WorkBuddy / WorkBuddy AI 签到开关 |
| `skipAccounts` | `[]` | 跳过指定账号（填 `user`、`home` 或 `provider\|home`） |
| `dryRun` | `false` | 仅打印待签账号，不发送请求 |
| `startupDelayMs` | `15000` | 启动后延迟检查毫秒数 |
| `checkIntervalMs` | `1800000` | 兜底巡检间隔（毫秒） |
| `retryBackoffMs` | `1800000` | 普通失败重试间隔（毫秒） |
| `accountDelayMs` | `1500` | 账号之间串行间隔（毫秒） |

## 兼容性说明

- 基于以下版本的接口与插件加载规范编写：
  - Magpie 插件宿主 `host.js` 加载规范（`default { id, server }`）、`console.log` 输出到 stderr/`app.log`；
  - `logins.json` 与 `plugin-auth.json` 的 `home` 对应关系、token 有效期、以及 Magpie 后台持续自动续期；
  - `@magpie-community/opencode-workbuddy-auth` `0.2.91` 的端点、请求头、Electron UA 与错误码分类（`1001`/`1002`/`1003`/`401`/`blocked for security`）。
- 插件运行时仅为特定账号（未启用）发送签到请求，不读取或修改其他供应商的配置。
- 若 WorkBuddy / WorkBuddy AI 上游接口或 Magpie 插件机制变更，需要相应更新。

## 图标

插件图标使用 Magpie 内置的 WorkBuddy 图标（`assets/icons/workbuddy-color.svg`），以 data URI 形式内嵌在 `package.json` 的 `magpie.icon` 中；同时保留 `icon.svg` 源文件以便查看和修改。

## 许可

MIT
