# magpie-auto-checkin

Magpie 的**通用自动签到调度插件**，带窗口内 GUI。

它不绑定任何具体厂商，而是按你设定的时间执行 Magpie 官方命令：

```
magpie accounts checkin
```

这条命令会依次触发所有已登录的内置供应商和社区插件的 `auth.checkin` 钩子，因此**对当前及以后安装的所有支持签到的插件都生效**。

## 功能

- **自由设置签到时间**：默认每天 `00:00`，可添加多个时间点（如 `00:00, 08:00`）、指定星期和时区。
- **错过当天可补签**：00:00 时 Magpie 未运行（休眠、关机、未启动）时，当天任何时间打开 Magpie 都会自动补签一次（补签窗口可调，默认 1440 分钟覆盖整个自然日）。
- **GUI 页面**：在 Magpie 侧边栏「插件 → 自动签到」打开，可以直观地改时间、启停、设置时区/星期/补签窗口、点「立即签到一次」、查看实时刷新的统一签到结果日志，并可一键清空日志。
- **统一签到日志（v1.3.0）**：把不同供应商五花八门的原始输出整理成统一状态——`已签到`、`今日无可领额度`、`待手动领取`、`签到失败`，并在每次结果首行给出数量汇总。ZCode 无活动/无礼赠计划、白鹿门户未给出今日可领项等都归为正常的 `今日无可领额度`；需要验证码且当天积分待领取的账号单列为 `待手动领取`，不再和真正失败混在一起。原始供应商输出单独保存在 `auto-checkin-raw.log` 供排查。
- **覆盖全部插件**：WorkBuddy、WorkBuddy AI、Trae CN、商汤小浣熊、AutoClaw、ZCode、Qoder、MiniMax 等，只要 Magpie 能签到，它就能一起调度。
- **断点恢复**：签到执行中若 Magpie 被关闭/重启，下次启动会自动撤回未完成的槽位并重试；并发实例去重，不会重复签到。
- **命令行工具**：不打开 GUI 也能查看/修改配置和日志。

## 安装

在 Magpie 中安装本目录（支持本地路径、npm 或 GitHub）：

```powershell
magpie plugin add "<插件目录>"
```

或从 GitHub 安装（发布后）：

```powershell
magpie plugin add github:<your-name>/magpie-auto-checkin
```

安装后在侧边栏 **插件 → 自动签到** 打开页面即可。GUI 服务默认监听 `127.0.0.1:37166`；若端口被占用，Magpie 会自动分配其它端口，页面会自动跟随，`magpie.plugin options` 可手动设置 `port`。

## GUI 使用

| 操作 | 说明 |
|---|---|
| 启用自动签到 | 总开关；关闭后不自动触发，但仍可手动签到 |
| 签到时间 | 添加/删除多个 `HH:MM` 时间点，默认 `00:00` |
| 重复星期 | 默认每天，可只选工作日等 |
| 错过时间后当天补签 | 开启后，当天启动 Magpie 时会补签尚未执行的槽位 |
| 补签窗口 | 距计划时间多少分钟内仍可补，默认 1440 分钟 |
| 时区 | 默认 `Asia/Shanghai`，按该时区判断日期与 00:00 |
| 单次超时 | `magpie accounts checkin` 的最长执行秒数，默认 180 |
| 保存设置 | 保存后约 5 秒内生效，无需重启 Magpie |
| 立即签到一次 | 立即执行全量签到，不受设定时间限制 |
| 刷新日志 / 清空日志 | 手动刷新或清空统一结果日志（同时清空原始诊断日志）；自动刷新每 2 秒一次 |

## 命令行工具

```powershell
node auto-checkin.mjs show                       # 查看配置、运行状态、最近日志
node auto-checkin.mjs set 09:00                  # 改成每天 09:00
node auto-checkin.mjs set 00:00,21:30            # 多个时间点
node auto-checkin.mjs days mon,tue,wed,thu,fri   # 只在工作日
node auto-checkin.mjs timezone Asia/Shanghai     # 时区
node auto-checkin.mjs enable | disable           # 启用 / 暂停
node auto-checkin.mjs catchup on | off           # 当天补签开关
node auto-checkin.mjs delay 1440                 # 补签窗口（分钟）
node auto-checkin.mjs command <magpie.exe路径>   # 指定 magpie 可执行文件
node auto-checkin.mjs run                        # 立即手动签到一次
node auto-checkin.mjs log [行数]                 # 查看日志
node auto-checkin.mjs clear                      # 清空日志
node auto-checkin.mjs reset                      # 恢复默认配置
node auto-checkin.mjs path                       # 显示配置文件、状态、日志路径
```

## 配置文件与日志

存放在 Magpie 的配置目录（默认 `~/.config/magpie/`，Windows 为 `%USERPROFILE%\.config\magpie\`）：

| 文件 | 内容 |
|---|---|
| `auto-checkin.json` | 用户配置，GUI 与 CLI 共用，改动自动生效 |
| `auto-checkin-state.json` | 已执行的时间槽、上次结果、中断恢复信息 |
| `auto-checkin.log` | 每次自动/手动签到的统一结果摘要（已签到 / 今日无可领额度 / 待手动领取 / 签到失败） |
| `auto-checkin-raw.log` | Magpie 命令的原始 stdout/stderr 诊断输出，不显示在 GUI 主日志中，达到上限自动截短 |
| `auto-checkin-gui.key` | GUI 页面令牌，重启后保持不变 |

`auto-checkin.json` 示例：

```json
{
  "enabled": true,
  "timezone": "Asia/Shanghai",
  "times": ["00:00"],
  "days": [0, 1, 2, 3, 4, 5, 6],
  "catchUp": true,
  "maxDelayMinutes": 1440,
  "timeoutSec": 180,
  "command": ""
}
```

`command` 留空时自动查找：配置值 → `MAGPIE_EXE` / `MAGPIE_BIN` → 常见安装目录 → PATH 中的 `magpie.exe`。

## 与 Magpie 自带签到调度的关系

Magpie 自身也有一套每日签到设置（`workbuddyCheckin` / `traeCheckin` / `minimaxCheckin` / `qoderCheckin` + `checkinAt`）。本插件是独立的调度器，两套同时开启且时间相同会各触发一次（第二次通常返回「今天已签到」）。建议**只保留本插件**，或把两边时间错开。

## 注意事项

- 需要 Magpie 保持运行（可开启 `magpie autostart on` 让登录后自动托盘启动）；关闭期间不会签到，下次打开会按补签策略处理。
- 供应商账号凭证失效、遇到验证码（`captcha`）或只能在厂商 App 内完成的签到无法自动解决，会在日志中如实显示；单个账号失败不影响其它账号。
- 插件目录内不要放运行时数据，否则会触发 Magpie 重启插件宿主；所有运行数据都写在 Magpie 配置目录。
- 插件的 `page` 页面会跳转到本插件的本地服务（`127.0.0.1`），该服务仅绑定本机并带有 Host/Origin 与令牌校验。

## 许可证

MIT
